use anchor_lang::prelude::*;
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

use crate::channel_ops::{
    assert_payee_can_claim, transfer_from_escrow, verify_ed25519_instruction, ED25519_PROGRAM_ID,
};
use crate::constants::CHANNEL_SEED_PREFIX;
use crate::errors::ChannelError;
use crate::state::Channel;
use crate::utils::validate_token_program_and_mint;
use crate::voucher::parse_voucher_data;

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut)]
    pub payee: Signer<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        mut,
        seeds = [
            CHANNEL_SEED_PREFIX,
            channel.payer.as_ref(),
            channel.payee.as_ref(),
            mint.key().as_ref(),
            channel.salt.as_ref(),
            channel.authorized_signer.as_ref(),
        ],
        bump = channel.bump,
        constraint = channel.payee == payee.key() @ ChannelError::InvalidPayee,
    )]
    pub channel: Account<'info, Channel>,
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
    pub token_program: Interface<'info, TokenInterface>,
    /// CHECK: Address constraint ensures this is the instructions sysvar.
    #[account(address = pubkey!("Sysvar1nstructions1111111111111111111111111"))]
    pub instructions_sysvar: UncheckedAccount<'info>,
}

pub fn settle_handler<'info>(
    ctx: Context<'info, Settle<'info>>,
    cumulative_amount: u64,
    voucher_data: Vec<u8>,
) -> Result<()> {
    validate_token_program_and_mint(
        &ctx.accounts.token_program.key(),
        ctx.accounts.mint.to_account_info().owner,
    )?;

    verify_voucher(&ctx, cumulative_amount, &voucher_data)?;
    assert_payee_can_claim(&ctx.accounts.channel)?;

    let settled = ctx.accounts.channel.settled;
    require!(
        cumulative_amount > settled,
        ChannelError::NonIncreasingSettlement
    );
    require!(
        cumulative_amount <= ctx.accounts.channel.deposit,
        ChannelError::SettlementExceedsDeposit
    );

    let delta = cumulative_amount
        .checked_sub(settled)
        .ok_or_else(|| error!(ChannelError::NonIncreasingSettlement))?;
    transfer_from_escrow(
        &ctx.accounts.channel,
        &ctx.accounts.channel.to_account_info(),
        &ctx.accounts.mint,
        &ctx.accounts.escrow_token_account,
        &ctx.accounts.payee_token_account,
        &ctx.accounts.token_program,
        ctx.remaining_accounts,
        delta,
    )?;

    ctx.accounts.channel.settled = cumulative_amount;

    Ok(())
}

fn verify_voucher(
    ctx: &Context<Settle>,
    cumulative_amount: u64,
    voucher_data: &[u8],
) -> Result<()> {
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
    verify_ed25519_instruction(
        &prior_ix.data,
        voucher_data,
        &ctx.accounts.channel.authorized_signer,
    )?;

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
    if let Some(expires_at) = parsed_voucher.expires_at {
        require!(
            Clock::get()?.unix_timestamp <= expires_at,
            ChannelError::ExpiredVoucher
        );
    }

    Ok(())
}
