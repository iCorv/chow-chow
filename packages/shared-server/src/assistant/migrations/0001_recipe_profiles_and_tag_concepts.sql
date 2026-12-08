CREATE TABLE IF NOT EXISTS "assistant_recipe_profiles" (
	"recipe_id" uuid PRIMARY KEY NOT NULL,
	"profile" jsonb NOT NULL,
	"text" text NOT NULL,
	"source_hash" text NOT NULL,
	"model" text NOT NULL,
	"profiled_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assistant_recipe_profiles" ADD CONSTRAINT "assistant_recipe_profiles_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "assistant_tag_concepts" (
	"fold" text PRIMARY KEY NOT NULL,
	"concept" text NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_assistant_tag_concepts_concept" ON "assistant_tag_concepts" USING btree ("concept");
