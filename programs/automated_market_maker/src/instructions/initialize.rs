use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

use crate::errors::AmmError;
use crate::state::Pool;

#[derive(Accounts)]
#[instruction(seed: u64)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        init,
        payer = owner,
        space = 8 + Pool::INIT_SPACE,
        seeds = [b"pool", owner.key().as_ref(), seed.to_le_bytes().as_ref()],
        bump
    )]
    pub pool: Account<'info, Pool>,

    #[account(
        mint::token_program = token_program
    )]
    pub mint_a: InterfaceAccount<'info, Mint>,

    #[account(
        mint::token_program = token_program
    )]
    pub mint_b: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        payer = owner,
        seeds = [b"lp", pool.key().as_ref()],
        bump,
        mint::decimals = 6,
        mint::authority = pool,
        mint::freeze_authority = pool,
        mint::token_program = token_program,
    )]
    pub lp_mint: InterfaceAccount<'info, Mint>,

    #[account(
        init,
        payer = owner,
        associated_token::mint = mint_a,
        associated_token::authority = pool,
        associated_token::token_program = token_program
    )]
    pub vault_a: InterfaceAccount<'info, TokenAccount>,

    #[account(
        init,
        payer = owner,
        associated_token::mint = mint_b,
        associated_token::authority = pool,
        associated_token::token_program = token_program
    )]
    pub vault_b: InterfaceAccount<'info, TokenAccount>,

    pub associated_token_program: Program<'info, AssociatedToken>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

impl<'info> Initialize<'info> {
    pub fn initialize(&mut self, seed: u64, fee_bps: u16, bumps: &InitializeBumps) -> Result<()> {
        require!(fee_bps < 10_000, AmmError::InvalidFee);
        require_keys_neq!(self.mint_a.key(), self.mint_b.key(), AmmError::SameMint);

        self.pool.set_inner(Pool {
            seed,
            owner: self.owner.key(),
            mint_a: self.mint_a.key(),
            mint_b: self.mint_b.key(),
            vault_a: self.vault_a.key(),
            vault_b: self.vault_b.key(),
            lp_mint: self.lp_mint.key(),
            fee_bps,
            bump: bumps.pool,
            lp_mint_bump: bumps.lp_mint,
        });

        Ok(())
    }
}

pub fn initialize_handler(ctx: Context<Initialize>, seed: u64, fee_bps: u16) -> Result<()> {
    ctx.accounts.initialize(seed, fee_bps, &ctx.bumps)
}
