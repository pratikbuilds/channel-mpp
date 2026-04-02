use anchor_lang::prelude::*;

declare_id!("BpctvuhDQZDbdWp438Jo1ubLAKQyrbGfsN7Q7EmdZJ6");

#[program]
pub mod channel_mpp {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        msg!("Greetings from: {:?}", ctx.program_id);
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize {}
