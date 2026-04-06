use anchor_lang::prelude::*;
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

use crate::channel_ops::{
    assert_payee_can_claim, finalize_channel, load_channel, transfer_from_escrow,
    verify_ed25519_instruction, ED25519_PROGRAM_ID,
};
use crate::errors::ChannelError;
use crate::utils::validate_token_program_and_mint;
use crate::voucher::parse_voucher_data;

#[derive(Accounts)]
pub struct Close<'info> {
    #[account(mut)]
    pub payee: Signer<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    /// CHECK: validated manually so the account can be tombstoned without Anchor reserialization.
    #[account(mut)]
    pub channel: UncheckedAccount<'info>,
    #[account(
        mut,
        constraint = escrow_token_account.mint == mint.key() @ ChannelError::InvalidEscrowMint,
        constraint = escrow_token_account.owner == channel.key() @ ChannelError::InvalidEscrowTokenOwner,
        constraint = escrow_token_account.key() == get_associated_token_address_with_program_id(
            &channel.key(),
            &mint.key(),
            &token_program.key(),
        ) @ ChannelError::InvalidEscrowTokenAccount,
    )]
    pub escrow_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(
        mut,
        constraint = payee_token_account.owner == payee.key() @ ChannelError::InvalidPayeeTokenOwner,
        constraint = payee_token_account.mint == mint.key() @ ChannelError::InvalidPayeeTokenMint,
    )]
    pub payee_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(mut)]
    pub payer: SystemAccount<'info>,
    #[account(
        mut,
        constraint = payer_token_account.owner == payer.key() @ ChannelError::InvalidRefundTokenOwner,
        constraint = payer_token_account.mint == mint.key() @ ChannelError::InvalidRefundTokenMint,
    )]
    pub payer_token_account: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    /// CHECK: Address constraint ensures this is the instructions sysvar.
    #[account(address = pubkey!("Sysvar1nstructions1111111111111111111111111"))]
    pub instructions_sysvar: UncheckedAccount<'info>,
}

pub fn close_handler<'info>(
    ctx: Context<'info, Close<'info>>,
    cumulative_amount: Option<u64>,
    voucher_data: Option<Vec<u8>>,
) -> Result<()> {
    validate_token_program_and_mint(
        &ctx.accounts.token_program.key(),
        ctx.accounts.mint.to_account_info().owner,
    )?;
    let channel = load_channel(&ctx.accounts.channel.to_account_info())?;
    require_keys_eq!(
        channel.payee,
        ctx.accounts.payee.key(),
        ChannelError::InvalidPayee
    );
    require_keys_eq!(
        channel.payer,
        ctx.accounts.payer.key(),
        ChannelError::InvalidPayer
    );
    let (expected_channel, _) = Pubkey::find_program_address(
        &[
            b"channel",
            channel.payer.as_ref(),
            channel.payee.as_ref(),
            ctx.accounts.mint.key().as_ref(),
            channel.salt.as_ref(),
            channel.authorized_signer.as_ref(),
        ],
        ctx.program_id,
    );
    require_keys_eq!(
        expected_channel,
        ctx.accounts.channel.key(),
        ChannelError::InvalidChannelAccount
    );

    let new_settled = match (cumulative_amount, voucher_data.as_deref()) {
        (None, None) => channel.settled,
        (Some(amount), Some(voucher)) => {
            verify_and_get_cumulative_amount(&ctx, &channel, amount, voucher)?
        }
        _ => return err!(ChannelError::InconsistentCloseVoucher),
    };

    let delta = if new_settled > channel.settled {
        assert_payee_can_claim(&channel)?;
        new_settled - channel.settled
    } else {
        0
    };

    transfer_from_escrow(
        &channel,
        &ctx.accounts.channel.to_account_info(),
        &ctx.accounts.mint,
        &ctx.accounts.escrow_token_account,
        &ctx.accounts.payee_token_account,
        &ctx.accounts.token_program,
        ctx.remaining_accounts,
        delta,
    )?;

    let refund_amount = channel
        .deposit
        .checked_sub(new_settled)
        .ok_or_else(|| error!(ChannelError::RefundOverflow))?;

    transfer_from_escrow(
        &channel,
        &ctx.accounts.channel.to_account_info(),
        &ctx.accounts.mint,
        &ctx.accounts.escrow_token_account,
        &ctx.accounts.payer_token_account,
        &ctx.accounts.token_program,
        ctx.remaining_accounts,
        refund_amount,
    )?;

    finalize_channel(
        &ctx.accounts.channel.to_account_info(),
        &ctx.accounts.payer.to_account_info(),
    )
}

fn verify_and_get_cumulative_amount(
    ctx: &Context<Close>,
    channel: &crate::state::Channel,
    cumulative_amount: u64,
    voucher_data: &[u8],
) -> Result<u64> {
    let current_index =
        load_current_index_checked(&ctx.accounts.instructions_sysvar.to_account_info())
            .map_err(|_| error!(ChannelError::InvalidInstructionsSysvar))?;
    require!(current_index > 0, ChannelError::MissingEd25519Instruction);
    let prior_ix = load_instruction_at_checked(
        usize::from(current_index - 1),
        &ctx.accounts.instructions_sysvar.to_account_info(),
    )
    .map_err(|_| error!(ChannelError::MissingEd25519Instruction))?;

    require_keys_eq!(
        prior_ix.program_id,
        ED25519_PROGRAM_ID,
        ChannelError::InvalidEd25519Instruction
    );
    verify_ed25519_instruction(&prior_ix.data, voucher_data, &channel.authorized_signer)?;

    let parsed_voucher = parse_voucher_data(voucher_data)?;
    require_keys_eq!(
        parsed_voucher.channel_id,
        ctx.accounts.channel.key(),
        ChannelError::InvalidVoucherChannel
    );
    require!(
        parsed_voucher.cumulative_amount == cumulative_amount,
        ChannelError::InvalidVoucherAmount
    );
    require!(
        parsed_voucher.cumulative_amount >= channel.settled,
        ChannelError::CloseAmountBelowSettled
    );
    require!(
        parsed_voucher.cumulative_amount <= channel.deposit,
        ChannelError::SettlementExceedsDeposit
    );
    if let Some(expires_at) = parsed_voucher.expires_at {
        require!(
            Clock::get()?.unix_timestamp <= expires_at,
            ChannelError::ExpiredVoucher
        );
    }

    Ok(parsed_voucher.cumulative_amount)
}
