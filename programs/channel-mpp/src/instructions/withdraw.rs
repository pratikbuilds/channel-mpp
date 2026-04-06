use anchor_lang::prelude::*;
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::channel_ops::{
    assert_close_ready, finalize_channel, load_channel, transfer_from_escrow,
};
use crate::errors::ChannelError;
use crate::utils::validate_token_program_and_mint;

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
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
        constraint = payer_token_account.owner == payer.key() @ ChannelError::InvalidRefundTokenOwner,
        constraint = payer_token_account.mint == mint.key() @ ChannelError::InvalidRefundTokenMint,
    )]
    pub payer_token_account: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn withdraw_handler<'info>(ctx: Context<'info, Withdraw<'info>>) -> Result<()> {
    validate_token_program_and_mint(
        &ctx.accounts.token_program.key(),
        ctx.accounts.mint.to_account_info().owner,
    )?;
    let channel = load_channel(&ctx.accounts.channel.to_account_info())?;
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
    assert_close_ready(&channel)?;

    let refund_amount = channel
        .deposit
        .checked_sub(channel.settled)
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
