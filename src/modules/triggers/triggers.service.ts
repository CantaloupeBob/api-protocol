import { and, count, desc, eq } from "drizzle-orm";
import type { Address } from "viem";
import { config } from "../../config.js";
import { db } from "../../db/client.js";
import { triggers, type NewTrigger, type Trigger } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { assertTradable, getMidPrice } from "../../lib/hyperliquid.js";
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
  const {
    hlAccountAddress,
    conditionType,
    triggerPrice,
    priceDirection,
    moveBps,
    moveWindowMs,
    moveDirection,
    ...rest
  } = t;
  const condition =
    conditionType === "price"
      ? { type: conditionType, triggerPrice, direction: priceDirection }
      : { type: conditionType, moveBps, windowMs: moveWindowMs, direction: moveDirection };
  return { ...rest, accountAddress: hlAccountAddress, condition };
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

export async function listTriggers(
  userAddress: Address,
  status?: Trigger["status"],
  accountAddress?: Address,
) {
  const rows = await db
    .select()
    .from(triggers)
    .where(
      and(
        eq(triggers.userAddress, userAddress),
        accountAddress ? eq(triggers.hlAccountAddress, accountAddress) : undefined,
        status ? eq(triggers.status, status) : undefined,
      ),
    )
    .orderBy(desc(triggers.createdAt));
  return rows.map(toTriggerDto);
}

type PriceCondition = Extract<Condition, { type: "price" }>;

/**
 * A price trigger whose level is already reached would fire the moment the
 * backend sees its next tick, so it is refused instead of silently opening a
 * position (typically a typo or a stale chart).
 */
async function assertNotAlreadyReached(asset: string, c: PriceCondition) {
  const current = await getMidPrice(asset);
  const level = Number(c.triggerPrice);
  const reached = c.direction === "above" ? current >= level : current <= level;
  if (!reached) return;

  const [side, other, hint] =
    c.direction === "above" ? ["above", "below", "higher"] : ["below", "above", "lower"];
  throw AppError.validation(
    `Trigger price ${level} is not ${side} the current ${asset} price (${current}), so this trigger would fire immediately. ` +
      `Use a ${hint} trigger price, or direction "${other}".`,
    { asset, currentPrice: current, triggerPrice: level, direction: c.direction },
  );
}

export async function createTrigger(userAddress: Address, body: CreateTriggerBody) {
  const { accountAddress, condition, ...trade } = body;
  // Requires an Account owned by the user with an agent approved for it.
  const agent = await requireApprovedAgent(userAddress, accountAddress);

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
  if (condition.type === "price") {
    await assertNotAlreadyReached(body.asset, condition);
  }

  const [row] = await db
    .insert(triggers)
    .values({
      ...trade,
      ...toConditionColumns(condition),
      userAddress,
      hlAccountAddress: accountAddress,
      agentId: agent.id,
    })
    .returning();
  return toTriggerDto(row!);
}

export async function updateTrigger(id: string, userAddress: Address, body: UpdateTriggerBody) {
  const current = await getOwnedTrigger(id, userAddress);
  if (current.status !== "active") {
    throw AppError.conflict(`Trigger is ${current.status} and can no longer be edited`);
  }
  await requireApprovedAgent(userAddress, current.hlAccountAddress as Address);
  await assertTradable(body.asset ?? current.asset, body.leverage ?? current.leverage);

  // Re-check only when the condition or the asset it is measured on changes, so
  // editing e.g. the leverage of an existing trigger is never blocked by price.
  const priceCondition: PriceCondition | undefined = body.condition
    ? body.condition.type === "price"
      ? body.condition
      : undefined
    : body.asset && body.asset !== current.asset && current.conditionType === "price"
      ? {
          type: "price",
          triggerPrice: current.triggerPrice!,
          direction: current.priceDirection!,
        }
      : undefined;
  if (priceCondition) {
    await assertNotAlreadyReached(body.asset ?? current.asset, priceCondition);
  }

  const { condition, ...fields } = body;
  const [row] = await db
    .update(triggers)
    .set({
      ...fields,
      // Switching size mode clears the other column.
      ...(fields.sizeUsdc !== undefined && { sizeBase: null }),
      ...(fields.sizeBase !== undefined && { sizeUsdc: null }),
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
