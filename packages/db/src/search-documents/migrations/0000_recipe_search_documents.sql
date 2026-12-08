-- One stored search vector per field and recipe, so a search reads an index instead of
-- rebuilding every recipe's text. Kept current by statement-level triggers on every table the
-- text comes from; the weights are applied at query time, so a reader's chosen fields still rank
-- as before.
CREATE TABLE IF NOT EXISTS "recipe_search_documents" (
  "recipe_id" uuid PRIMARY KEY NOT NULL REFERENCES "recipes"("id") ON DELETE CASCADE,
  "title" tsvector NOT NULL,
  "tags" tsvector NOT NULL,
  "ingredients" tsvector NOT NULL,
  "description" tsvector NOT NULL,
  "steps" tsvector NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_recipe_search_documents_title" ON "recipe_search_documents" USING gin ("title");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_recipe_search_documents_tags" ON "recipe_search_documents" USING gin ("tags");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_recipe_search_documents_ingredients" ON "recipe_search_documents" USING gin ("ingredients");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_recipe_search_documents_description" ON "recipe_search_documents" USING gin ("description");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_recipe_search_documents_steps" ON "recipe_search_documents" USING gin ("steps");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "refresh_recipe_search_documents"(ids uuid[]) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO "recipe_search_documents" ("recipe_id", "title", "tags", "ingredients", "description", "steps")
  SELECT r."id",
    to_tsvector('simple', coalesce(r."name", '')),
    to_tsvector('simple', coalesce((SELECT string_agg(t."name", ' ') FROM "recipe_tags" rt
      JOIN "tags" t ON t."id" = rt."tag_id" WHERE rt."recipe_id" = r."id"), '')),
    to_tsvector('simple', coalesce((SELECT string_agg(i."name", ' ') FROM "recipe_ingredients" i
      WHERE i."recipe_id" = r."id"), '')),
    to_tsvector('simple', coalesce(r."description", '')),
    to_tsvector('simple', coalesce((SELECT string_agg(s."step", ' ') FROM "steps" s
      WHERE s."recipe_id" = r."id"), ''))
  FROM "recipes" r
  WHERE r."id" = ANY(ids)
  ON CONFLICT ("recipe_id") DO UPDATE SET
    "title" = EXCLUDED."title",
    "tags" = EXCLUDED."tags",
    "ingredients" = EXCLUDED."ingredients",
    "description" = EXCLUDED."description",
    "steps" = EXCLUDED."steps";
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "rsd_from_new_rows"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "refresh_recipe_search_documents"(ARRAY(SELECT DISTINCT "recipe_id" FROM new_rows));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "rsd_from_old_rows"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "refresh_recipe_search_documents"(ARRAY(SELECT DISTINCT "recipe_id" FROM old_rows));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "rsd_from_changed_rows"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "refresh_recipe_search_documents"(ARRAY(
    SELECT "recipe_id" FROM new_rows UNION SELECT "recipe_id" FROM old_rows));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "rsd_from_new_recipes"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "refresh_recipe_search_documents"(ARRAY(SELECT "id" FROM new_rows));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "rsd_from_changed_recipes"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "refresh_recipe_search_documents"(ARRAY(
    SELECT n."id" FROM new_rows n JOIN old_rows o ON o."id" = n."id"
    WHERE n."name" IS DISTINCT FROM o."name" OR n."description" IS DISTINCT FROM o."description"));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "rsd_from_renamed_tags"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "refresh_recipe_search_documents"(ARRAY(
    SELECT DISTINCT rt."recipe_id" FROM "recipe_tags" rt
    JOIN new_rows n ON n."id" = rt."tag_id"
    JOIN old_rows o ON o."id" = n."id"
    WHERE n."name" IS DISTINCT FROM o."name"));
  RETURN NULL;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "rsd_recipes_insert" ON "recipes";
--> statement-breakpoint
CREATE TRIGGER "rsd_recipes_insert" AFTER INSERT ON "recipes"
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION "rsd_from_new_recipes"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "rsd_recipes_update" ON "recipes";
--> statement-breakpoint
CREATE TRIGGER "rsd_recipes_update" AFTER UPDATE ON "recipes"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION "rsd_from_changed_recipes"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "rsd_tags_update" ON "tags";
--> statement-breakpoint
CREATE TRIGGER "rsd_tags_update" AFTER UPDATE ON "tags"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION "rsd_from_renamed_tags"();
--> statement-breakpoint
DO $$
DECLARE source text;
BEGIN
  FOREACH source IN ARRAY ARRAY['recipe_tags', 'recipe_ingredients', 'steps'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', 'rsd_' || source || '_insert', source);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT ON %I REFERENCING NEW TABLE AS new_rows '
      'FOR EACH STATEMENT EXECUTE FUNCTION "rsd_from_new_rows"()', 'rsd_' || source || '_insert', source);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', 'rsd_' || source || '_update', source);
    EXECUTE format('CREATE TRIGGER %I AFTER UPDATE ON %I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows '
      'FOR EACH STATEMENT EXECUTE FUNCTION "rsd_from_changed_rows"()', 'rsd_' || source || '_update', source);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', 'rsd_' || source || '_delete', source);
    EXECUTE format('CREATE TRIGGER %I AFTER DELETE ON %I REFERENCING OLD TABLE AS old_rows '
      'FOR EACH STATEMENT EXECUTE FUNCTION "rsd_from_old_rows"()', 'rsd_' || source || '_delete', source);
  END LOOP;
END $$;
--> statement-breakpoint
SELECT "refresh_recipe_search_documents"(ARRAY(SELECT "id" FROM "recipes"));
--> statement-breakpoint
ANALYZE recipe_search_documents;
