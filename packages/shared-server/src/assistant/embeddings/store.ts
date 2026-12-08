/**
 * The Assistant's recipe vectors. pgvector is optional: on a database without it the
 * store is simply absent and the Assistant searches by words alone. The table is made
 * here, at first use, rather than by a migration, so moving the database to an image
 * with pgvector later turns embeddings on without any migration to replay.
 */
import { sql } from "drizzle-orm";

import { db } from "@norish/db";

import { aiLogger } from "../../logger";
import { EMBEDDING_DIMENSIONS } from "./config";

let ready: Promise<boolean> | null = null;

/** Whether the vector store exists, creating it on first call where pgvector is installed. */
export function embeddingStoreReady(): Promise<boolean> {
  ready ??= createStore();

  return ready;
}

async function createStore(): Promise<boolean> {
  try {
    const { rows } = await db.execute<{ available: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') AS available`
    );

    if (!rows[0]?.available) {
      aiLogger.info("pgvector is not installed: the Assistant searches by words alone");

      return false;
    }

    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);
    await db.execute(
      sql.raw(`CREATE TABLE IF NOT EXISTS "assistant_recipe_embeddings" (
        "recipe_id" uuid PRIMARY KEY REFERENCES "recipes"("id") ON DELETE CASCADE,
        "model" text NOT NULL,
        "source_hash" text NOT NULL,
        "embedding" vector(${EMBEDDING_DIMENSIONS}) NOT NULL,
        "embedded_at" timestamp with time zone NOT NULL
      )`)
    );
    // Which profile the vector includes: a new profile means a new vector.
    await db.execute(
      sql`ALTER TABLE "assistant_recipe_embeddings" ADD COLUMN IF NOT EXISTS "profile_hash" text`
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS "idx_assistant_recipe_embeddings_hnsw"
        ON "assistant_recipe_embeddings" USING hnsw ("embedding" vector_cosine_ops)`
    );

    return true;
  } catch (err) {
    aiLogger.error({ err }, "Could not set up the Assistant's vector store");

    return false;
  }
}

/** pgvector's text form of a vector. */
export function vectorLiteral(values: readonly number[]): string {
  return `[${values.join(",")}]`;
}
