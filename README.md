# Solana Automated Market Maker (AMM) TESTING

A constant product automated market maker built on Solana using the Anchor framework. Liquidity providers deposit token pairs into pools and earn fees on every swap. Traders swap between tokens at prices determined entirely by the pool's reserve ratio, with no order book and no oracle.

---

## How It Works

The program has four instructions:

**Initialize:** the pool owner creates a trading pool for a specific token pair. A liquidity provider (LP) mint is created as a program-derived address (PDA) to represent ownership shares in the pool. The pool stores the fee rate and references to both token vaults.

**Add Liquidity:** users deposit both tokens into the pool vaults and receive LP tokens in return. LP tokens represent a proportional share of the pool. On the first deposit, the initial price ratio is set by the depositor. On subsequent deposits, the existing ratio must be respected.

**Remove Liquidity:** users burn their LP tokens and receive a proportional share of both token vaults back. The share of each token returned is calculated based on the current vault balances at the time of withdrawal.

**Swap:** users send one token and receive the other. The exchange rate is determined by the constant product formula. A fee is charged on every swap, which stays in the pool and accrues to liquidity providers.

---

## The Constant Product Formula

The AMM enforces one invariant across every swap:

```
x * y = k
```

Where `x` is the reserve of token A, `y` is the reserve of token B, and `k` is a constant that must hold after every trade. When a user adds token A, `x` increases, which forces `y` to decrease. That is how the output amount is determined.

The output for a given input is calculated as:

```
amount_in_with_fee = amount_in * (10_000 - fee_bps) / 10_000
amount_out         = reserve_out * amount_in_with_fee / (reserve_in + amount_in_with_fee)
```

The fee is not extracted from the pool. The full `amount_in` enters the vault, but only the fee-reduced portion is used in the formula. The difference stays in the reserve permanently, causing `k` to grow slightly after every swap. This growth is how liquidity providers earn yield.

---

## Liquidity Tokens

LP tokens represent ownership of the pool. Their value changes as trading fees accumulate.

**First deposit:** LP tokens are minted using the geometric mean of the two deposit amounts:

```
lp_amount = sqrt(amount_a * amount_b)
```

This is scale-invariant, meaning depositing `1000/10` and `2000/20` produce equivalent LP ratios.

**Subsequent deposits:** LP tokens are minted proportionally to the smaller of the two contributions relative to existing reserves:

```
lp_from_a = amount_a * lp_supply / reserve_a
lp_from_b = amount_b * lp_supply / reserve_b
lp_amount = min(lp_from_a, lp_from_b)
```

Depositing out of ratio does not earn extra LP tokens. The excess stays in the vault and benefits existing liquidity providers.

**Withdrawal:** tokens returned are proportional to the LP tokens burned:

```
amount_a = lp_amount * reserve_a / lp_supply
amount_b = lp_amount * reserve_b / lp_supply
```

---

## Slippage Protection

All three user-facing instructions accept a minimum output parameter:

- `add_liquidity` accepts `min_lp`, the minimum LP tokens to accept
- `remove_liquidity` accepts `min_a` and `min_b`, the minimum of each token to accept
- `swap` accepts `min_amount_out`, the minimum output token amount to accept

If market conditions change between signing and execution, the transaction reverts cleanly instead of silently giving the user a worse deal.

---

## Price Impact

The constant product formula means large trades move the price more than small ones. The ratio of `amount_in` to `reserve_in` determines how much the price shifts. Trades that are large relative to the pool size will receive significantly less than the spot price.

---

## Program Accounts

**Pool:** global pool config stored in a PDA derived from `[b"pool", owner, seed]`. Stores the fee rate, both mint addresses, vault addresses, LP mint address, and bump values.

**LP Mint:** SPL mint PDA derived from `[b"lp", pool]`. The pool PDA is the mint authority, so only the program can mint or burn LP tokens. Users cannot create LP tokens outside of the program.

**Vault A:** associated token account (ATA) holding token A reserves, owned by the pool PDA.

**Vault B:** associated token account (ATA) holding token B reserves, owned by the pool PDA.

---

## Project Structure

```
programs/automated_market_maker/src/
├── lib.rs
├── instructions/
│   ├── mod.rs
│   ├── initialize.rs
│   ├── add_liquidity.rs
│   ├── remove_liquidity.rs
│   └── swap.rs
├── state/
│   ├── mod.rs
│   └── pool.rs
├── helpers.rs
└── errors.rs

tests/
└── automated_market_maker.ts
```

---

## Prerequisites

- Rust
- Solana CLI
- Anchor CLI
- Node.js 20+
- Yarn

---

## Setup

Clone the repository and install dependencies:

```bash
git clone <repo-url>
cd automated_market_maker
yarn install
```

---

## Building and Deploying

```bash
anchor build
anchor deploy
```

The program is configured to deploy to Devnet. Update `Anchor.toml` to change the target cluster.

---

## Running Tests

The test suite is organized by instruction. Each suite creates its own isolated pool with a random seed so tests never conflict across runs:

```bash
# full suite
anchor run test

# individual suites
anchor run test-init
anchor run test-add
anchor run test-swap
anchor run test-remove
```

---

## Configuration

When initializing a pool the owner sets:

| Parameter | Description |
|---|---|
| `seed` | Unique u64 used to derive the pool PDA. Allows multiple pools per owner. |
| `fee_bps` | Swap fee in basis points (e.g. 30 = 0.3%). Must be less than 10000. |

The two mints (`mint_a` and `mint_b`) must be different. A pool of identical tokens is rejected at initialization.

---

## Fee Collection

Fees are collected passively. On every swap the full `amount_in` enters the vault, but the output is calculated using a slightly smaller effective input. The difference between actual input and effective input stays in the vault permanently. Over time this causes the vault balances to grow relative to outstanding LP token supply, meaning each LP token becomes redeemable for slightly more of each token over time.

There is no explicit fee claim instruction. Fees are automatically realized when a liquidity provider calls `remove_liquidity`.

---

## Token Standard

The program uses `token_interface` and `InterfaceAccount` throughout, making it compatible with both the original SPL Token program and Token-2022. Any mint from either program can be used as token A or token B in a pool.

---

## Security Considerations

**LP mint is PDA-derived.** The LP mint address is derived from the pool PDA with seeds. Anchor re-derives and verifies the address on every instruction, making it impossible to substitute a different mint.

**Vaults validated by associated token constraints.** Vault accounts are validated against their mint and authority on every instruction. An attacker cannot pass a different vault because Anchor derives the expected ATA address and checks it matches.

**Same-mint protection.** Initializing a pool where both tokens are the same mint is rejected at the constraint level before the instruction handler runs.

**Overflow protection.** All arithmetic including LP calculation, fee application, and output calculation uses checked operations and returns a clean error on overflow rather than panicking.

**Slippage protection is enforced on-chain.** Minimum output parameters are checked inside the program, not just on the client side. The transaction reverts if market conditions have moved past the user's tolerance.

**Integer square root is safe.** The geometric mean calculation for first deposits uses a bounded integer square root that checks the result fits in a `u64` before returning, preventing silent truncation on very large deposits.

**Transfer-checked CPIs.** All token transfers use `transfer_checked` rather than plain `transfer`, which validates the mint and decimal precision on every CPI. This is required for Token-2022 compatibility and adds an extra layer of correctness.
