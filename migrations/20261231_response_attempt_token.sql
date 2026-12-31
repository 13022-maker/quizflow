ALTER TABLE "response" ADD COLUMN IF NOT EXISTS "attempt_token" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "response_quiz_attempt_token_idx" ON "response" USING btree ("quiz_id","attempt_token") WHERE "attempt_token" IS NOT NULL;
