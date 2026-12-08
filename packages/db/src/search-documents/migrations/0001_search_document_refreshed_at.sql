-- When a recipe's search document last changed, so work derived from the same text
-- (the Assistant's embeddings) can find what to redo without rereading every recipe.
ALTER TABLE "recipe_search_documents" ADD COLUMN "refreshed_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
CREATE INDEX "idx_recipe_search_documents_refreshed_at" ON "recipe_search_documents" ("refreshed_at");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "refresh_recipe_search_documents"(ids uuid[]) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO "recipe_search_documents" ("recipe_id", "title", "tags", "ingredients", "description", "steps", "refreshed_at")
  SELECT r."id",
    to_tsvector('simple', coalesce(r."name", '')),
    to_tsvector('simple', coalesce((SELECT string_agg(t."name", ' ') FROM "recipe_tags" rt
      JOIN "tags" t ON t."id" = rt."tag_id" WHERE rt."recipe_id" = r."id"), '')),
    to_tsvector('simple', coalesce((SELECT string_agg(i."name", ' ') FROM "recipe_ingredients" i
      WHERE i."recipe_id" = r."id"), '')),
    to_tsvector('simple', coalesce(r."description", '')),
    to_tsvector('simple', coalesce((SELECT string_agg(s."step", ' ') FROM "steps" s
      WHERE s."recipe_id" = r."id"), '')),
    now()
  FROM "recipes" r
  WHERE r."id" = ANY(ids)
  ON CONFLICT ("recipe_id") DO UPDATE SET
    "title" = EXCLUDED."title",
    "tags" = EXCLUDED."tags",
    "ingredients" = EXCLUDED."ingredients",
    "description" = EXCLUDED."description",
    "steps" = EXCLUDED."steps",
    "refreshed_at" = EXCLUDED."refreshed_at";
$$;
