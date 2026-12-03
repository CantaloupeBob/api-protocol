import { z } from "zod";
import { COMMAND_LIMITS as C, TRIGGER_LIMITS as L } from "../../constants.js";
import { commandStatus } from "../../db/schema.js";
import { AddressSchema, PositiveDecimalSchema } from "../../lib/schemas.js";

const slippage = z.number().int().min(1).max(C.maxSlippageBps).default(C.defaultSlippageBps);
const asset = z.string().min(1).max(32);
const Pct = z.number().positive().max(L.maxPct);

/** Market-order entry right now. `sizeUsdc` is NOTIONAL (margin = sizeUsdc / leverage). `isLong` means buy. */
const OpenPosition = z.strictObject({
  type: z.literal("open_position"),
  accountAddress: AddressSchema,
  asset,
  isLong: z.boolean(),
  sizeUsdc: PositiveDecimalSchema,
  leverage: z.number().int().min(1).max(L.maxLeverage),
  marginMode: z.enum(["cross", "isolated"]).default("cross"),
  maxSlippageBps: slippage,
  takeProfitPct: Pct.nullable().default(null),
  stopLossPct: Pct.nullable().default(null),
});

/** Reduce-only close of `percent` of the Account's current position in `asset`. */
const ClosePosition = z.strictObject({
  type: z.literal("close_position"),
  accountAddress: AddressSchema,
  asset,
  percent: z.number().gt(0).max(100).default(100),
  maxSlippageBps: slippage,
  /** After a full close, also cancel the asset's resting orders (e.g. its take-profit / stop-loss). */
  cancelOrders: z.boolean().default(true),
});

/** Cancels every resting order (including TP/SL) for `asset`, or for the whole Account when null. */
const CancelOrders = z.strictObject({
  type: z.literal("cancel_orders"),
  accountAddress: AddressSchema,
  asset: asset.nullable().default(null),
});

/** Moves USDC between the Account's own Core spot and perp balances, signed by the agent. */
const Transfer = z.strictObject({
  type: z.literal("transfer"),
  accountAddress: AddressSchema,
  direction: z.enum(["spot_to_perp", "perp_to_spot"]),
  amountUsdc: PositiveDecimalSchema,
});

export const CreateCommandBodySchema = z.discriminatedUnion("type", [
  OpenPosition,
  ClosePosition,
  CancelOrders,
  Transfer,
]);
export type CreateCommandBody = z.infer<typeof CreateCommandBodySchema>;

export const ListCommandsQuerySchema = z.object({
  userAddress: AddressSchema,
  accountAddress: AddressSchema.optional(),
  status: z.enum(commandStatus.enumValues).optional(),
  limit: z.coerce.number().int().min(1).max(C.listMaxLimit).default(C.listDefaultLimit),
});
