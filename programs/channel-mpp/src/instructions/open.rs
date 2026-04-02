use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    program::invoke_signed,
    system_instruction,
    system_program,
};
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::constants::CHANNEL_SEED_PREFIX;
use crate::errors::ChannelError;
use crate::state::{Channel, ClosedChannel};
use crate::utils::{channel_seeds, validate_token_program_and_mint};

#[derive(Accounts)]
#[instruction(salt: [u8; 32], deposit_amount: u64, authorized_signer: Pubkey)]
pub struct Open<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub fee_payer: Signer<'info>,
    /// CHECK: The payee is persisted into program state and validated by address only in phase 1.
    pub payee: UncheckedAccount<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    /// CHECK: This PDA is seed-validated by Anchor and initialized manually so tombstones can be rejected first.
    #[account(
        mut,
        seeds = [
            CHANNEL_SEED_PREFIX,
            payer.key().as_ref(),
            payee.key().as_ref(),
            mint.key().as_ref(),
            salt.as_ref(),
            authorized_signer.as_ref(),
        ],
        bump,
    )]
    pub channel: UncheckedAccount<'info>,
    #[account(
        mut,
        constraint = payer_token_account.owner == payer.key() @ ChannelError::InvalidPayerTokenOwner,
        constraint = payer_token_account.mint == mint.key() @ ChannelError::InvalidPayerTokenMint,
    )]
    pub payer_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(
        init_if_needed,
        payer = fee_payer,
        associated_token::mint = mint,
        associated_token::authority = channel,
        associated_token::token_program = token_program,
    )]
    pub escrow_token_account: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn open_handler<'info>(
    ctx: Context<'_, '_, '_, 'info, Open<'info>>,
    salt: [u8; 32],
    deposit_amount: u64,
    authorized_signer: Pubkey,
) -> Result<()> {
    require!(deposit_amount > 0, ChannelError::InvalidDepositAmount);

    validate_token_program_and_mint(
        &ctx.accounts.token_program.key(),
        ctx.accounts.mint.to_account_info().owner,
    )?;

    let bump = ctx.bumps.channel;

    ensure_channel_is_available(&ctx.accounts.channel)?;
    create_channel_account(&ctx, salt, authorized_signer, bump)?;
    anchor_spl::token_interface::spl_token_2022::onchain::invoke_transfer_checked(
        &ctx.accounts.token_program.key(),
        ctx.accounts.payer_token_account.to_account_info(),
        ctx.accounts.mint.to_account_info(),
        ctx.accounts.escrow_token_account.to_account_info(),
        ctx.accounts.payer.to_account_info(),
        ctx.remaining_accounts,
        deposit_amount,
        ctx.accounts.mint.decimals,
        &[],
    )
    .map_err(anchor_lang::error::Error::from)?;
    write_channel_state(&ctx.accounts, deposit_amount, salt, authorized_signer, bump)?;

    Ok(())
}

fn ensure_channel_is_available(channel: &UncheckedAccount<'_>) -> Result<()> {
    if channel.owner == &system_program::ID && channel.lamports() == 0 && channel.data_is_empty() {
        return Ok(());
    }

    let data = channel.try_borrow_data()?;
    if data.len() >= 8 {
        if data[..8] == ClosedChannel::DISCRIMINATOR[..] {
            return err!(ChannelError::ChannelTombstoned);
        }
        if data[..8] == Channel::DISCRIMINATOR[..] {
            return err!(ChannelError::ChannelAlreadyInitialized);
        }
    }

    err!(ChannelError::InvalidChannelAccount)
}

fn create_channel_account(
    ctx: &Context<Open>,
    salt: [u8; 32],
    authorized_signer: Pubkey,
    bump: u8,
) -> Result<()> {
    let space = 8 + Channel::INIT_SPACE;
    let lamports = Rent::get()?.minimum_balance(space);
    let bump_seed = [bump];
    let payer_key = ctx.accounts.payer.key();
    let payee_key = ctx.accounts.payee.key();
    let mint_key = ctx.accounts.mint.key();
    let base_seeds = channel_seeds(
        &payer_key,
        &payee_key,
        &mint_key,
        &salt,
        &authorized_signer,
    );
    let signer_seeds: &[&[&[u8]]] = &[&[
        base_seeds[0],
        base_seeds[1],
        base_seeds[2],
        base_seeds[3],
        base_seeds[4],
        base_seeds[5],
        &bump_seed,
    ]];

    let ix = system_instruction::create_account(
        &ctx.accounts.fee_payer.key(),
        &ctx.accounts.channel.key(),
        lamports,
        space as u64,
        ctx.program_id,
    );

    invoke_signed(
        &ix,
        &[
            ctx.accounts.fee_payer.to_account_info(),
            ctx.accounts.channel.to_account_info(),
            ctx.accounts.system_program.to_account_info(),
        ],
        signer_seeds,
    )?;

    Ok(())
}

fn write_channel_state(
    accounts: &Open<'_>,
    deposit_amount: u64,
    salt: [u8; 32],
    authorized_signer: Pubkey,
    bump: u8,
) -> Result<()> {
    let channel = Channel {
        payer: accounts.payer.key(),
        payee: accounts.payee.key(),
        authorized_signer,
        mint: accounts.mint.key(),
        deposit: deposit_amount,
        settled: 0,
        close_requested_at: 0,
        salt,
        bump,
    };

    let mut data = accounts.channel.try_borrow_mut_data()?;
    let mut dst = &mut data[..];
    channel.try_serialize(&mut dst)?;
    Ok(())
}
