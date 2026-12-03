CREATE TYPE "public"."execution_kind" AS ENUM('leverage', 'entry', 'take_profit', 'stop_loss');--> statement-breakpoint
CREATE TYPE "public"."funding_source" AS ENUM('borrow', 'deposit');--> statement-breakpoint
CREATE TYPE "public"."funding_status" AS ENUM('pending', 'swept', 'skipped', 'failed');--> statement-breakpoint
CREATE TABLE "chain_cursors" (
	"name" text PRIMARY KEY NOT NULL,
	"last_block" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "funding_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hl_account_address" text NOT NULL,
	"source" "funding_source" NOT NULL,
	"amount_usdc" numeric(30, 6) NOT NULL,
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"status" "funding_status" DEFAULT 'pending' NOT NULL,
	"swept_usdc" numeric(30, 6),
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trigger_executions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger_id" uuid NOT NULL,
	"kind" "execution_kind" NOT NULL,
	"cloid" text,
	"request" jsonb NOT NULL,
	"response" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trigger_executions" ADD CONSTRAINT "trigger_executions_trigger_id_triggers_id_fk" FOREIGN KEY ("trigger_id") REFERENCES "public"."triggers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "funding_intents_event_idx" ON "funding_intents" USING btree ("tx_hash","log_index");--> statement-breakpoint
CREATE INDEX "funding_intents_pending_idx" ON "funding_intents" USING btree ("status","hl_account_address");--> statement-breakpoint
CREATE INDEX "trigger_executions_trigger_idx" ON "trigger_executions" USING btree ("trigger_id");