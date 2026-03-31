use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{
        burn, transfer_checked, Burn, Mint, TokenAccount, TokenInterface, TransferChecked,
    },
};

use crate::{errors::AmmError, state::Pool};

#[derive(Accounts)]
pub struct RemoveLiquidity<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        seeds = [b"pool", pool.owner.as_ref(), pool.seed.to_le_bytes().as_ref()],
        bump = pool.bump,
    )]
    pub pool: Account<'info, Pool>,

    #[account(
        mut,
        seeds = [b"lp", pool.key().as_ref()],
        bump = pool.lp_mint_bump,
        mint::authority = pool,
        mint::token_program = token_program,
        constraint = lp_mint.key() == pool.lp_mint @ AmmError::InvalidLPMint,
    )]
    pub lp_mint: Box<InterfaceAccount<'info, Mint>>,

    pub mint_a: Box<InterfaceAccount<'info, Mint>>,
    pub mint_b: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        associated_token::mint = mint_a,
        associated_token::authority = pool,
        associated_token::token_program = token_program,
    )]
    pub vault_a: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        associated_token::mint = mint_b,
        associated_token::authority = pool,
        associated_token::token_program = token_program,
    )]
    pub vault_b: Box<InterfaceAccount<'info, TokenAccount>>,

    // init_if_needed — user may not have token accounts for underlying tokens
    #[account(
        init_if_needed,
        payer = user,
        associated_token::mint = mint_a,
        associated_token::authority = user,
        associated_token::token_program = token_program,
    )]
    pub user_ata_a: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        init_if_needed,
        payer = user,
        associated_token::mint = mint_b,
        associated_token::authority = user,
        associated_token::token_program = token_program,
    )]
    pub user_ata_b: Box<InterfaceAccount<'info, TokenAccount>>,

    // mut only — must already exist to have LP tokens to burn
    #[account(
        mut,
        associated_token::mint = lp_mint,
        associated_token::authority = user,
        associated_token::token_program = token_program,
    )]
    pub user_ata_lp: Box<InterfaceAccount<'info, TokenAccount>>,

    pub associated_token_program: Program<'info, AssociatedToken>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

impl<'info> RemoveLiquidity<'info> {
    pub fn remove_liquidity(&mut self, lp_amount: u64, min_a: u64, min_b: u64) -> Result<()> {
        // 1. Validate inputs
        require!(lp_amount > 0, AmmError::InvalidAmount);
        require!(
            lp_amount <= self.user_ata_lp.amount,
            AmmError::InsufficientLpTokens
        );

        // 2. Read current pool state
        let reserve_a = self.vault_a.amount;
        let reserve_b = self.vault_b.amount;
        let lp_supply = self.lp_mint.supply;

        // 3. EmptyPool check BEFORE division
        require!(lp_supply > 0, AmmError::EmptyPool);

        // 4. Calculate token amounts to return
        let amount_a = (lp_amount as u128)
            .checked_mul(reserve_a as u128)
            .ok_or(AmmError::Overflow)?
            .checked_div(lp_supply as u128)
            .ok_or(AmmError::Overflow)? as u64;

        let amount_b = (lp_amount as u128)
            .checked_mul(reserve_b as u128)
            .ok_or(AmmError::Overflow)?
            .checked_div(lp_supply as u128)
            .ok_or(AmmError::Overflow)? as u64;

        // 5. Slippage check
        require!(amount_a >= min_a, AmmError::SlippageExceeded);
        require!(amount_b >= min_b, AmmError::SlippageExceeded);

        // 6. Burn LP tokens first — before releasing any funds
        burn(
            CpiContext::new(
                self.token_program.to_account_info(),
                Burn {
                    mint: self.lp_mint.to_account_info(),
                    from: self.user_ata_lp.to_account_info(),
                    authority: self.user.to_account_info(),
                },
            ),
            lp_amount,
        )?;

        let seeds = &[
            b"pool",
            self.pool.owner.as_ref(),
            &self.pool.seed.to_le_bytes(),
            &[self.pool.bump],
        ];
        let signer_seeds = &[&seeds[..]];

        // 7. Transfer token A from vault to user
        transfer_checked(
            CpiContext::new_with_signer(
                self.token_program.to_account_info(),
                TransferChecked {
                    from: self.vault_a.to_account_info(),
                    to: self.user_ata_a.to_account_info(),
                    mint: self.mint_a.to_account_info(),
                    authority: self.pool.to_account_info(),
                },
                signer_seeds,
            ),
            amount_a,
            self.mint_a.decimals,
        )?;

        // 8. Transfer token B from vault to user
        transfer_checked(
            CpiContext::new_with_signer(
                self.token_program.to_account_info(),
                TransferChecked {
                    from: self.vault_b.to_account_info(),
                    to: self.user_ata_b.to_account_info(),
                    mint: self.mint_b.to_account_info(),
                    authority: self.pool.to_account_info(),
                },
                signer_seeds,
            ),
            amount_b,
            self.mint_b.decimals,
        )?;

        Ok(())
    }
}

pub fn remove_liquidity_handler(
    ctx: Context<RemoveLiquidity>,
    lp_amount: u64,
    min_a: u64,
    min_b: u64,
) -> Result<()> {
    ctx.accounts.remove_liquidity(lp_amount, min_a, min_b)
}
