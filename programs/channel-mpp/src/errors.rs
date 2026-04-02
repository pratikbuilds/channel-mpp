use anchor_lang::prelude::*;

#[error_code]
pub enum ChannelError {
    #[msg("Deposit amount must be greater than zero.")]
    InvalidDepositAmount,
    #[msg("The provided token program is not supported.")]
    UnsupportedTokenProgram,
    #[msg("The channel PDA is already initialized.")]
    ChannelAlreadyInitialized,
    #[msg("The channel PDA was finalized previously and cannot be reopened.")]
    ChannelTombstoned,
    #[msg("The channel PDA is occupied by unexpected account data.")]
    InvalidChannelAccount,
    #[msg("The payer token account is not owned by the payer.")]
    InvalidPayerTokenOwner,
    #[msg("The payer token account mint does not match the requested mint.")]
    InvalidPayerTokenMint,
    #[msg("The escrow token account does not match the expected associated token account.")]
    InvalidEscrowTokenAccount,
    #[msg("The escrow token account owner is invalid.")]
    InvalidEscrowTokenOwner,
    #[msg("The mint account is owned by a different token program than the provided token program.")]
    InvalidMintProgram,
}
