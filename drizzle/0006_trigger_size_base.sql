ALTER TABLE "triggers" ALTER COLUMN "size_usdc" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "triggers" ADD COLUMN "size_base" numeric(30, 10);