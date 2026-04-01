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

function randomSeed(): BN {
  return new BN(Math.floor(Math.random() * 1_000_000_000));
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

  const FEE_BPS = 30;

  let mintA: PublicKey;
  let mintB: PublicKey;
  let userAtaA: PublicKey;
  let userAtaB: PublicKey;

  before("create mints and fund user", async () => {
    mintA = await createMint(provider.connection, wallet.payer, wallet.publicKey, null, 6);
    mintB = await createMint(provider.connection, wallet.payer, wallet.publicKey, null, 6);

    userAtaA = await createAssociatedTokenAccount(
      provider.connection, wallet.payer, mintA, wallet.publicKey
    );
    userAtaB = await createAssociatedTokenAccount(
      provider.connection, wallet.payer, mintB, wallet.publicKey
    );

    await mintTo(provider.connection, wallet.payer, mintA, userAtaA, wallet.payer, 100_000_000);
    await mintTo(provider.connection, wallet.payer, mintB, userAtaB, wallet.payer, 100_000_000);
  });

  // ── Shared helpers ────────────────────────────────────────────────────────

  async function setupPool(seed: BN) {
    const [pool] = PublicKey.findProgramAddressSync(
      [Buffer.from("pool"), wallet.publicKey.toBuffer(), seed.toArrayLike(Buffer, "le", 8)],
      program.programId
    );
    const [lpMint] = PublicKey.findProgramAddressSync(
      [Buffer.from("lp"), pool.toBuffer()],
      program.programId
    );
    const vaultA = (await getOrCreateAssociatedTokenAccount(
      provider.connection, wallet.payer, mintA, pool, true
    )).address;
    const vaultB = (await getOrCreateAssociatedTokenAccount(
      provider.connection, wallet.payer, mintB, pool, true
    )).address;

    await program.methods
      .initialize(seed, FEE_BPS)
      .accountsPartial({
        owner: wallet.publicKey,
        mintA,
        mintB,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();

    return { pool, lpMint, vaultA, vaultB };
  }

  async function setupUserAtaLp(lpMint: PublicKey): Promise<PublicKey> {
    return (await getOrCreateAssociatedTokenAccount(
      provider.connection, wallet.payer, lpMint, wallet.publicKey
    )).address;
  }

  async function addLiquidity(
    amountA: BN,
    amountB: BN,
    pool: PublicKey,
    lpMint: PublicKey,
    vaultA: PublicKey,
    vaultB: PublicKey,
    userAtaLp: PublicKey
  ) {
    await program.methods
      .addLiquidity(amountA, amountB, new BN(0))
      .accountsPartial({
        user: wallet.publicKey,
        pool,
        lpMint,
        mintA,
        mintB,
        vaultA,
        vaultB,
        userAtaA,
        userAtaB,
        userAtaLp,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Initialize
  // ─────────────────────────────────────────────────────────────────────────
  describe("initialize", () => {
    let pool: PublicKey;
    let lpMint: PublicKey;
    let vaultA: PublicKey;
    let vaultB: PublicKey;
    const seed = randomSeed();

    before(async () => {
      const result = await setupPool(seed);
      pool = result.pool;
      lpMint = result.lpMint;
      vaultA = result.vaultA;
      vaultB = result.vaultB;
    });

    it("creates pool with correct state", async () => {
      const poolState = await program.account.pool.fetch(pool);
      assert.equal(poolState.seed.toString(), seed.toString());
      assert.equal(poolState.owner.toBase58(), wallet.publicKey.toBase58());
      assert.equal(poolState.mintA.toBase58(), mintA.toBase58());
      assert.equal(poolState.mintB.toBase58(), mintB.toBase58());
      assert.equal(poolState.feeBps, FEE_BPS);
      assert.equal(poolState.lpMint.toBase58(), lpMint.toBase58());
      assert.equal(poolState.vaultA.toBase58(), vaultA.toBase58());
      assert.equal(poolState.vaultB.toBase58(), vaultB.toBase58());
    });

    it("rejects same mint for A and B", async () => {
      const badSeed = randomSeed();
      const [badPool] = PublicKey.findProgramAddressSync(
        [Buffer.from("pool"), wallet.publicKey.toBuffer(), badSeed.toArrayLike(Buffer, "le", 8)],
        program.programId
      );
      await getOrCreateAssociatedTokenAccount(
        provider.connection, wallet.payer, mintA, badPool, true
      );

      await assertFails(
        program.methods
          .initialize(badSeed, FEE_BPS)
          .accountsPartial({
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
      const badSeed = randomSeed();
      const [badPool] = PublicKey.findProgramAddressSync(
        [Buffer.from("pool"), wallet.publicKey.toBuffer(), badSeed.toArrayLike(Buffer, "le", 8)],
        program.programId
      );
      await getOrCreateAssociatedTokenAccount(
        provider.connection, wallet.payer, mintA, badPool, true
      );
      await getOrCreateAssociatedTokenAccount(
        provider.connection, wallet.payer, mintB, badPool, true
      );

      await assertFails(
        program.methods
          .initialize(badSeed, 10_000)
          .accountsPartial({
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
    let pool: PublicKey;
    let lpMint: PublicKey;
    let vaultA: PublicKey;
    let vaultB: PublicKey;
    let userAtaLp: PublicKey;
    const seed = randomSeed();

    before(async () => {
      const result = await setupPool(seed);
      pool = result.pool;
      lpMint = result.lpMint;
      vaultA = result.vaultA;
      vaultB = result.vaultB;
      userAtaLp = await setupUserAtaLp(lpMint);
    });

    function addLiqAccounts() {
      return {
        user: wallet.publicKey,
        pool,
        lpMint,
        mintA,
        mintB,
        vaultA,
        vaultB,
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
        .accountsPartial(addLiqAccounts())
        .rpc();

      assert.equal(await getTokenBalance(provider, userAtaLp), expectedLp);
      assert.equal(await getTokenBalance(provider, vaultA), BigInt(amountA.toNumber()));
      assert.equal(await getTokenBalance(provider, vaultB), BigInt(amountB.toNumber()));
    });

    it("subsequent deposit mints proportional LP tokens", async () => {
      const vaultABal = await getTokenBalance(provider, vaultA);
      const vaultBBal = await getTokenBalance(provider, vaultB);
      const supply = BigInt((await provider.connection.getTokenSupply(lpMint)).value.amount);
      const amountA = new BN(500_000);
      const amountB = new BN(500_000);
      const lpFromA = BigInt(amountA.toNumber()) * supply / vaultABal;
      const lpFromB = BigInt(amountB.toNumber()) * supply / vaultBBal;
      const expectedLp = lpFromA < lpFromB ? lpFromA : lpFromB;
      const lpBefore = await getTokenBalance(provider, userAtaLp);

      await program.methods
        .addLiquidity(amountA, amountB, new BN(0))
        .accountsPartial(addLiqAccounts())
        .rpc();

      assert.equal((await getTokenBalance(provider, userAtaLp)) - lpBefore, expectedLp);
    });

    it("rejects zero amount_a", async () => {
      await assertFails(
        program.methods
          .addLiquidity(new BN(0), new BN(1_000_000), new BN(0))
          .accountsPartial(addLiqAccounts())
          .rpc(),
        "InvalidAmount"
      );
    });

    it("rejects zero amount_b", async () => {
      await assertFails(
        program.methods
          .addLiquidity(new BN(1_000_000), new BN(0), new BN(0))
          .accountsPartial(addLiqAccounts())
          .rpc(),
        "InvalidAmount"
      );
    });

    it("rejects when lp_amount is below min_lp (slippage)", async () => {
      await assertFails(
        program.methods
          .addLiquidity(new BN(100_000), new BN(100_000), new BN(999_999_999))
          .accountsPartial(addLiqAccounts())
          .rpc(),
        "SlippageExceeded"
      );
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Swap
  // ─────────────────────────────────────────────────────────────────────────
  describe("swap", () => {
    let pool: PublicKey;
    let lpMint: PublicKey;
    let vaultA: PublicKey;
    let vaultB: PublicKey;
    let userAtaLp: PublicKey;
    const seed = randomSeed();

    before(async () => {
      const result = await setupPool(seed);
      pool = result.pool;
      lpMint = result.lpMint;
      vaultA = result.vaultA;
      vaultB = result.vaultB;
      userAtaLp = await setupUserAtaLp(lpMint);

      await addLiquidity(
        new BN(1_000_000), new BN(1_000_000),
        pool, lpMint, vaultA, vaultB, userAtaLp
      );
    });

    function swapAccounts() {
      return {
        user: wallet.publicKey,
        pool,
        mintA,
        mintB,
        vaultA,
        vaultB,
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
        .accountsPartial(swapAccounts())
        .rpc();

      assert.equal((await getTokenBalance(provider, userAtaB)) - userBBefore, expectedOut);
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
        .accountsPartial(swapAccounts())
        .rpc();

      assert.equal((await getTokenBalance(provider, userAtaA)) - userABefore, expectedOut);
    });

    it("k grows after every swap — fee accrues to LPs", async () => {
      const reserveABefore = await getTokenBalance(provider, vaultA);
      const reserveBBefore = await getTokenBalance(provider, vaultB);
      const kBefore = reserveABefore * reserveBBefore;

      await program.methods
        .swap(new BN(100_000), new BN(0), true)
        .accountsPartial(swapAccounts())
        .rpc();

      const kAfter = (await getTokenBalance(provider, vaultA)) * (await getTokenBalance(provider, vaultB));
      assert.isTrue(kAfter > kBefore, "k must grow after swap");
    });

    it("rejects zero amount_in", async () => {
      await assertFails(
        program.methods
          .swap(new BN(0), new BN(0), true)
          .accountsPartial(swapAccounts())
          .rpc(),
        "InvalidAmount"
      );
    });

    it("rejects when output is below min_amount_out (slippage)", async () => {
      await assertFails(
        program.methods
          .swap(new BN(100_000), new BN(999_999_999), true)
          .accountsPartial(swapAccounts())
          .rpc(),
        "SlippageExceeded"
      );
    });

    it("rejects swap when amount_in is too small to produce output", async () => {
      await assertFails(
        program.methods
          .swap(new BN(1), new BN(1), true)
          .accountsPartial(swapAccounts())
          .rpc(),
        "InsufficientOutputAmount"
      );
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Remove Liquidity
  // ─────────────────────────────────────────────────────────────────────────
  describe("remove_liquidity", () => {
    let pool: PublicKey;
    let lpMint: PublicKey;
    let vaultA: PublicKey;
    let vaultB: PublicKey;
    let userAtaLp: PublicKey;
    const seed = randomSeed();

    before(async () => {
      const result = await setupPool(seed);
      pool = result.pool;
      lpMint = result.lpMint;
      vaultA = result.vaultA;
      vaultB = result.vaultB;
      userAtaLp = await setupUserAtaLp(lpMint);

      await addLiquidity(
        new BN(1_000_000), new BN(1_000_000),
        pool, lpMint, vaultA, vaultB, userAtaLp
      );
    });

    function removeLiqAccounts() {
      return {
        user: wallet.publicKey,
        pool,
        lpMint,
        mintA,
        mintB,
        vaultA,
        vaultB,
        userAtaA,
        userAtaB,
        userAtaLp,
        tokenProgram: TOKEN_PROGRAM_ID,
      };
    }

    it("burns LP and returns correct proportional token amounts", async () => {
      const lpSupply = BigInt((await provider.connection.getTokenSupply(lpMint)).value.amount);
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
        .accountsPartial(removeLiqAccounts())
        .rpc();

      assert.equal((await getTokenBalance(provider, userAtaA)) - userABefore, expectedA);
      assert.equal((await getTokenBalance(provider, userAtaB)) - userBBefore, expectedB);
    });

    it("LP balance decreases by burned amount", async () => {
      const lpBefore = await getTokenBalance(provider, userAtaLp);
      const lpToBurn = new BN(1_000);

      await program.methods
        .removeLiquidity(lpToBurn, new BN(0), new BN(0))
        .accountsPartial(removeLiqAccounts())
        .rpc();

      assert.equal(lpBefore - (await getTokenBalance(provider, userAtaLp)), BigInt(lpToBurn.toNumber()));
    });

    it("rejects burning more LP than owned", async () => {
      const lpBalance = await getTokenBalance(provider, userAtaLp);
      await assertFails(
        program.methods
          .removeLiquidity(new BN((lpBalance + 1n).toString()), new BN(0), new BN(0))
          .accountsPartial(removeLiqAccounts())
          .rpc(),
        "InsufficientLpTokens"
      );
    });

    it("rejects zero lp_amount", async () => {
      await assertFails(
        program.methods
          .removeLiquidity(new BN(0), new BN(0), new BN(0))
          .accountsPartial(removeLiqAccounts())
          .rpc(),
        "InvalidAmount"
      );
    });

    it("rejects when token A returned is below min_a (slippage)", async () => {
      const lpBalance = await getTokenBalance(provider, userAtaLp);
      await assertFails(
        program.methods
          .removeLiquidity(new BN(lpBalance.toString()), new BN(999_999_999), new BN(0))
          .accountsPartial(removeLiqAccounts())
          .rpc(),
        "SlippageExceeded"
      );
    });

    it("rejects when token B returned is below min_b (slippage)", async () => {
      const lpBalance = await getTokenBalance(provider, userAtaLp);
      await assertFails(
        program.methods
          .removeLiquidity(new BN(lpBalance.toString()), new BN(0), new BN(999_999_999))
          .accountsPartial(removeLiqAccounts())
          .rpc(),
        "SlippageExceeded"
      );
    });
  });
});