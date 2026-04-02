use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Channel {
    pub payer: Pubkey,
    pub payee: Pubkey,
    pub authorized_signer: Pubkey,
    pub deposit: u64,
    pub settled: u64,
    pub close_requested_at: i64,
    pub bump: u8,
}

#[account]
pub struct ClosedChannel;
