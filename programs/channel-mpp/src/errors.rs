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
    #[msg("The escrow token account mint is invalid.")]
    InvalidEscrowMint,
    #[msg("The mint account is owned by a different token program than the provided token program.")]
    InvalidMintProgram,
    #[msg("The payer signer is invalid.")]
    InvalidPayer,
    #[msg("The payee signer is invalid.")]
    InvalidPayee,
    #[msg("The payee token account is not owned by the payee.")]
    InvalidPayeeTokenOwner,
    #[msg("The payee token account mint does not match the requested mint.")]
    InvalidPayeeTokenMint,
    #[msg("The instructions sysvar account is invalid.")]
    InvalidInstructionsSysvar,
    #[msg("A required Ed25519 verification instruction is missing.")]
    MissingEd25519Instruction,
    #[msg("The Ed25519 verification instruction is invalid.")]
    InvalidEd25519Instruction,
    #[msg("The voucher signer does not match the channel authorized signer.")]
    InvalidVoucherSigner,
    #[msg("The voucher message bytes do not match the verified Ed25519 payload.")]
    InvalidVoucherMessage,
    #[msg("The voucher payload is malformed.")]
    MalformedVoucher,
    #[msg("The voucher channel ID is invalid.")]
    InvalidVoucherChannel,
    #[msg("The voucher amount is invalid.")]
    InvalidVoucherAmount,
    #[msg("The voucher expiration timestamp is invalid.")]
    InvalidVoucherExpiration,
    #[msg("The voucher has expired.")]
    ExpiredVoucher,
    #[msg("The cumulative settlement amount must increase.")]
    NonIncreasingSettlement,
    #[msg("The cumulative settlement amount exceeds the deposit.")]
    SettlementExceedsDeposit,
    #[msg("The deposit amount overflowed.")]
    DepositOverflow,
}
