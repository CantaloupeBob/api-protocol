import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getAddress, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { AGENT_NAME_ID_CHARS, AGENT_NAME_PREFIX } from "../../constants.js";
import { db } from "../../db/client.js";
import { agents, triggers, type Agent } from "../../db/schema.js";
import { encryptSecret } from "../../lib/crypto.js";
import { AppError } from "../../lib/errors.js";
import { isAgentApproved } from "../../lib/hyperliquid.js";

/** Public view — never includes key material. */
export function toAgentDto(a: Agent) {
  return {
    id: a.id,
    userAddress: a.userAddress,
    agentAddress: a.agentAddress,
    name: a.name,
    status: a.status,
    createdAt: a.createdAt,
    revokedAt: a.revokedAt,
  };
}

/** The user's live agent, or undefined. */
async function findActiveAgent(userAddress: Address) {
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.userAddress, userAddress), eq(agents.status, "active")));
  return agent;
}

/** The user's live agent plus whether Hyperliquid currently has it approved. */
export async function getActiveAgent(userAddress: Address) {
  const agent = await findActiveAgent(userAddress);
  if (!agent) throw AppError.notFound("User has no active agent");
  const approved = await isAgentApproved(userAddress, agent.agentAddress as Address);
  return { ...toAgentDto(agent), approved };
}

/** For operations that need to trade: the user's agent must exist and be approved on Hyperliquid. */
export async function requireApprovedAgent(userAddress: Address) {
  const agent = await findActiveAgent(userAddress);
  if (!agent) throw AppError.conflict("User has no active agent; create one first");
  if (!(await isAgentApproved(userAddress, agent.agentAddress as Address))) {
    throw AppError.conflict(
      `Agent ${agent.agentAddress} is not approved on Hyperliquid (never approved, revoked or expired)`,
    );
  }
  return agent;
}

/**
 * Generates a keypair and stores it envelope-encrypted. Returns only the
 * agent's address and name; the client registers them with Hyperliquid
 * (approveAgent) itself. The private key is readable only by the execution
 * backend, which holds MASTER_KEY.
 */
export async function createAgent(userAddress: Address) {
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
      throw AppError.conflict("User already has an active agent; delete it first");
    }
    throw e;
  }
}

/**
 * Revokes an agent: destroys the stored key and cancels the user's active
 * triggers bound to it. Removing the agent on Hyperliquid itself is the
 * client's responsibility (it requires the user's own wallet signature).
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
