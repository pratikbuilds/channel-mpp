use anchor_lang::prelude::*;
use anchor_spl::token_interface::Mint;

use crate::constants::CHANNEL_SEED_PREFIX;
use crate::errors::ChannelError;
use crate::state::Channel;
use crate::utils::validate_token_program_and_mint;

#[derive(Accounts)]
pub struct RequestClose<'info> {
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
    /// CHECK: validated against supported token program via mint owner
    pub token_program: UncheckedAccount<'info>,
}

pub fn request_close_handler<'info>(
    ctx: Context<'_, '_, '_, 'info, RequestClose<'info>>,
) -> Result<()> {
    validate_token_program_and_mint(
        &ctx.accounts.token_program.key(),
        ctx.accounts.mint.to_account_info().owner,
    )?;

    require!(
        ctx.accounts.channel.close_requested_at == 0,
        ChannelError::CloseAlreadyRequested
    );
    ctx.accounts.channel.close_requested_at = Clock::get()?.unix_timestamp;
    Ok(())
}
