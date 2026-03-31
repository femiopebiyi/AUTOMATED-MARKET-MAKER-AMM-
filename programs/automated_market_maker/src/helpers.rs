use crate::errors::AmmError;
use anchor_lang::prelude::*;

pub fn integer_sqrt(n: u128) -> Result<u64> {
    if n == 0 {
        return Ok(0);
    }
    let mut x = n;
    let mut y = (x + 1) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    u64::try_from(x).map_err(|_| error!(AmmError::Overflow))
}
