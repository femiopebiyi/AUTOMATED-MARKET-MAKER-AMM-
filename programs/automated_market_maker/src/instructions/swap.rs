use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{transfer_checked, Mint, TokenAccount, TokenInterface, TransferChecked},
};

use crate::{errors::AmmError, state::Pool};

#[derive(Accounts)]
pub struct Swap<'info> {
    #[account(mut)]
    pub user: Signer<'info>,

    #[account(
        seeds = [b"pool", pool.owner.as_ref(), pool.seed.to_le_bytes().as_ref()],
        bump = pool.bump,
    )]
    pub pool: Account<'info, Pool>,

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

    // init_if_needed — user may not have both token accounts yet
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

    pub associated_token_program: Program<'info, AssociatedToken>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

impl<'info> Swap<'info> {
    pub fn swap(&mut self, amount_in: u64, min_amount_out: u64, a_to_b: bool) -> Result<()> {
        // 1. Validate input
        require!(amount_in > 0, AmmError::InvalidAmount);

        // 2. Read reserves based on direction
        let (reserve_in, reserve_out) = if a_to_b {
            (self.vault_a.amount, self.vault_b.amount)
        } else {
            (self.vault_b.amount, self.vault_a.amount)
        };

        // 3. Reserves must not be zero
        require!(reserve_in > 0 && reserve_out > 0, AmmError::ZeroReserves);

        // 4. Apply fee — amount_in_with_fee is ONLY used for math, not transfers
        let fee_numerator = 10_000u128 - self.pool.fee_bps as u128;
        let amount_in_with_fee = (amount_in as u128)
            .checked_mul(fee_numerator)
            .ok_or(AmmError::Overflow)?
            .checked_div(10_000)
            .ok_or(AmmError::Overflow)?;

        // 5. Constant product formula
        let numerator = (reserve_out as u128)
            .checked_mul(amount_in_with_fee)
            .ok_or(AmmError::Overflow)?;

        let denominator = (reserve_in as u128)
            .checked_add(amount_in_with_fee)
            .ok_or(AmmError::Overflow)?;

        let amount_out = numerator
            .checked_div(denominator)
            .ok_or(AmmError::Overflow)? as u64;

        // 6. Output validation
        require!(amount_out > 0, AmmError::InsufficientOutputAmount);
        require!(amount_out < reserve_out, AmmError::InsufficientOutputAmount);

        // 7. Slippage check
        require!(amount_out >= min_amount_out, AmmError::SlippageExceeded);

        // 8. PDA signer seeds for vault outbound transfers
        let seeds = &[
            b"pool",
            self.pool.owner.as_ref(),
            &self.pool.seed.to_le_bytes(),
            &[self.pool.bump],
        ];
        let signer_seeds = &[&seeds[..]];

        // 9. Execute transfers based on direction
        match a_to_b {
            true => {
                // User sends token A into vault_a (full amount_in, fee stays as reserve growth)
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
                    amount_in, // full amount_in goes into vault
                    self.mint_a.decimals,
                )?;

                // Pool sends token B out of vault_b to user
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
                    amount_out, // calculated output leaves vault
                    self.mint_b.decimals,
                )?;
            }

            false => {
                // User sends token B into vault_b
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
                    amount_in, // full amount_in goes into vault
                    self.mint_b.decimals,
                )?;

                // Pool sends token A out of vault_a to user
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
                    amount_out, // calculated output leaves vault
                    self.mint_a.decimals,
                )?;
            }
        }

        Ok(())
    }
}

pub fn swap_handler(
    ctx: Context<Swap>,
    amount_in: u64,
    min_amount_out: u64,
    a_to_b: bool,
) -> Result<()> {
    ctx.accounts.swap(amount_in, min_amount_out, a_to_b)
}
