use anchor_lang::prelude::*;
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::constants::CHANNEL_SEED_PREFIX;
use crate::errors::ChannelError;
use crate::state::Channel;
use crate::utils::validate_token_program_and_mint;

#[derive(Accounts)]
pub struct TopUp<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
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
        constraint = channel.payer == payer.key() @ ChannelError::InvalidPayer,
    )]
    pub channel: Account<'info, Channel>,
    #[account(
        mut,
        constraint = payer_token_account.owner == payer.key() @ ChannelError::InvalidPayerTokenOwner,
        constraint = payer_token_account.mint == mint.key() @ ChannelError::InvalidPayerTokenMint,
    )]
    pub payer_token_account: InterfaceAccount<'info, TokenAccount>,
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
    pub token_program: Interface<'info, TokenInterface>,
}

pub fn top_up_handler<'info>(
    ctx: Context<'_, '_, '_, 'info, TopUp<'info>>,
    amount: u64,
) -> Result<()> {
    require!(amount > 0, ChannelError::InvalidDepositAmount);
    validate_token_program_and_mint(
        &ctx.accounts.token_program.key(),
        ctx.accounts.mint.to_account_info().owner,
    )?;

    anchor_spl::token_interface::spl_token_2022::onchain::invoke_transfer_checked(
        &ctx.accounts.token_program.key(),
        ctx.accounts.payer_token_account.to_account_info(),
        ctx.accounts.mint.to_account_info(),
        ctx.accounts.escrow_token_account.to_account_info(),
        ctx.accounts.payer.to_account_info(),
        ctx.remaining_accounts,
        amount,
        ctx.accounts.mint.decimals,
        &[],
    )
    .map_err(anchor_lang::error::Error::from)?;

    ctx.accounts.channel.deposit = ctx
        .accounts
        .channel
        .deposit
        .checked_add(amount)
        .ok_or_else(|| error!(ChannelError::DepositOverflow))?;
    if ctx.accounts.channel.close_requested_at > 0 {
        ctx.accounts.channel.close_requested_at = 0;
    }

    Ok(())
}
