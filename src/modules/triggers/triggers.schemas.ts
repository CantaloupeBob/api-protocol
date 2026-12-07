import { z } from "zod";
import { TRIGGER_LIMITS as L } from "../../constants.js";
import { triggerStatus } from "../../db/schema.js";
import { AddressSchema, PositiveDecimalSchema } from "../../lib/schemas.js";

const PositiveDecimal = PositiveDecimalSchema;

/** Fire when the asset price crosses a fixed level. */
const PriceCondition = z.strictObject({
  type: z.literal("price"),
  triggerPrice: PositiveDecimal,
  direction: z.enum(["above", "below"]),
});

/** Fire when price moves `moveBps` within `windowMs`, e.g. 10 bps down in 1000 ms. */
const PriceMoveCondition = z.strictObject({
  type: z.literal("price_move"),
  moveBps: z.number().int().min(L.moveBps.min).max(L.moveBps.max),
  windowMs: z.number().int().min(L.moveWindowMs.min).max(L.moveWindowMs.max),
  direction: z.enum(["up", "down"]),
});

const ConditionSchema = z.discriminatedUnion("type", [
  PriceCondition,
  PriceMoveCondition,
]);
export type Condition = z.infer<typeof ConditionSchema>;

const Pct = z.number().positive().max(L.maxPct);

const tradeFields = {
  asset: z.string().min(1).max(32),
  isLong: z.boolean(),
  /** Notional position size in USDC (not margin): margin required = sizeUsdc / leverage. */
  sizeUsdc: PositiveDecimal,
  /** Alternative to sizeUsdc: size in whole base-asset units (e.g. BTC), independent of the price at fire time. */
  sizeBase: PositiveDecimal,
  leverage: z.number().int().min(1).max(L.maxLeverage),
  marginMode: z.enum(["cross", "isolated"]),
  reduceOnly: z.boolean(),
  maxSlippageBps: z.number().int().min(1).max(L.maxSlippageBps),
  takeProfitPct: Pct.nullable(),
  stopLossPct: Pct.nullable(),
  expiresAt: z.coerce
    .date()
    .refine((d) => d.getTime() > Date.now(), "Must be in the future")
    .nullable(),
  condition: ConditionSchema,
};

const exactlyOneSize = (b: { sizeUsdc?: string; sizeBase?: string }) =>
  (b.sizeUsdc === undefined) !== (b.sizeBase === undefined);
const SIZE_MESSAGE = "Provide exactly one of sizeUsdc or sizeBase";

export const CreateTriggerBodySchema = z
  .strictObject({
    /** The Account the trade executes on (must be owned by the signer and have an approved agent). */
    accountAddress: AddressSchema,
    ...tradeFields,
    sizeUsdc: tradeFields.sizeUsdc.optional(),
    sizeBase: tradeFields.sizeBase.optional(),
    marginMode: tradeFields.marginMode.default("cross"),
    reduceOnly: tradeFields.reduceOnly.default(false),
    maxSlippageBps: tradeFields.maxSlippageBps.default(L.defaultSlippageBps),
    takeProfitPct: tradeFields.takeProfitPct.default(null),
    stopLossPct: tradeFields.stopLossPct.default(null),
    expiresAt: tradeFields.expiresAt.default(null),
  })
  .refine(exactlyOneSize, SIZE_MESSAGE);
export type CreateTriggerBody = z.infer<typeof CreateTriggerBodySchema>;

/** Every field optional; `condition` is replaced wholesale when present. */
export const UpdateTriggerBodySchema = z
  .strictObject(tradeFields)
  .partial()
  .refine((b) => Object.keys(b).length > 0, "At least one field is required")
  .refine(
    (b) => b.sizeUsdc === undefined || b.sizeBase === undefined,
    SIZE_MESSAGE,
  );
export type UpdateTriggerBody = z.infer<typeof UpdateTriggerBodySchema>;

export const ListTriggersQuerySchema = z.object({
  userAddress: AddressSchema,
  accountAddress: AddressSchema.optional(),
  status: z.enum(triggerStatus.enumValues).optional(),
});
