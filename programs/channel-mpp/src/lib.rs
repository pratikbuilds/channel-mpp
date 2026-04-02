use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod instructions;
pub mod state;
pub mod utils;
pub mod voucher;

declare_id!("BpctvuhDQZDbdWp438Jo1ubLAKQyrbGfsN7Q7EmdZJ6");
pub use instructions::open::*;
pub use instructions::settle::*;
pub use instructions::top_up::*;

#[program]
pub mod channel_mpp {
    use super::*;

    pub fn open<'info>(
        ctx: Context<'_, '_, '_, 'info, Open<'info>>,
        salt: [u8; 32],
        deposit_amount: u64,
        authorized_signer: Pubkey,
    ) -> Result<()> {
        instructions::open::open_handler(ctx, salt, deposit_amount, authorized_signer)
    }

    pub fn settle<'info>(
        ctx: Context<'_, '_, '_, 'info, Settle<'info>>,
        cumulative_amount: u64,
        voucher_data: Vec<u8>,
    ) -> Result<()> {
        instructions::settle::settle_handler(ctx, cumulative_amount, voucher_data)
    }

    pub fn top_up<'info>(
        ctx: Context<'_, '_, '_, 'info, TopUp<'info>>,
        amount: u64,
    ) -> Result<()> {
        instructions::top_up::top_up_handler(ctx, amount)
    }
}
