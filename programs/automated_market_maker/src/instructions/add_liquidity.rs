use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{
        mint_to, transfer_checked, Mint, MintTo, TokenAccount, TokenInterface, TransferChecked,
    },
};

use crate::{errors::AmmError, helpers::integer_sqrt, state::Pool};

#[derive(Accounts)]
pub struct AddLiquidity<'info> {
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
    pub lp_mint: InterfaceAccount<'info, Mint>,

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

    #[account(
        mut,
        associated_token::mint = mint_a,
        associated_token::authority = user,
        associated_token::token_program = token_program,
    )]
    pub user_ata_a: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        associated_token::mint = mint_b,
        associated_token::authority = user,
        associated_token::token_program = token_program,
    )]
    pub user_ata_b: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        init_if_needed,
        payer = user,
        associated_token::mint = lp_mint,
        associated_token::authority = user,
        associated_token::token_program = token_program,
    )]
    pub user_ata_lp: Box<InterfaceAccount<'info, TokenAccount>>,

    pub associated_token_program: Program<'info, AssociatedToken>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

impl<'info> AddLiquidity<'info> {
    pub fn add_liquidity(&mut self, amount_a: u64, amount_b: u64, min_lp: u64) -> Result<()> {
        require!(amount_a > 0 && amount_b > 0, AmmError::InvalidAmount);
        require_keys_neq!(self.mint_a.key(), self.mint_b.key(), AmmError::SameMint);

        let reserve_a = self.vault_a.amount;
        let reserve_b = self.vault_b.amount;
        let lp_supply = self.lp_mint.supply;

        let lp_amount = if lp_supply == 0 {
            // first deposit — geometric mean sets the initial price
            integer_sqrt(
                (amount_a as u128)
                    .checked_mul(amount_b as u128)
                    .ok_or(AmmError::Overflow)?,
            )?
        } else {
            // subsequent deposit — proportional to the smaller contribution
            let lp_from_a = (amount_a as u128)
                .checked_mul(lp_supply as u128)
                .ok_or(AmmError::Overflow)?
                .checked_div(reserve_a as u128)
                .ok_or(AmmError::Overflow)? as u64;

            let lp_from_b = (amount_b as u128)
                .checked_mul(lp_supply as u128)
                .ok_or(AmmError::Overflow)?
                .checked_div(reserve_b as u128)
                .ok_or(AmmError::Overflow)? as u64;

            lp_from_a.min(lp_from_b)
        };

        require!(lp_amount >= min_lp, AmmError::SlippageExceeded);

        // User transfers token A and B into vaults — user signs implicitly
        transfer_checked(
            CpiContext::new(
                self.token_program.to_account_info(),
                TransferChecked {
                    from: self.user_ata_a.to_account_info(),
                    to: self.vault_a.to_account_info(),
                    mint: self.mint_a.to_account_info(),
                    authority: self.user.to_account_info(),
                },
            ),
            amount_a,
            self.mint_a.decimals,
        )?;

        transfer_checked(
            CpiContext::new(
                self.token_program.to_account_info(),
                TransferChecked {
                    from: self.user_ata_b.to_account_info(),
                    to: self.vault_b.to_account_info(),
                    mint: self.mint_b.to_account_info(),
                    authority: self.user.to_account_info(),
                },
            ),
            amount_b,
            self.mint_b.decimals,
        )?;

        // Pool PDA signs to mint LP tokens to the user
        let seeds = &[
            b"pool",
            self.pool.owner.as_ref(),
            &self.pool.seed.to_le_bytes(),
            &[self.pool.bump],
        ];
        let signer_seeds = &[&seeds[..]];

        mint_to(
            CpiContext::new_with_signer(
                self.token_program.to_account_info(),
                MintTo {
                    mint: self.lp_mint.to_account_info(),
                    to: self.user_ata_lp.to_account_info(),
                    authority: self.pool.to_account_info(),
                },
                signer_seeds,
            ),
            lp_amount,
        )?;

        Ok(())
    }
}

pub fn add_liquidity_handler(
    ctx: Context<AddLiquidity>,
    amount_a: u64,
    amount_b: u64,
    min_lp: u64,
) -> Result<()> {
    ctx.accounts.add_liquidity(amount_a, amount_b, min_lp)
}
