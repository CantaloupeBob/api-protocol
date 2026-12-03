import { desc, eq, sql } from "drizzle-orm";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  parseAbi,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { config } from "../../config.js";
import { HYPERLIQUID_REQUEST_TIMEOUT_MS } from "../../constants.js";
import { db } from "../../db/client.js";
import { faucetDrips } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";

const tokenAbi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function decimals() view returns (uint8)",
]);

const chain = defineChain({
  id: config.hyperevm.chainId,
  name: "HyperEVM",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: [config.hyperevm.rpcUrl] } },
});

function clients() {
  const f = config.faucet;
  if (!f) throw AppError.unavailable("The faucet isn't configured on this API");
  const transport = http(config.hyperevm.rpcUrl, { timeout: HYPERLIQUID_REQUEST_TIMEOUT_MS });
  return {
    f,
    wallet: createWalletClient({ account: privateKeyToAccount(f.privateKey), chain, transport }),
    pub: createPublicClient({ chain, transport }),
  };
}

// One faucet key means one nonce sequence: drips are sent one at a time.
let sending: Promise<unknown> = Promise.resolve();
const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = sending.then(fn, fn);
  sending = run.catch(() => undefined);
  return run;
};

let decimalsCache: number | undefined;

export interface DripResult {
  txHash: Hex;
  /** Whole tokens. */
  amount: string;
  nextEligibleAt: string;
}

/**
 * Mints the configured amount of the test collateral token to `userAddress`, at most once per cooldown per address.
 *
 * The cooldown check, the mint submission and the ledger row are one transaction under a per-address advisory lock, so
 * two concurrent requests can't both pass the check, and a failed submission leaves no row (the user may retry).
 * Returns once the transaction is submitted; the client waits for the receipt.
 */
export function drip(userAddress: Address): Promise<DripResult> {
  const { f, wallet, pub } = clients();

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`faucet:${userAddress}`}))`);

    const [last] = await tx
      .select({ createdAt: faucetDrips.createdAt })
      .from(faucetDrips)
      .where(eq(faucetDrips.userAddress, userAddress))
      .orderBy(desc(faucetDrips.createdAt))
      .limit(1);
    if (last) {
      const next = new Date(last.createdAt.getTime() + f.cooldownMs);
      if (next.getTime() > Date.now()) {
        throw AppError.tooManyRequests(
          `This address already requested ${f.amount} mBTC. Try again after ${next.toISOString()}.`,
          { nextEligibleAt: next.toISOString() },
        );
      }
    }

    decimalsCache ??= await pub
      .readContract({ address: f.tokenAddress, abi: tokenAbi, functionName: "decimals" })
      .catch(() => {
        throw AppError.upstream("HyperEVM is unreachable");
      });

    let txHash: Hex;
    try {
      txHash = await exclusive(() =>
        wallet.writeContract({
          address: f.tokenAddress,
          abi: tokenAbi,
          functionName: "mint",
          args: [userAddress, parseUnits(f.amount, decimalsCache!)],
        }),
      );
    } catch (e) {
      console.error("faucet mint failed", e);
      throw AppError.upstream("The faucet could not send the transaction");
    }

    await tx.insert(faucetDrips).values({ userAddress, amount: f.amount, txHash });
    return {
      txHash,
      amount: f.amount,
      nextEligibleAt: new Date(Date.now() + f.cooldownMs).toISOString(),
    };
  });
}
