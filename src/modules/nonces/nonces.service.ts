import { randomUUID } from "node:crypto";
import { and, eq, gte, isNull } from "drizzle-orm";
import type { Address } from "viem";
import { NONCE_MAX_AGE_MS } from "../../constants.js";
import { db } from "../../db/client.js";
import { nonces } from "../../db/schema.js";

export async function issueNonce(userAddress: Address): Promise<string> {
  const nonce = randomUUID();
  await db.insert(nonces).values({ nonce, userAddress });
  return nonce;
}

/**
 * Atomically burns a nonce. A single conditional UPDATE guarantees that two
 * racing requests can't both succeed with the same nonce.
 */
export async function consumeNonce(
  userAddress: Address,
  nonce: string,
): Promise<boolean> {
  const cutoff = new Date(Date.now() - NONCE_MAX_AGE_MS);
  const burned = await db
    .update(nonces)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(nonces.nonce, nonce),
        eq(nonces.userAddress, userAddress),
        isNull(nonces.usedAt),
        gte(nonces.issuedAt, cutoff),
      ),
    )
    .returning({ nonce: nonces.nonce });
  return burned.length === 1;
}
