CREATE TABLE IF NOT EXISTS "assistant_recipe_descriptions" (
	"recipe_id" uuid PRIMARY KEY NOT NULL,
	"description" text NOT NULL,
	"model" text NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assistant_recipe_descriptions" ADD CONSTRAINT "assistant_recipe_descriptions_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;
