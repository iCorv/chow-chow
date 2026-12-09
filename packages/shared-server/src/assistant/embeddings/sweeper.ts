/**
 * Keeps the recipe vectors current. A recipe needs (re)embedding when it has no vector,
 * its vector is of another model, or its search document changed after the vector was
 * made; a change that leaves the embedded text alike (a step, say) only moves the
 * vector's date. Each vector records the document's `refreshed_at` it was made from, so
 * an edit landing mid-sweep is picked up by the next one.
 */
import { embedMany } from "ai";
import { sql } from "drizzle-orm";

import { db } from "@norish/db";

import { EMBEDDING_DIMENSIONS, embeddingSetup } from "./config";
import { embeddingStoreReady, vectorLiteral } from "./store";
import { embeddingHash, recipeEmbeddingText } from "./text";

const BATCH = 96;
/** Per sweep (once a minute, see ../background): a 20,000 recipe library fills in ~20 min. */
const MAX_PER_SWEEP = 960;

interface StaleRow extends Record<string, unknown> {
  id: string;
  name: string;
  description: string | null;
  tags: string[];
  ingredients: string[];
  refreshed_at: string;
  source_hash: string | null;
  profile: string | null;
  profile_hash: string | null;
}

export interface SweepResult {
  embedded: number;
  unchanged: number;
}

export async function sweepRecipeEmbeddings(max = MAX_PER_SWEEP): Promise<SweepResult> {
  const result: SweepResult = { embedded: 0, unchanged: 0 };

  if (!(await embeddingStoreReady())) return result;
  const setup = await embeddingSetup();

  if (!setup) return result;

  while (result.embedded + result.unchanged < max) {
    const { rows } = await db.execute<StaleRow>(sql`
      SELECT r."id", r."name", r."description",
        coalesce((SELECT array_agg(t."name" ORDER BY rt."order") FROM "recipe_tags" rt
          JOIN "tags" t ON t."id" = rt."tag_id" WHERE rt."recipe_id" = r."id"), '{}') AS "tags",
        coalesce((SELECT array_agg(i."name" ORDER BY i."order") FROM "recipe_ingredients" i
          WHERE i."recipe_id" = r."id"
          AND i."system_used" = coalesce(r."original_system", r."system_used")), '{}') AS "ingredients",
        d."refreshed_at"::text AS "refreshed_at",
        e."source_hash", p."text" AS "profile", p."source_hash" AS "profile_hash"
      FROM "recipe_search_documents" d
      JOIN "recipes" r ON r."id" = d."recipe_id"
      LEFT JOIN "assistant_recipe_embeddings" e ON e."recipe_id" = d."recipe_id"
      LEFT JOIN "assistant_recipe_profiles" p ON p."recipe_id" = d."recipe_id"
      WHERE e."recipe_id" IS NULL OR e."model" <> ${setup.modelId} OR d."refreshed_at" > e."embedded_at"
        OR p."source_hash" IS DISTINCT FROM e."profile_hash"
      ORDER BY e."recipe_id" IS NOT NULL, d."refreshed_at"
      LIMIT ${Math.min(BATCH, max - result.embedded - result.unchanged)}
    `);

    if (rows.length === 0) break;

    const items = rows.map((row) => {
      const text = recipeEmbeddingText(row);

      return { row, text, hash: embeddingHash(setup.modelId, text) };
    });
    const alike = items.filter((item) => item.hash === item.row.source_hash);
    const changed = items.filter((item) => item.hash !== item.row.source_hash);

    for (const { row } of alike) {
      await db.execute(sql`
        UPDATE "assistant_recipe_embeddings"
        SET "embedded_at" = ${row.refreshed_at}::timestamptz, "profile_hash" = ${row.profile_hash}
        WHERE "recipe_id" = ${row.id}
      `);
    }
    result.unchanged += alike.length;

    if (changed.length) {
      const { embeddings } = await embedMany({
        model: setup.model,
        values: changed.map((item) => item.text),
        dimensions: EMBEDDING_DIMENSIONS,
        maxRetries: 2,
        abortSignal: AbortSignal.timeout(120_000),
      });

      await db.execute(sql`
        INSERT INTO "assistant_recipe_embeddings" ("recipe_id", "model", "source_hash", "embedding", "embedded_at", "profile_hash")
        SELECT v."recipe_id", ${setup.modelId}, v."source_hash", v."embedding"::vector, v."embedded_at", v."profile_hash"
        FROM unnest(
          ${sql.param(changed.map((item) => item.row.id))}::uuid[],
          ${sql.param(changed.map((item) => item.hash))}::text[],
          ${sql.param(embeddings.map(vectorLiteral))}::text[],
          ${sql.param(changed.map((item) => item.row.refreshed_at))}::timestamptz[],
          ${sql.param(changed.map((item) => item.row.profile_hash))}::text[]
        ) AS v("recipe_id", "source_hash", "embedding", "embedded_at", "profile_hash")
        ON CONFLICT ("recipe_id") DO UPDATE SET
          "model" = EXCLUDED."model",
          "source_hash" = EXCLUDED."source_hash",
          "embedding" = EXCLUDED."embedding",
          "embedded_at" = EXCLUDED."embedded_at",
          "profile_hash" = EXCLUDED."profile_hash"
      `);
      result.embedded += changed.length;
    }
  }

  return result;
}
