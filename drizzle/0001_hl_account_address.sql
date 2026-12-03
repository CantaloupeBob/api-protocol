-- Agents and triggers now belong to a protocol Account (the Hyperliquid account), not to the owner's EOA.
-- Rows created before this migration have no Account and their agents were approved on Hyperliquid for an EOA,
-- so they can't be used; drop them rather than guess. Run on a fresh/dev database this is a no-op.
DELETE FROM "triggers";--> statement-breakpoint
DELETE FROM "agents";--> statement-breakpoint
DROP INDEX "agents_one_live_per_user";--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "hl_account_address" text NOT NULL;--> statement-breakpoint
ALTER TABLE "triggers" ADD COLUMN "hl_account_address" text NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "agents_one_live_per_account" ON "agents" USING btree ("hl_account_address") WHERE "agents"."status" = 'active';--> statement-breakpoint
CREATE INDEX "triggers_account_idx" ON "triggers" USING btree ("hl_account_address","status");
