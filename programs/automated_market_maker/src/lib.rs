use anchor_lang::prelude::*;

mod errors;
mod helpers;
mod instructions;
mod state;

use instructions::*;

declare_id!("AviqpzFyHcRgqMzeLPd5UmfJbKtvsZMxngCQvrNDxyuj");

#[program]
pub mod automated_market_maker {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, seed: u64, fee_bps: u16) -> Result<()> {
        instructions::initialize::initialize_handler(ctx, seed, fee_bps)
    }

    pub fn add_liquidity(
        ctx: Context<AddLiquidity>,
        amount_a: u64,
        amount_b: u64,
        min_lp: u64,
    ) -> Result<()> {
        instructions::add_liquidity::add_liquidity_handler(ctx, amount_a, amount_b, min_lp)
    }

    pub fn remove_liquidity(
        ctx: Context<RemoveLiquidity>,
        lp_amount: u64,
        min_a: u64,
        min_b: u64,
    ) -> Result<()> {
        instructions::remove_liquidity::remove_liquidity_handler(ctx, lp_amount, min_a, min_b)
    }

    pub fn swap(
        ctx: Context<Swap>,
        amount_in: u64,
        min_amount_out: u64,
        a_to_b: bool,
    ) -> Result<()> {
        instructions::swap::swap_handler(ctx, amount_in, min_amount_out, a_to_b)
    }
}
