use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    sysvar::instructions::{load_current_index_checked, load_instruction_at_checked},
};
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

use crate::constants::CHANNEL_SEED_PREFIX;
use crate::errors::ChannelError;
use crate::state::Channel;
use crate::utils::validate_token_program_and_mint;
use crate::voucher::parse_voucher_data;

const ED25519_DATA_START: usize = 16;
const ED25519_PUBKEY_SIZE: usize = 32;
const ED25519_SIGNATURE_SIZE: usize = 64;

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
    #[account(address = anchor_lang::solana_program::sysvar::instructions::ID)]
    pub instructions_sysvar: UncheckedAccount<'info>,
}

pub fn settle_handler<'info>(
    ctx: Context<'_, '_, '_, 'info, Settle<'info>>,
    cumulative_amount: u64,
    voucher_data: Vec<u8>,
) -> Result<()> {
    validate_token_program_and_mint(
        &ctx.accounts.token_program.key(),
        ctx.accounts.mint.to_account_info().owner,
    )?;

    verify_voucher(&ctx, cumulative_amount, &voucher_data)?;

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
    let bump_seed = [ctx.accounts.channel.bump];
    let mint_key = ctx.accounts.mint.key();
    let signer_seeds: &[&[&[u8]]] = &[&[
        CHANNEL_SEED_PREFIX,
        ctx.accounts.channel.payer.as_ref(),
        ctx.accounts.channel.payee.as_ref(),
        mint_key.as_ref(),
        ctx.accounts.channel.salt.as_ref(),
        ctx.accounts.channel.authorized_signer.as_ref(),
        &bump_seed,
    ]];

    anchor_spl::token_interface::spl_token_2022::onchain::invoke_transfer_checked(
        &ctx.accounts.token_program.key(),
        ctx.accounts.escrow_token_account.to_account_info(),
        ctx.accounts.mint.to_account_info(),
        ctx.accounts.payee_token_account.to_account_info(),
        ctx.accounts.channel.to_account_info(),
        ctx.remaining_accounts,
        delta,
        ctx.accounts.mint.decimals,
        signer_seeds,
    )
    .map_err(anchor_lang::error::Error::from)?;

    ctx.accounts.channel.settled = cumulative_amount;

    Ok(())
}

fn verify_voucher(
    ctx: &Context<Settle>,
    cumulative_amount: u64,
    voucher_data: &[u8],
) -> Result<()> {
    let current_index = load_current_index_checked(&ctx.accounts.instructions_sysvar.to_account_info())
        .map_err(|_| error!(ChannelError::InvalidInstructionsSysvar))?;
    require!(current_index > 0, ChannelError::MissingEd25519Instruction);
    let prior_ix = load_instruction_at_checked(
        usize::from(current_index - 1),
        &ctx.accounts.instructions_sysvar.to_account_info(),
    )
    .map_err(|_| error!(ChannelError::MissingEd25519Instruction))?;

    require_keys_eq!(
        prior_ix.program_id,
        solana_sdk_ids::ed25519_program::ID,
        ChannelError::InvalidEd25519Instruction
    );
    verify_ed25519_instruction(&prior_ix.data, voucher_data, &ctx.accounts.channel.authorized_signer)?;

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

fn verify_ed25519_instruction(
    data: &[u8],
    expected_message: &[u8],
    expected_signer: &Pubkey,
) -> Result<()> {
    require!(data.len() >= ED25519_DATA_START, ChannelError::InvalidEd25519Instruction);
    require!(data[0] == 1, ChannelError::InvalidEd25519Instruction);

    let signature_offset = read_u16(data, 2)?;
    let signature_instruction_index = read_u16(data, 4)?;
    let public_key_offset = read_u16(data, 6)?;
    let public_key_instruction_index = read_u16(data, 8)?;
    let message_data_offset = read_u16(data, 10)?;
    let message_data_size = read_u16(data, 12)?;
    let message_instruction_index = read_u16(data, 14)?;

    require!(
        signature_instruction_index == u16::MAX
            && public_key_instruction_index == u16::MAX
            && message_instruction_index == u16::MAX,
        ChannelError::InvalidEd25519Instruction
    );

    let expected_pubkey_offset = ED25519_DATA_START;
    let expected_signature_offset = expected_pubkey_offset + ED25519_PUBKEY_SIZE;
    let expected_message_offset = expected_signature_offset + ED25519_SIGNATURE_SIZE;
    require!(
        usize::from(public_key_offset) == expected_pubkey_offset
            && usize::from(signature_offset) == expected_signature_offset
            && usize::from(message_data_offset) == expected_message_offset,
        ChannelError::InvalidEd25519Instruction
    );
    require!(
        usize::from(message_data_size) == expected_message.len(),
        ChannelError::InvalidEd25519Instruction
    );

    let pubkey_end = expected_pubkey_offset + ED25519_PUBKEY_SIZE;
    let message_start = usize::from(message_data_offset);
    let message_end = message_start + expected_message.len();
    require!(data.len() == message_end, ChannelError::InvalidEd25519Instruction);
    require!(
        data[expected_pubkey_offset..pubkey_end] == expected_signer.to_bytes(),
        ChannelError::InvalidVoucherSigner
    );
    require!(
        data[message_start..message_end] == *expected_message,
        ChannelError::InvalidVoucherMessage
    );

    Ok(())
}

fn read_u16(data: &[u8], offset: usize) -> Result<u16> {
    let end = offset
        .checked_add(2)
        .ok_or_else(|| error!(ChannelError::InvalidEd25519Instruction))?;
    let bytes = data
        .get(offset..end)
        .ok_or_else(|| error!(ChannelError::InvalidEd25519Instruction))?;
    Ok(u16::from_le_bytes([bytes[0], bytes[1]]))
}
