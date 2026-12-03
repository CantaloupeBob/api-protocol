CREATE TYPE "public"."agent_status" AS ENUM('active', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."trigger_condition_type" AS ENUM('price', 'price_move');--> statement-breakpoint
CREATE TYPE "public"."margin_mode" AS ENUM('cross', 'isolated');--> statement-breakpoint
CREATE TYPE "public"."move_direction" AS ENUM('up', 'down');--> statement-breakpoint
CREATE TYPE "public"."price_direction" AS ENUM('above', 'below');--> statement-breakpoint
CREATE TYPE "public"."trigger_status" AS ENUM('active', 'executing', 'executed', 'failed', 'cancelled', 'expired');--> statement-breakpoint
CREATE TABLE "agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_address" text NOT NULL,
	"agent_address" text NOT NULL,
	"name" text NOT NULL,
	"status" "agent_status" DEFAULT 'active' NOT NULL,
	"encrypted_private_key" text,
	"private_key_nonce" text,
	"encrypted_dek" text,
	"dek_nonce" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "agents_agent_address_unique" UNIQUE("agent_address"),
	CONSTRAINT "agents_key_present_unless_revoked" CHECK ("agents"."status" = 'revoked' or ("agents"."encrypted_private_key" is not null and "agents"."private_key_nonce" is not null and "agents"."encrypted_dek" is not null and "agents"."dek_nonce" is not null))
);
--> statement-breakpoint
CREATE TABLE "nonces" (
	"nonce" text PRIMARY KEY NOT NULL,
	"user_address" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "triggers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_address" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"status" "trigger_status" DEFAULT 'active' NOT NULL,
	"asset" text NOT NULL,
	"is_long" boolean NOT NULL,
	"size_usdc" numeric(30, 6) NOT NULL,
	"leverage" integer NOT NULL,
	"margin_mode" "margin_mode" DEFAULT 'cross' NOT NULL,
	"reduce_only" boolean DEFAULT false NOT NULL,
	"max_slippage_bps" integer NOT NULL,
	"take_profit_pct" double precision,
	"stop_loss_pct" double precision,
	"condition_type" "trigger_condition_type" NOT NULL,
	"trigger_price" numeric(38, 12),
	"price_direction" "price_direction",
	"move_bps" integer,
	"move_window_ms" integer,
	"move_direction" "move_direction",
	"expires_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"triggered_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "triggers_condition_fields" CHECK (("triggers"."condition_type" = 'price' and "triggers"."trigger_price" is not null and "triggers"."price_direction" is not null and "triggers"."move_bps" is null and "triggers"."move_window_ms" is null and "triggers"."move_direction" is null)
       or ("triggers"."condition_type" = 'price_move' and "triggers"."move_bps" is not null and "triggers"."move_window_ms" is not null and "triggers"."move_direction" is not null and "triggers"."trigger_price" is null and "triggers"."price_direction" is null))
);
--> statement-breakpoint
ALTER TABLE "triggers" ADD CONSTRAINT "triggers_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agents_user_idx" ON "agents" USING btree ("user_address");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_one_live_per_user" ON "agents" USING btree ("user_address") WHERE "agents"."status" = 'active';--> statement-breakpoint
CREATE INDEX "nonces_user_idx" ON "nonces" USING btree ("user_address");--> statement-breakpoint
CREATE INDEX "triggers_user_idx" ON "triggers" USING btree ("user_address","status");--> statement-breakpoint
CREATE INDEX "triggers_watch_idx" ON "triggers" USING btree ("status","asset");