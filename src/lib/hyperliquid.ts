import type { Address } from "viem";
import { config } from "../config.js";
import {
  HYPERLIQUID_META_TTL_MS,
  HYPERLIQUID_REQUEST_TIMEOUT_MS,
} from "../constants.js";
import { AppError } from "./errors.js";

async function info<T>(body: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${config.hyperliquid.apiUrl}/info`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HYPERLIQUID_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw AppError.upstream("Hyperliquid is unreachable");
  }
  if (!res.ok) throw AppError.upstream("Hyperliquid info request failed");
  return (await res.json()) as T;
}

let metaCache: { at: number; maxLeverage: Map<string, number> } | null = null;

async function loadMaxLeverage() {
  if (metaCache && Date.now() - metaCache.at < HYPERLIQUID_META_TTL_MS) {
    return metaCache.maxLeverage;
  }
  const { universe } = await info<{
    universe: { name: string; maxLeverage: number; isDelisted?: boolean }[];
  }>({ type: "meta" });
  const maxLeverage = new Map(
    universe.filter((a) => !a.isDelisted).map((a) => [a.name, a.maxLeverage]),
  );
  metaCache = { at: Date.now(), maxLeverage };
  return maxLeverage;
}

/** Throws a 400 unless `asset` is a tradable perp and `leverage` is within its cap. */
export async function assertTradable(asset: string, leverage: number) {
  const max = (await loadMaxLeverage()).get(asset);
  if (max === undefined) {
    throw AppError.validation(`Unknown or delisted asset: ${asset}`);
  }
  if (leverage > max) {
    throw AppError.validation(`Leverage ${leverage}x exceeds ${asset} max of ${max}x`);
  }
}

/** Whether `agentAddress` is currently an approved, unexpired agent of `user` on Hyperliquid. */
export async function isAgentApproved(
  user: Address,
  agentAddress: Address,
): Promise<boolean> {
  const agents = await info<{ address: string; validUntil: number }[]>({
    type: "extraAgents",
    user,
  });
  return agents.some(
    (a) =>
      a.address.toLowerCase() === agentAddress.toLowerCase() &&
      a.validUntil > Date.now(),
  );
}
