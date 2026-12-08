/**
 * The recipes whose vectors lie nearest a question's. Ids only, over the whole store:
 * the caller narrows them through the member's own permission-checked Library query.
 */
import { embed } from "ai";
import { sql } from "drizzle-orm";

import { db } from "@norish/db";

import { aiLogger } from "../../logger";
import { EMBEDDING_DIMENSIONS, embeddingSetup } from "./config";
import { embeddingStoreReady, vectorLiteral } from "./store";

const QUERY_CACHE_SIZE = 200;
const queryVectors = new Map<string, number[]>();

async function queryVector(
  setup: NonNullable<Awaited<ReturnType<typeof embeddingSetup>>>,
  text: string
) {
  const key = `${setup.modelId}\n${text}`;
  const cached = queryVectors.get(key);

  if (cached) return cached;
  const { embedding } = await embed({
    model: setup.model,
    value: text,
    dimensions: EMBEDDING_DIMENSIONS,
    maxRetries: 1,
    abortSignal: AbortSignal.timeout(15_000),
  });

  if (queryVectors.size >= QUERY_CACHE_SIZE) {
    queryVectors.delete(queryVectors.keys().next().value!);
  }
  queryVectors.set(key, embedding);

  return embedding;
}

/** Up to `k` recipe ids, nearest first; none when embeddings are off or fail. */
export async function nearestRecipeIds(text: string, k: number): Promise<string[]> {
  const question = text.trim();

  if (!question || !(await embeddingStoreReady())) return [];
  const setup = await embeddingSetup();

  if (!setup) return [];

  try {
    const vector = vectorLiteral(await queryVector(setup, question));

    return await db.transaction(async (tx) => {
      // HNSW returns at most ef_search rows: widen it to the number asked for.
      await tx.execute(sql.raw(`SET LOCAL hnsw.ef_search = ${Math.max(40, Math.min(k, 1000))}`));
      const { rows } = await tx.execute<{ recipe_id: string }>(sql`
        SELECT "recipe_id" FROM "assistant_recipe_embeddings"
        WHERE "model" = ${setup.modelId}
        ORDER BY "embedding" <=> ${vector}::vector
        LIMIT ${k}
      `);

      return rows.map((row) => row.recipe_id);
    });
  } catch (err) {
    aiLogger.warn({ err }, "Assistant vector search failed; searching by words alone");

    return [];
  }
}
