import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { AutomatedMarketMaker } from "../target/types/automated_market_maker";
import { PublicKey } from "@solana/web3.js";
import {
  createMint,
  createAssociatedTokenAccount,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  getAccount,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { assert } from "chai";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

async function getTokenBalance(
  provider: anchor.AnchorProvider,
  ata: PublicKey
): Promise<bigint> {
  const account = await getAccount(provider.connection, ata);
  return account.amount;
}

function sqrt(n: bigint): bigint {
  if (n < 0n) throw new Error("negative sqrt");
  if (n === 0n) return 0n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + n / x) / 2n; }
  return x;
}

async function assertFails(promise: Promise<unknown>, substring: string): Promise<void> {
  try {
    await promise;
    assert.fail(`Expected failure with "${substring}" but succeeded`);
  } catch (err: any) {
    if (err?.message?.includes("assert.fail")) throw err;
    const msg = err?.message ?? err?.toString() ?? "";
    assert.include(msg, substring, `Expected "${substring}" in: ${msg}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Test suite
// ─────────────────────────────────────────────────────────────────────────────

describe("automated_market_maker", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.AutomatedMarketMaker as Program<AutomatedMarketMaker>;
  const wallet = provider.wallet as anchor.Wallet;

  let mintA: PublicKey;
  let mintB: PublicKey;
  let pool: PublicKey;
  let lpMint: PublicKey;
  let vaultA: PublicKey;
  let vaultB: PublicKey;
  let userAtaA: PublicKey;
  let userAtaB: PublicKey;
  let userAtaLp: PublicKey;

  const SEED = new BN(Math.floor(Math.random() * 1_000_000));
  const FEE_BPS = 30;

  before("create mints and fund user", async () => {
    mintA = await createMint(provider.connection, wallet.payer, wallet.publicKey, null, 6);
    mintB = await createMint(provider.connection, wallet.payer, wallet.publicKey, null, 6);

    [pool] = PublicKey.findProgramAddressSync(
      [Buffer.from("pool"), wallet.publicKey.toBuffer(), SEED.toArrayLike(Buffer, "le", 8)],
      program.programId
    );

    [lpMint] = PublicKey.findProgramAddressSync(
      [Buffer.from("lp"), pool.toBuffer()],
      program.programId
    );

    // Create vaults with allowOwnerOffCurve = true — pool is a PDA (off-curve)
    vaultA = (await getOrCreateAssociatedTokenAccount(
      provider.connection, wallet.payer, mintA, pool, true
    )).address;

    vaultB = (await getOrCreateAssociatedTokenAccount(
      provider.connection, wallet.payer, mintB, pool, true
    )).address;

    userAtaA = await createAssociatedTokenAccount(
      provider.connection, wallet.payer, mintA, wallet.publicKey
    );
    userAtaB = await createAssociatedTokenAccount(
      provider.connection, wallet.payer, mintB, wallet.publicKey
    );

    await mintTo(provider.connection, wallet.payer, mintA, userAtaA, wallet.payer, 10_000_000);
    await mintTo(provider.connection, wallet.payer, mintB, userAtaB, wallet.payer, 10_000_000);
  });

  async function ensureUserAtaLp() {
    const acc = await getOrCreateAssociatedTokenAccount(
      provider.connection, wallet.payer, lpMint, wallet.publicKey
    );
    userAtaLp = acc.address;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Initialize
  // ─────────────────────────────────────────────────────────────────────────
  describe("initialize", () => {
    it("creates pool with correct state", async () => {
      await program.methods
        .initialize(SEED, FEE_BPS)
        .accounts({
          owner: wallet.publicKey,
          mintA,
          mintB,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();

      const poolState = await program.account.pool.fetch(pool);
      assert.equal(poolState.seed.toString(), SEED.toString());
      assert.equal(poolState.owner.toBase58(), wallet.publicKey.toBase58());
      assert.equal(poolState.mintA.toBase58(), mintA.toBase58());
      assert.equal(poolState.mintB.toBase58(), mintB.toBase58());
      assert.equal(poolState.feeBps, FEE_BPS);
      assert.equal(poolState.lpMint.toBase58(), lpMint.toBase58());
      assert.equal(poolState.vaultA.toBase58(), vaultA.toBase58());
      assert.equal(poolState.vaultB.toBase58(), vaultB.toBase58());
    });

    it("rejects same mint for A and B", async () => {
      const badSeed = new BN(Math.floor(Math.random() * 1_000_000));
      const [badPool] = PublicKey.findProgramAddressSync(
        [Buffer.from("pool"), wallet.publicKey.toBuffer(), badSeed.toArrayLike(Buffer, "le", 8)],
        program.programId
      );
      // pre-create vaults for this pool — both use mintA since we're testing same mint
      await getOrCreateAssociatedTokenAccount(provider.connection, wallet.payer, mintA, badPool, true);
      await getOrCreateAssociatedTokenAccount(provider.connection, wallet.payer, mintA, badPool, true);

      await assertFails(
        program.methods
          .initialize(badSeed, FEE_BPS)
          .accounts({
            owner: wallet.publicKey,
            mintA,
            mintB: mintA,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .rpc(),
        "SameMint"
      );
    });


    it("rejects fee_bps >= 10000", async () => {
      const badSeed = new BN(Math.floor(Math.random() * 1_000_000));
      const [badPool] = PublicKey.findProgramAddressSync(
        [Buffer.from("pool"), wallet.publicKey.toBuffer(), badSeed.toArrayLike(Buffer, "le", 8)],
        program.programId
      );
      // pre-create vaults for this pool
      await getOrCreateAssociatedTokenAccount(provider.connection, wallet.payer, mintA, badPool, true);
      await getOrCreateAssociatedTokenAccount(provider.connection, wallet.payer, mintB, badPool, true);

      await assertFails(
        program.methods
          .initialize(badSeed, 10_000)
          .accounts({
            owner: wallet.publicKey,
            mintA,
            mintB,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .rpc(),
        "InvalidFee"
      );
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Add Liquidity
  // ─────────────────────────────────────────────────────────────────────────
  describe("add_liquidity", () => {
    before(ensureUserAtaLp);

    function addLiqAccounts() {
      return {
        user: wallet.publicKey,
        mintA,
        mintB,
        userAtaA,
        userAtaB,
        userAtaLp,
        tokenProgram: TOKEN_PROGRAM_ID,
      };
    }

    it("first deposit mints LP tokens equal to geometric mean", async () => {
      const amountA = new BN(1_000_000);
      const amountB = new BN(1_000_000);
      const expectedLp = sqrt(BigInt(amountA.toNumber()) * BigInt(amountB.toNumber()));

      await program.methods
        .addLiquidity(amountA, amountB, new BN(0))
        .accounts(addLiqAccounts())
        .rpc();

      const lpBalance = await getTokenBalance(provider, userAtaLp);
      assert.equal(lpBalance, expectedLp, "LP minted should equal geometric mean");
      assert.equal(await getTokenBalance(provider, vaultA), BigInt(amountA.toNumber()));
      assert.equal(await getTokenBalance(provider, vaultB), BigInt(amountB.toNumber()));
    });

    it("subsequent deposit mints proportional LP tokens", async () => {
      const vaultABal = await getTokenBalance(provider, vaultA);
      const vaultBBal = await getTokenBalance(provider, vaultB);
      const lpMintInfo = await provider.connection.getTokenSupply(lpMint);
      const supply = BigInt(lpMintInfo.value.amount);
      const amountA = new BN(500_000);
      const amountB = new BN(500_000);
      const lpFromA = BigInt(amountA.toNumber()) * supply / vaultABal;
      const lpFromB = BigInt(amountB.toNumber()) * supply / vaultBBal;
      const expectedLp = lpFromA < lpFromB ? lpFromA : lpFromB;
      const lpBefore = await getTokenBalance(provider, userAtaLp);

      await program.methods
        .addLiquidity(amountA, amountB, new BN(0))
        .accounts(addLiqAccounts())
        .rpc();

      const lpAfter = await getTokenBalance(provider, userAtaLp);
      assert.equal(lpAfter - lpBefore, expectedLp, "subsequent deposit LP should be proportional");
    });

    it("rejects zero amount_a", async () => {
      await assertFails(
        program.methods
          .addLiquidity(new BN(0), new BN(1_000_000), new BN(0))
          .accounts(addLiqAccounts())
          .rpc(),
        "InvalidAmount"
      );
    });

    it("rejects zero amount_b", async () => {
      await assertFails(
        program.methods
          .addLiquidity(new BN(1_000_000), new BN(0), new BN(0))
          .accounts(addLiqAccounts())
          .rpc(),
        "InvalidAmount"
      );
    });

    it("rejects when lp_amount is below min_lp (slippage)", async () => {
      await assertFails(
        program.methods
          .addLiquidity(new BN(100_000), new BN(100_000), new BN(999_999_999))
          .accounts(addLiqAccounts())
          .rpc(),
        "SlippageExceeded"
      );
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Swap
  // ─────────────────────────────────────────────────────────────────────────
  describe("swap", () => {
    function swapAccounts() {
      return {
        user: wallet.publicKey,
        mintA,
        mintB,
        userAtaA,
        userAtaB,
        tokenProgram: TOKEN_PROGRAM_ID,
      };
    }

    it("a_to_b swap returns correct amount with fee applied", async () => {
      const amountIn = new BN(100_000);
      const reserveA = await getTokenBalance(provider, vaultA);
      const reserveB = await getTokenBalance(provider, vaultB);
      const amountInWithFee = BigInt(amountIn.toNumber()) * BigInt(10_000 - FEE_BPS) / 10_000n;
      const expectedOut = reserveB * amountInWithFee / (reserveA + amountInWithFee);
      const userBBefore = await getTokenBalance(provider, userAtaB);

      await program.methods
        .swap(amountIn, new BN(0), true)
        .accounts(swapAccounts())
        .rpc();

      const userBAfter = await getTokenBalance(provider, userAtaB);
      assert.equal(userBAfter - userBBefore, expectedOut, "a_to_b output should match formula");
    });

    it("b_to_a swap returns correct amount with fee applied", async () => {
      const amountIn = new BN(100_000);
      const reserveA = await getTokenBalance(provider, vaultA);
      const reserveB = await getTokenBalance(provider, vaultB);
      const amountInWithFee = BigInt(amountIn.toNumber()) * BigInt(10_000 - FEE_BPS) / 10_000n;
      const expectedOut = reserveA * amountInWithFee / (reserveB + amountInWithFee);
      const userABefore = await getTokenBalance(provider, userAtaA);

      await program.methods
        .swap(amountIn, new BN(0), false)
        .accounts(swapAccounts())
        .rpc();

      const userAAfter = await getTokenBalance(provider, userAtaA);
      assert.equal(userAAfter - userABefore, expectedOut, "b_to_a output should match formula");
    });

    it("k grows after every swap — fee accrues to LPs", async () => {
      const reserveABefore = await getTokenBalance(provider, vaultA);
      const reserveBBefore = await getTokenBalance(provider, vaultB);
      const kBefore = reserveABefore * reserveBBefore;

      await program.methods
        .swap(new BN(100_000), new BN(0), true)
        .accounts(swapAccounts())
        .rpc();

      const reserveAAfter = await getTokenBalance(provider, vaultA);
      const reserveBAfter = await getTokenBalance(provider, vaultB);
      const kAfter = reserveAAfter * reserveBAfter;

      assert.isTrue(kAfter > kBefore, "k must grow after swap — fee stays in pool");
    });

    it("rejects zero amount_in", async () => {
      await assertFails(
        program.methods
          .swap(new BN(0), new BN(0), true)
          .accounts(swapAccounts())
          .rpc(),
        "InvalidAmount"
      );
    });

    it("rejects when output is below min_amount_out (slippage)", async () => {
      await assertFails(
        program.methods
          .swap(new BN(100_000), new BN(999_999_999), true)
          .accounts(swapAccounts())
          .rpc(),
        "SlippageExceeded"
      );
    });

    it("rejects swap when amount_in is too small to produce output", async () => {
      await assertFails(
        program.methods
          .swap(new BN(1), new BN(1), true)
          .accounts(swapAccounts())
          .rpc(),
        "InsufficientOutputAmount"
      );
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Remove Liquidity
  // ─────────────────────────────────────────────────────────────────────────
  describe("remove_liquidity", () => {
    function removeLiqAccounts() {
      return {
        user: wallet.publicKey,
        mintA,
        mintB,
        userAtaA,
        userAtaB,
        userAtaLp,
        tokenProgram: TOKEN_PROGRAM_ID,
      };
    }

    it("burns LP and returns correct proportional token amounts", async () => {
      const lpSupplyInfo = await provider.connection.getTokenSupply(lpMint);
      const lpSupply = BigInt(lpSupplyInfo.value.amount);
      const lpBalance = await getTokenBalance(provider, userAtaLp);
      const lpToBurn = lpBalance / 2n;
      const reserveA = await getTokenBalance(provider, vaultA);
      const reserveB = await getTokenBalance(provider, vaultB);
      const expectedA = lpToBurn * reserveA / lpSupply;
      const expectedB = lpToBurn * reserveB / lpSupply;
      const userABefore = await getTokenBalance(provider, userAtaA);
      const userBBefore = await getTokenBalance(provider, userAtaB);

      await program.methods
        .removeLiquidity(new BN(lpToBurn.toString()), new BN(0), new BN(0))
        .accounts(removeLiqAccounts())
        .rpc();

      assert.equal((await getTokenBalance(provider, userAtaA)) - userABefore, expectedA);
      assert.equal((await getTokenBalance(provider, userAtaB)) - userBBefore, expectedB);
    });

    it("LP balance decreases by burned amount", async () => {
      const lpBefore = await getTokenBalance(provider, userAtaLp);
      const lpToBurn = new BN(1_000);

      await program.methods
        .removeLiquidity(lpToBurn, new BN(0), new BN(0))
        .accounts(removeLiqAccounts())
        .rpc();

      const lpAfter = await getTokenBalance(provider, userAtaLp);
      assert.equal(lpBefore - lpAfter, BigInt(lpToBurn.toNumber()));
    });

    it("rejects burning more LP than owned", async () => {
      const lpBalance = await getTokenBalance(provider, userAtaLp);
      await assertFails(
        program.methods
          .removeLiquidity(new BN((lpBalance + 1n).toString()), new BN(0), new BN(0))
          .accounts(removeLiqAccounts())
          .rpc(),
        "InsufficientLpTokens"
      );
    });

    it("rejects zero lp_amount", async () => {
      await assertFails(
        program.methods
          .removeLiquidity(new BN(0), new BN(0), new BN(0))
          .accounts(removeLiqAccounts())
          .rpc(),
        "InvalidAmount"
      );
    });

    it("rejects when token A returned is below min_a (slippage)", async () => {
      const lpBalance = await getTokenBalance(provider, userAtaLp);
      await assertFails(
        program.methods
          .removeLiquidity(new BN(lpBalance.toString()), new BN(999_999_999), new BN(0))
          .accounts(removeLiqAccounts())
          .rpc(),
        "SlippageExceeded"
      );
    });

    it("rejects when token B returned is below min_b (slippage)", async () => {
      const lpBalance = await getTokenBalance(provider, userAtaLp);
      await assertFails(
        program.methods
          .removeLiquidity(new BN(lpBalance.toString()), new BN(0), new BN(999_999_999))
          .accounts(removeLiqAccounts())
          .rpc(),
        "SlippageExceeded"
      );
    });
  });
});