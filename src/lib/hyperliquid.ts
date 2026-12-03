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

/** Current mid price of a perp, from Hyperliquid's `allMids`. Indicative: the backend triggers on its own feed. */
export async function getMidPrice(asset: string): Promise<number> {
  const mids = await info<Record<string, string>>({ type: "allMids" });
  const price = Number(mids[asset]);
  if (!Number.isFinite(price) || price <= 0) {
    throw AppError.upstream(`Hyperliquid has no current price for ${asset}`);
  }
  return price;
}

/** Open perp positions (coin names) and resting orders (incl. TP/SL trigger orders) of Hyperliquid account `user`. */
export async function getOpenExposure(
  user: Address,
): Promise<{ positions: string[]; openOrders: number }> {
  const [state, orders] = await Promise.all([
    info<{ assetPositions: { position: { coin: string; szi: string } }[] }>({
      type: "clearinghouseState",
      user,
    }),
    info<unknown[]>({ type: "frontendOpenOrders", user }),
  ]);
  return {
    positions: state.assetPositions
      .filter((p) => Number(p.position.szi) !== 0)
      .map((p) => p.position.coin),
    openOrders: orders.length,
  };
}

/** Whether `agentAddress` is currently an approved, unexpired agent of Hyperliquid account `user` (the protocol Account). */
export async function isAgentApproved(
  user: Address,
  agentAddress: Address,
): Promise<boolean> {
  const agents = await info<{ address: string; validUntil: number | null }[]>({
    type: "extraAgents",
    user,
  });
  return agents.some(
    (a) =>
      a.address.toLowerCase() === agentAddress.toLowerCase() &&
      (a.validUntil == null || a.validUntil > Date.now()),
  );
}

/** What an Account currently has open: perp positions (signed size) and resting orders (incl. TP/SL), by coin. */
export async function getExposureDetail(
  user: Address,
): Promise<{ positions: { coin: string; szi: number }[]; orderCoins: string[] }> {
  const [state, orders] = await Promise.all([
    info<{ assetPositions: { position: { coin: string; szi: string } }[] }>({
      type: "clearinghouseState",
      user,
    }),
    info<{ coin: string }[]>({ type: "frontendOpenOrders", user }),
  ]);
  return {
    positions: state.assetPositions
      .map((p) => ({ coin: p.position.coin, szi: Number(p.position.szi) }))
      .filter((p) => p.szi !== 0),
    orderCoins: orders.map((o) => o.coin),
  };
}
