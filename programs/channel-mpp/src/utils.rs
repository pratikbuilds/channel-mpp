use anchor_lang::prelude::*;

use crate::constants::CHANNEL_SEED_PREFIX;
use crate::errors::ChannelError;

pub fn validate_token_program(token_program: Pubkey) -> Result<()> {
    require!(
        token_program == anchor_spl::token::ID || token_program == anchor_spl::token_2022::ID,
        ChannelError::UnsupportedTokenProgram
    );
    Ok(())
}

pub fn validate_token_program_and_mint(
    token_program: &Pubkey,
    mint_owner: &Pubkey,
) -> Result<()> {
    validate_token_program(*token_program)?;
    require_keys_eq!(
        *mint_owner,
        *token_program,
        ChannelError::InvalidMintProgram
    );
    Ok(())
}

pub fn channel_seeds<'a>(
    payer: &'a Pubkey,
    payee: &'a Pubkey,
    mint: &'a Pubkey,
    salt: &'a [u8; 32],
    authorized_signer: &'a Pubkey,
) -> [&'a [u8]; 6] {
    [
        CHANNEL_SEED_PREFIX,
        payer.as_ref(),
        payee.as_ref(),
        mint.as_ref(),
        salt.as_ref(),
        authorized_signer.as_ref(),
    ]
}
