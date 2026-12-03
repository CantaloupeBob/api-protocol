import { and, count, desc, eq } from "drizzle-orm";
import type { Address } from "viem";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import { triggers, type NewTrigger, type Trigger } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { assertTradable } from "../../lib/hyperliquid.js";
import { requireApprovedAgent } from "../agents/agents.service.js";
import type {
  Condition,
  CreateTriggerBody,
  UpdateTriggerBody,
} from "./triggers.schemas.js";

/** Maps the API condition onto flat columns, nulling the other type's fields. */
function toConditionColumns(
  c: Condition,
): Pick<
  NewTrigger,
  "conditionType" | "triggerPrice" | "priceDirection" | "moveBps" | "moveWindowMs" | "moveDirection"
> {
  return c.type === "price"
    ? {
        conditionType: "price",
        triggerPrice: c.triggerPrice,
        priceDirection: c.direction,
        moveBps: null,
        moveWindowMs: null,
        moveDirection: null,
      }
    : {
        conditionType: "price_move",
        triggerPrice: null,
        priceDirection: null,
        moveBps: c.moveBps,
        moveWindowMs: c.windowMs,
        moveDirection: c.direction,
      };
}

export function toTriggerDto(t: Trigger) {
  const { conditionType, triggerPrice, priceDirection, moveBps, moveWindowMs, moveDirection, ...rest } = t;
  const condition =
    conditionType === "price"
      ? { type: conditionType, triggerPrice, direction: priceDirection }
      : { type: conditionType, moveBps, windowMs: moveWindowMs, direction: moveDirection };
  return { ...rest, condition };
}

async function findTrigger(id: string) {
  const [t] = await db.select().from(triggers).where(eq(triggers.id, id));
  if (!t) throw AppError.notFound("Trigger not found");
  return t;
}

async function getOwnedTrigger(id: string, userAddress: Address) {
  const t = await findTrigger(id);
  if (t.userAddress !== userAddress) {
    throw AppError.forbidden("Trigger belongs to another user");
  }
  return t;
}

export async function getTrigger(id: string) {
  return toTriggerDto(await findTrigger(id));
}

export async function listTriggers(userAddress: Address, status?: Trigger["status"]) {
  const rows = await db
    .select()
    .from(triggers)
    .where(
      and(
        eq(triggers.userAddress, userAddress),
        status ? eq(triggers.status, status) : undefined,
      ),
    )
    .orderBy(desc(triggers.createdAt));
  return rows.map(toTriggerDto);
}

export async function createTrigger(userAddress: Address, body: CreateTriggerBody) {
  const agent = await requireApprovedAgent(userAddress);

  const [{ active } = { active: 0 }] = await db
    .select({ active: count() })
    .from(triggers)
    .where(and(eq(triggers.userAddress, userAddress), eq(triggers.status, "active")));
  if (active >= config.maxActiveTriggersPerUser) {
    throw AppError.conflict(
      `Active trigger limit reached (${config.maxActiveTriggersPerUser})`,
    );
  }

  await assertTradable(body.asset, body.leverage);

  const { condition, ...trade } = body;
  const [row] = await db
    .insert(triggers)
    .values({ ...trade, ...toConditionColumns(condition), userAddress, agentId: agent.id })
    .returning();
  return toTriggerDto(row!);
}

export async function updateTrigger(id: string, userAddress: Address, body: UpdateTriggerBody) {
  const current = await getOwnedTrigger(id, userAddress);
  if (current.status !== "active") {
    throw AppError.conflict(`Trigger is ${current.status} and can no longer be edited`);
  }
  await requireApprovedAgent(userAddress);
  await assertTradable(body.asset ?? current.asset, body.leverage ?? current.leverage);

  const { condition, ...fields } = body;
  const [row] = await db
    .update(triggers)
    .set({
      ...fields,
      ...(condition && toConditionColumns(condition)),
      version: current.version + 1,
      updatedAt: new Date(),
    })
    .where(
      // Version + status guard: the backend may have claimed it meanwhile.
      and(
        eq(triggers.id, id),
        eq(triggers.status, "active"),
        eq(triggers.version, current.version),
      ),
    )
    .returning();
  if (!row) throw AppError.conflict("Trigger changed concurrently; reload and retry");
  return toTriggerDto(row);
}

/** Soft delete: the backend ignores anything that isn't `active`. */
export async function deleteTrigger(id: string, userAddress: Address) {
  const current = await getOwnedTrigger(id, userAddress);
  const now = new Date();
  const [row] = await db
    .update(triggers)
    .set({
      status: "cancelled",
      cancelledAt: now,
      updatedAt: now,
      version: current.version + 1,
    })
    .where(and(eq(triggers.id, id), eq(triggers.status, "active")))
    .returning();
  if (!row) {
    throw AppError.conflict(`Trigger is ${current.status} and cannot be cancelled`);
  }
  return toTriggerDto(row);
}
