ALTER TABLE "response" ADD COLUMN "duration_sec" integer;--> statement-breakpoint
ALTER TABLE "response" ADD COLUMN "ai_suspect_reasons" text[] DEFAULT '{}'::text[] NOT NULL;