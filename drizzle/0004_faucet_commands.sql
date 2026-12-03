CREATE TYPE "public"."command_status" AS ENUM('pending', 'running', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."command_type" AS ENUM('open_position', 'close_position', 'cancel_orders', 'transfer');--> statement-breakpoint
CREATE TABLE "commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_address" text NOT NULL,
	"hl_account_address" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"type" "command_type" NOT NULL,
	"params" jsonb NOT NULL,
	"status" "command_status" DEFAULT 'pending' NOT NULL,
	"result" jsonb,
	"error" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "faucet_drips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_address" text NOT NULL,
	"amount" numeric(30, 8) NOT NULL,
	"tx_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commands_status_idx" ON "commands" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "commands_user_idx" ON "commands" USING btree ("user_address","created_at");--> statement-breakpoint
CREATE INDEX "commands_account_idx" ON "commands" USING btree ("hl_account_address","status");--> statement-breakpoint
CREATE INDEX "faucet_drips_user_idx" ON "faucet_drips" USING btree ("user_address","created_at");