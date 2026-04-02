use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod instructions;
pub mod state;

declare_id!("BpctvuhDQZDbdWp438Jo1ubLAKQyrbGfsN7Q7EmdZJ6");
pub use instructions::open::*;

#[program]
pub mod channel_mpp {
    use super::*;

    pub fn open<'info>(
        ctx: Context<'_, '_, '_, 'info, Open<'info>>,
        salt: [u8; 32],
        deposit_amount: u64,
        authorized_signer: Pubkey,
    ) -> Result<()> {
        instructions::handler(ctx, salt, deposit_amount, authorized_signer)
    }
}
