/**
 * Converts recipes to the measurement system their household reads, so a recipe is metric (or
 * US) before anyone opens it: right after it is created (`convertBeforeEnrichment`) and, once a minute, over
 * every recipe still waiting (`sweepRecipeConversions`). The system and whether AI converts
 * come from the owner's Measurement System preference, else from the first member who set one;
 * "off" converts nothing. Each recipe is converted once: a member who switches it back keeps it.
 */
import { sql } from "drizzle-orm";

import type { MeasurementSystem } from "@norish/shared/contracts";
import { db, getRecipeFull } from "@norish/db";

import { isAIEnabled } from "../../config/server-config-loader";
import { aiLogger } from "../../logger";
import { ConversionInputError, convertStoredRecipe } from "../../recipes/convert-stored";

const PARALLEL = 12;
/** Per sweep (once a minute); an AI conversion takes 10–30 s, so a sweep stays a few minutes. */
const MAX_PER_SWEEP = 96;
const MAX_ATTEMPTS = 3;

/** Recipes being converted in this process, so the sweep and an import never both take one. */
const inFlight = new Set<string>();

interface Candidate extends Record<string, unknown> {
  id: string;
  owner: string;
  household_id: string;
  target: MeasurementSystem;
  with_ai: boolean;
}

export interface ConversionSweepResult {
  converted: number;
  switched: number;
  failed: number;
}

/** Which system and how, per recipe, and only for recipes that still need it. */
const candidates = (where: ReturnType<typeof sql>, limit: number) => sql`
  WITH chosen AS (
    SELECT r."id", r."household_id", r."system_used"::text AS "system_used",
      r."original_system"::text AS "original_system", r."created_at",
      pref."owner", pref."choice"
    FROM "recipes" r
    CROSS JOIN LATERAL (
      SELECT u."id" AS "owner", u."preferences"->>'measurementSystem' AS "choice"
      FROM "user" u
      WHERE u."id" = r."user_id"
        OR u."id" IN (SELECT hu."user_id" FROM "household_users" hu
          WHERE hu."household_id" = r."household_id")
      ORDER BY (u."id" = r."user_id") DESC,
        (u."preferences"->>'measurementSystem' IS NOT NULL) DESC, u."createdAt"
      LIMIT 1
    ) pref
    WHERE ${where}
  )
  SELECT c."id", c."owner", c."household_id",
    CASE WHEN c."choice" LIKE 'metric%' THEN 'metric' ELSE 'us' END AS "target",
    c."choice" LIKE '%WithAI' AS "with_ai"
  FROM chosen c
  WHERE c."choice" IN ('metric', 'metricWithAI', 'us', 'usWithAI')
    AND c."system_used" <> CASE WHEN c."choice" LIKE 'metric%' THEN 'metric' ELSE 'us' END
    AND EXISTS (SELECT 1 FROM "recipe_ingredients" i WHERE i."recipe_id" = c."id"
      AND i."system_used"::text = coalesce(c."original_system", c."system_used"))
    AND NOT EXISTS (SELECT 1 FROM "assistant_recipe_conversions" a WHERE a."recipe_id" = c."id"
      AND (a."status" = 'done' OR a."attempts" >= ${MAX_ATTEMPTS}
        OR a."converted_at" > now() - interval '1 hour'))
    AND NOT (c."id" = ANY(${sql.param([...inFlight])}::uuid[]))
  ORDER BY c."created_at" DESC
  LIMIT ${limit}
`;

async function record(recipeId: string, target: string, status: "done" | "failed", error?: string) {
  await db.execute(sql`
    INSERT INTO "assistant_recipe_conversions" ("recipe_id", "target", "status", "attempts", "error")
    VALUES (${recipeId}, ${target}, ${status}, 1, ${error ?? null})
    ON CONFLICT ("recipe_id") DO UPDATE SET "target" = EXCLUDED."target",
      "status" = EXCLUDED."status", "error" = EXCLUDED."error", "converted_at" = now(),
      "attempts" = "assistant_recipe_conversions"."attempts" + 1
  `);
}

async function convertOne(
  candidate: Candidate
): Promise<"converted" | "switched" | "failed" | "skipped"> {
  if (inFlight.has(candidate.id)) return "skipped";
  inFlight.add(candidate.id);
  try {
    const recipe = await getRecipeFull(candidate.id);

    if (!recipe) return "skipped";
    const outcome = await convertStoredRecipe({
      recipe,
      target: candidate.target,
      withAI: candidate.with_ai,
      userId: candidate.owner,
      householdId: candidate.household_id,
    });

    // A recipe edited meanwhile is taken again by the next sweep.
    if (outcome.status === "stale") return "skipped";
    await record(candidate.id, candidate.target, "done");

    return outcome.status;
  } catch (err) {
    const permanent = err instanceof ConversionInputError;

    aiLogger.warn(
      { err, recipeId: candidate.id, permanent },
      "Recipe conversion failed; a later sweep retries"
    );
    await record(
      candidate.id,
      candidate.target,
      "failed",
      err instanceof Error ? err.message.slice(0, 300) : String(err)
    ).catch(() => undefined);
    if (permanent) {
      await db
        .execute(
          sql`UPDATE "assistant_recipe_conversions" SET "attempts" = ${MAX_ATTEMPTS}
            WHERE "recipe_id" = ${candidate.id}`
        )
        .catch(() => undefined);
    }

    return "failed";
  } finally {
    inFlight.delete(candidate.id);
  }
}

function enabled(): boolean {
  return process.env.ASSISTANT_CONVERSIONS !== "off";
}

async function aiReady(rows: readonly Candidate[]): Promise<Candidate[]> {
  if (!rows.some((row) => row.with_ai)) return [...rows];
  if (await isAIEnabled()) return [...rows];

  // Without AI, only the conversions that need none go ahead.
  return rows.filter((row) => !row.with_ai);
}

export async function sweepRecipeConversions(max = MAX_PER_SWEEP): Promise<ConversionSweepResult> {
  if (!enabled()) return { converted: 0, switched: 0, failed: 0 };
  const result: ConversionSweepResult = { converted: 0, switched: 0, failed: 0 };
  const { rows } = await db.execute<Candidate>(candidates(sql`true`, max));
  const ready = await aiReady(rows);

  for (let i = 0; i < ready.length; i += PARALLEL) {
    const outcomes = await Promise.all(ready.slice(i, i + PARALLEL).map(convertOne));

    for (const outcome of outcomes) {
      if (outcome === "converted") result.converted++;
      else if (outcome === "switched") result.switched++;
      else if (outcome === "failed") result.failed++;
    }
  }

  return result;
}

/**
 * Converts a just-created recipe before its enrichment is enrolled, so Step Ingredients and the
 * rest are worked out on the lines members will read. Never throws: a failure, or a bulk import
 * that has more conversions running than the sweep would, is left to the next sweep.
 */
export async function convertBeforeEnrichment(recipeId: string): Promise<void> {
  if (!enabled() || inFlight.has(recipeId) || inFlight.size >= PARALLEL) return;
  try {
    const { rows } = await db.execute<Candidate>(candidates(sql`r."id" = ${recipeId}`, 1));
    const [candidate] = await aiReady(rows);

    if (candidate) await convertOne(candidate);
  } catch (err) {
    aiLogger.warn({ err, recipeId }, "Converting a new recipe failed; the sweep retries");
  }
}
