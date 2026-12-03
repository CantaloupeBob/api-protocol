import { randomUUID } from "node:crypto";
import { and, count, eq } from "drizzle-orm";
import { getAddress, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { AGENT_NAME_ID_CHARS, AGENT_NAME_PREFIX } from "../../constants.js";
import { db } from "../../db/client.js";
import { agents, triggers, type Agent } from "../../db/schema.js";
import { assertAccountOwnedBy } from "../../lib/chain.js";
import { encryptSecret } from "../../lib/crypto.js";
import { AppError } from "../../lib/errors.js";
import { getOpenExposure, isAgentApproved } from "../../lib/hyperliquid.js";

/** Public view — never includes key material. */
export function toAgentDto(a: Agent) {
  return {
    id: a.id,
    userAddress: a.userAddress,
    accountAddress: a.hlAccountAddress,
    agentAddress: a.agentAddress,
    name: a.name,
    status: a.status,
    createdAt: a.createdAt,
    revokedAt: a.revokedAt,
  };
}

/** The Account's live agent, or undefined. */
async function findActiveAgent(accountAddress: Address) {
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.hlAccountAddress, accountAddress), eq(agents.status, "active")));
  return agent;
}

/** The Account's live agent plus whether Hyperliquid currently has it approved for the Account. */
export async function getActiveAgent(accountAddress: Address) {
  const agent = await findActiveAgent(accountAddress);
  if (!agent) throw AppError.notFound("Account has no active agent");
  const approved = await isAgentApproved(accountAddress, agent.agentAddress as Address);
  return { ...toAgentDto(agent), approved };
}

/**
 * For operations that need to trade: `userAddress` must own the Account, and
 * the Account must have an agent that is approved on Hyperliquid.
 */
export async function requireApprovedAgent(userAddress: Address, accountAddress: Address) {
  await assertAccountOwnedBy(accountAddress, userAddress);
  const agent = await findActiveAgent(accountAddress);
  if (!agent || agent.userAddress !== userAddress) {
    throw AppError.conflict("Account has no active agent of yours; create one first");
  }
  if (!(await isAgentApproved(accountAddress, agent.agentAddress as Address))) {
    throw AppError.conflict(
      `Agent ${agent.agentAddress} is not approved on Hyperliquid for Account ${accountAddress} ` +
        `(never approved, revoked or expired). Approve it with Account.enableTradingOnHlCore("${agent.agentAddress}", "${agent.name}").`,
    );
  }
  return agent;
}

/**
 * Generates a keypair for an Account the user owns and stores it
 * envelope-encrypted. Returns only the agent's address and name; the user then
 * approves them for the Account on Hyperliquid via
 * `Account.enableTradingOnHlCore`. The private key is readable only by the
 * execution backend, which holds MASTER_KEY.
 */
export async function createAgent(userAddress: Address, accountAddress: Address) {
  await assertAccountOwnedBy(accountAddress, userAddress);

  const id = randomUUID();
  const privateKey = generatePrivateKey();
  const agentAddress = getAddress(privateKeyToAccount(privateKey).address);
  const name = `${AGENT_NAME_PREFIX}${id.slice(0, AGENT_NAME_ID_CHARS)}`;
  const envelope = encryptSecret(privateKey);

  try {
    const [agent] = await db
      .insert(agents)
      .values({
        id,
        userAddress,
        hlAccountAddress: accountAddress,
        agentAddress,
        name,
        encryptedPrivateKey: envelope.encryptedValue,
        privateKeyNonce: envelope.valueNonce,
        encryptedDek: envelope.encryptedDek,
        dekNonce: envelope.dekNonce,
      })
      .returning();
    return toAgentDto(agent as Agent);
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw AppError.conflict("Account already has an active agent; delete it first");
    }
    throw e;
  }
}

/**
 * Revokes an agent: destroys the stored key and cancels the user's active
 * triggers bound to it. Removing the agent on Hyperliquid itself is the
 * client's responsibility (it requires the Account owner's own transaction).
 *
 * Refused while the account still has open positions or resting orders (the
 * agent is what lets the backend manage them), or while one of the agent's
 * triggers is mid-execution. Fails closed if Hyperliquid can't be queried.
 */
export async function deleteAgent(id: string, userAddress: Address) {
  const [agent] = await db.select().from(agents).where(eq(agents.id, id));
  if (!agent) throw AppError.notFound("Agent not found");
  if (agent.userAddress !== userAddress) {
    throw AppError.forbidden("Agent belongs to another user");
  }
  if (agent.status === "revoked") {
    throw AppError.conflict("Agent already revoked");
  }

  const { positions, openOrders } = await getOpenExposure(agent.hlAccountAddress as Address);
  if (positions.length > 0 || openOrders > 0) {
    const open = [
      positions.length > 0 ? `open positions (${positions.join(", ")})` : null,
      openOrders > 0 ? `${openOrders} open order${openOrders === 1 ? "" : "s"}` : null,
    ]
      .filter(Boolean)
      .join(" and ");
    throw AppError.conflict(
      `Cannot delete the agent while Account ${agent.hlAccountAddress} has ${open}. Close the positions and cancel the orders first.`,
    );
  }

  const [{ executing } = { executing: 0 }] = await db
    .select({ executing: count() })
    .from(triggers)
    .where(and(eq(triggers.agentId, id), eq(triggers.status, "executing")));
  if (executing > 0) {
    throw AppError.conflict(
      "Cannot delete the agent while one of its triggers is being executed; try again in a moment.",
    );
  }

  const now = new Date();
  return db.transaction(async (tx) => {
    const [revoked] = await tx
      .update(agents)
      .set({
        status: "revoked",
        revokedAt: now,
        encryptedPrivateKey: null,
        privateKeyNonce: null,
        encryptedDek: null,
        dekNonce: null,
      })
      .where(eq(agents.id, id))
      .returning();
    await tx
      .update(triggers)
      .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
      .where(and(eq(triggers.agentId, id), eq(triggers.status, "active")));
    return toAgentDto(revoked as Agent);
  });
}

function isUniqueViolation(e: unknown): boolean {
  // drizzle wraps driver errors; the Postgres error is on `cause`.
  const err = e as { code?: string; cause?: { code?: string } } | null;
  return err?.code === "23505" || err?.cause?.code === "23505";
}
