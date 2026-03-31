use anchor_lang::prelude::*;

#[error_code]
pub enum AmmError {
    #[msg("Fee basis points must be less than 10000")]
    InvalidFee,
    #[msg("Token A and Token B mints must be different")]
    SameMint,
    #[msg("Slippage tolerance exceeded")]
    SlippageExceeded,
    #[msg("Invalid amount — must be greater than zero")]
    InvalidAmount,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Invalid LP mint")]
    InvalidLPMint,
    #[msg("Insufficient LP tokens")]
    InsufficientLpTokens,
    #[msg("Pool is empty")]
    EmptyPool,
    #[msg("Insufficient output amount")]
    InsufficientOutputAmount,
    #[msg("Pool reserves are zero")]
    ZeroReserves,
}
