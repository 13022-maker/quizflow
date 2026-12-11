ALTER TABLE "adaptive_student_state" ADD COLUMN "fast_answer_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "adaptive_student_state" ADD COLUMN "ai_suspect_reasons" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "live_player" ADD COLUMN "ai_suspected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "practice_page_submission" ADD COLUMN "duration_sec" integer;--> statement-breakpoint
ALTER TABLE "practice_page_submission" ADD COLUMN "ai_suspect_reasons" text[] DEFAULT '{}'::text[] NOT NULL;