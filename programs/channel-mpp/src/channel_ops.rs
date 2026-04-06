use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked,
};

use crate::constants::{CHANNEL_GRACE_PERIOD_SECONDS, CHANNEL_SEED_PREFIX};
use crate::errors::ChannelError;
use crate::state::{Channel, ClosedChannel};

pub const ED25519_DATA_START: usize = 16;
pub const ED25519_PUBKEY_SIZE: usize = 32;
pub const ED25519_SIGNATURE_SIZE: usize = 64;

pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");

pub fn load_channel(channel_info: &AccountInfo<'_>) -> Result<Channel> {
    let data = channel_info.try_borrow_data()?;
    let mut slice: &[u8] = &data;
    Channel::try_deserialize(&mut slice)
}

pub fn channel_signer_seeds<'a>(channel: &'a Channel, mint: &'a Pubkey) -> [&'a [u8]; 7] {
    [
        CHANNEL_SEED_PREFIX,
        channel.payer.as_ref(),
        channel.payee.as_ref(),
        mint.as_ref(),
        channel.salt.as_ref(),
        channel.authorized_signer.as_ref(),
        std::slice::from_ref(&channel.bump),
    ]
}

pub fn transfer_from_escrow<'info>(
    channel: &Channel,
    channel_info: &AccountInfo<'info>,
    mint: &InterfaceAccount<'info, Mint>,
    escrow_token_account: &InterfaceAccount<'info, TokenAccount>,
    destination_token_account: &InterfaceAccount<'info, TokenAccount>,
    token_program: &Interface<'info, TokenInterface>,
    remaining_accounts: &[AccountInfo<'info>],
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }

    let mint_key = mint.key();
    let seeds = channel_signer_seeds(channel, &mint_key);
    let signer_seeds: &[&[&[u8]]] = &[&seeds];

    invoke_transfer_checked(
        escrow_token_account.to_account_info(),
        mint.to_account_info(),
        destination_token_account.to_account_info(),
        channel_info.clone(),
        token_program.to_account_info(),
        remaining_accounts,
        amount,
        mint.decimals,
        signer_seeds,
    )?;

    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn invoke_transfer_checked<'info>(
    source: AccountInfo<'info>,
    mint: AccountInfo<'info>,
    destination: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    token_program: AccountInfo<'info>,
    _remaining_accounts: &[AccountInfo<'info>],
    amount: u64,
    decimals: u8,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    let accounts = TransferChecked {
        from: source,
        mint,
        to: destination,
        authority,
    };
    let cpi_ctx = CpiContext::new_with_signer(*token_program.key, accounts, signer_seeds);
    transfer_checked(cpi_ctx, amount, decimals)
}

pub fn assert_close_ready(channel: &Channel) -> Result<()> {
    require!(
        channel.close_requested_at > 0,
        ChannelError::CloseNotRequested
    );
    let now = Clock::get()?.unix_timestamp;
    let deadline = close_deadline(channel)?;
    require!(now >= deadline, ChannelError::GracePeriodActive);
    Ok(())
}

pub fn assert_payee_can_claim(channel: &Channel) -> Result<()> {
    if channel.close_requested_at == 0 {
        return Ok(());
    }

    let now = Clock::get()?.unix_timestamp;
    let deadline = close_deadline(channel)?;
    require!(now < deadline, ChannelError::GracePeriodExpired);
    Ok(())
}

pub fn finalize_channel<'info>(
    channel: &AccountInfo<'info>,
    payer: &AccountInfo<'info>,
) -> Result<()> {
    let current_lamports = channel.lamports();
    let tombstone_len = 8usize;
    let tombstone_rent = Rent::get()?.minimum_balance(tombstone_len);

    if current_lamports > tombstone_rent {
        let refund = current_lamports - tombstone_rent;
        **channel.try_borrow_mut_lamports()? -= refund;
        **payer.try_borrow_mut_lamports()? += refund;
    }

    channel.resize(tombstone_len)?;
    let mut data = channel.try_borrow_mut_data()?;
    data[..8].copy_from_slice(&ClosedChannel::DISCRIMINATOR);
    Ok(())
}

pub fn verify_ed25519_instruction(
    data: &[u8],
    expected_message: &[u8],
    expected_signer: &Pubkey,
) -> Result<()> {
    require!(
        data.len() >= ED25519_DATA_START,
        ChannelError::InvalidEd25519Instruction
    );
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
    require!(
        data.len() == message_end,
        ChannelError::InvalidEd25519Instruction
    );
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

fn close_deadline(channel: &Channel) -> Result<i64> {
    channel
        .close_requested_at
        .checked_add(CHANNEL_GRACE_PERIOD_SECONDS)
        .ok_or_else(|| error!(ChannelError::RefundOverflow))
}
