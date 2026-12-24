CREATE TABLE IF NOT EXISTS "adaptive_item_variant" (
	"id" serial PRIMARY KEY NOT NULL,
	"practice_id" integer NOT NULL,
	"knowledge_id" text NOT NULL,
	"source_item_id" text NOT NULL,
	"item" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "adaptive_student_state" ADD COLUMN "tutor_state" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "adaptive_item_variant" ADD CONSTRAINT "adaptive_item_variant_practice_id_adaptive_practice_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."adaptive_practice"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "adaptive_item_variant_practice_knowledge_idx" ON "adaptive_item_variant" USING btree ("practice_id","knowledge_id");