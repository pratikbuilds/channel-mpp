use anchor_lang::prelude::*;

pub mod channel_ops;
pub mod constants;
pub mod errors;
pub mod instructions;
pub mod state;
pub mod utils;
pub mod voucher;

declare_id!("BpctvuhDQZDbdWp438Jo1ubLAKQyrbGfsN7Q7EmdZJ6");
pub use instructions::close::*;
pub use instructions::open::*;
pub use instructions::request_close::*;
pub use instructions::settle::*;
pub use instructions::top_up::*;
pub use instructions::withdraw::*;

#[program]
pub mod channel_mpp {
    use super::*;

    pub fn open<'info>(
        ctx: Context<'info, Open<'info>>,
        salt: [u8; 32],
        deposit_amount: u64,
        authorized_signer: Pubkey,
    ) -> Result<()> {
        instructions::open::open_handler(ctx, salt, deposit_amount, authorized_signer)
    }

    pub fn settle<'info>(
        ctx: Context<'info, Settle<'info>>,
        cumulative_amount: u64,
        voucher_data: Vec<u8>,
    ) -> Result<()> {
        instructions::settle::settle_handler(ctx, cumulative_amount, voucher_data)
    }

    pub fn top_up<'info>(ctx: Context<'info, TopUp<'info>>, amount: u64) -> Result<()> {
        instructions::top_up::top_up_handler(ctx, amount)
    }

    pub fn request_close<'info>(ctx: Context<'info, RequestClose<'info>>) -> Result<()> {
        instructions::request_close::request_close_handler(ctx)
    }

    pub fn withdraw<'info>(ctx: Context<'info, Withdraw<'info>>) -> Result<()> {
        instructions::withdraw::withdraw_handler(ctx)
    }

    pub fn close<'info>(
        ctx: Context<'info, Close<'info>>,
        cumulative_amount: Option<u64>,
        voucher_data: Option<Vec<u8>>,
    ) -> Result<()> {
        instructions::close::close_handler(ctx, cumulative_amount, voucher_data)
    }
}
