import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  doublePrecision,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/*
 * Contract with the execution backend:
 *   - agents: keys are envelope-encrypted (see src/lib/crypto.ts).
 *   - triggers: pick up status = 'active' rows and own the transitions to
 *     executing / executed / failed. The API only creates, edits (while
 *     active) and cancels. Addresses are checksummed; prices and sizes are
 *     exact decimal strings.
 */

export const agentStatus = pgEnum("agent_status", [
  "active",
  "revoked", // key material destroyed
]);

export const triggerStatus = pgEnum("trigger_status", [
  "active",
  "executing",
  "executed",
  "failed",
  "cancelled",
  "expired",
]);

export const conditionType = pgEnum("trigger_condition_type", [
  "price", // fire when mark price crosses `triggerPrice`
  "price_move", // fire when price moves `moveBps` within `moveWindowMs`
]);

export const priceDirection = pgEnum("price_direction", ["above", "below"]);
export const moveDirection = pgEnum("move_direction", ["up", "down"]);
export const marginMode = pgEnum("margin_mode", ["cross", "isolated"]);

export const nonces = pgTable(
  "nonces",
  {
    nonce: text("nonce").primaryKey(),
    userAddress: text("user_address").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [index("nonces_user_idx").on(t.userAddress)],
);

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userAddress: text("user_address").notNull(),
    agentAddress: text("agent_address").notNull().unique(),
    // Name the client registers with Hyperliquid's approveAgent action.
    name: text("name").notNull(),
    status: agentStatus("status").notNull().default("active"),

    // Envelope-encrypted private key (base64). Nulled once revoked.
    encryptedPrivateKey: text("encrypted_private_key"),
    privateKeyNonce: text("private_key_nonce"),
    encryptedDek: text("encrypted_dek"),
    dekNonce: text("dek_nonce"),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("agents_user_idx").on(t.userAddress),
    // One live agent per user.
    uniqueIndex("agents_one_live_per_user")
      .on(t.userAddress)
      .where(sql`${t.status} = 'active'`),
    check(
      "agents_key_present_unless_revoked",
      sql`${t.status} = 'revoked' or (${t.encryptedPrivateKey} is not null and ${t.privateKeyNonce} is not null and ${t.encryptedDek} is not null and ${t.dekNonce} is not null)`,
    ),
  ],
);

export const triggers = pgTable(
  "triggers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userAddress: text("user_address").notNull(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id),
    status: triggerStatus("status").notNull().default("active"),

    // ── Trade parameters ──
    asset: text("asset").notNull(), // Hyperliquid coin name, e.g. "BTC"
    isLong: boolean("is_long").notNull(),
    sizeUsdc: numeric("size_usdc", { precision: 30, scale: 6 }).notNull(),
    leverage: integer("leverage").notNull(),
    marginMode: marginMode("margin_mode").notNull().default("cross"),
    reduceOnly: boolean("reduce_only").notNull().default(false),
    maxSlippageBps: integer("max_slippage_bps").notNull(),
    takeProfitPct: doublePrecision("take_profit_pct"),
    stopLossPct: doublePrecision("stop_loss_pct"),

    // ── Trigger condition (flat columns so the watcher can query them) ──
    conditionType: conditionType("condition_type").notNull(),
    // conditionType = 'price'
    triggerPrice: numeric("trigger_price", { precision: 38, scale: 12 }),
    priceDirection: priceDirection("price_direction"),
    // conditionType = 'price_move'
    moveBps: integer("move_bps"),
    moveWindowMs: integer("move_window_ms"),
    moveDirection: moveDirection("move_direction"),

    expiresAt: timestamp("expires_at", { withTimezone: true }),

    // Bumped on every API update so the backend can detect stale reads.
    version: integer("version").notNull().default(1),

    // ── Written by the execution backend ──
    triggeredAt: timestamp("triggered_at", { withTimezone: true }),
    executedAt: timestamp("executed_at", { withTimezone: true }),
    failureReason: text("failure_reason"),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (t) => [
    index("triggers_user_idx").on(t.userAddress, t.status),
    index("triggers_watch_idx").on(t.status, t.asset),
    check(
      "triggers_condition_fields",
      sql`(${t.conditionType} = 'price' and ${t.triggerPrice} is not null and ${t.priceDirection} is not null and ${t.moveBps} is null and ${t.moveWindowMs} is null and ${t.moveDirection} is null)
       or (${t.conditionType} = 'price_move' and ${t.moveBps} is not null and ${t.moveWindowMs} is not null and ${t.moveDirection} is not null and ${t.triggerPrice} is null and ${t.priceDirection} is null)`,
    ),
  ],
);

export type Agent = typeof agents.$inferSelect;
export type Trigger = typeof triggers.$inferSelect;
export type NewTrigger = typeof triggers.$inferInsert;
