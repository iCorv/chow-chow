// @vitest-environment node
/**
 * The Assistant's recipe vectors against a real database. On plain Postgres the store
 * stays absent and every call is a no-op; with TEST_POSTGRES_IMAGE set to a pgvector
 * image the sweeper fills and refreshes it. The embedding model is a fake: one
 * dimension per word, so vectors that share words lie near.
 */
import { MockEmbeddingModelV4 } from "ai/test";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestRecipe,
  createTestRecipeStep,
  getTestDb,
  insertTestRecipeLine,
} from "@norish/db/__tests__/helpers/db-test-helpers";
import { RepositoryTestBase } from "@norish/db/__tests__/helpers/repository-test-base";
import { recipes } from "@norish/db/schema";

import { EMBEDDING_DIMENSIONS, embeddingSetup } from "../../src/assistant/embeddings/config";
import { nearestRecipeIds } from "../../src/assistant/embeddings/search";
import { embeddingStoreReady } from "../../src/assistant/embeddings/store";
import { sweepRecipeEmbeddings } from "../../src/assistant/embeddings/sweeper";
import { runAssistantMigrations } from "../../src/assistant/migrate";

vi.mock("../../src/assistant/embeddings/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/assistant/embeddings/config")>()),
  embeddingSetup: vi.fn(),
}));

function wordVector(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);

  for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
    let hash = 0;

    for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % EMBEDDING_DIMENSIONS;
    vector[hash]! += 1;
  }
  vector[0]! += 0.01;

  return vector;
}

describe("the Assistant's recipe vectors", () => {
  const testBase = new RepositoryTestBase("test_assistant_embeddings");
  const model = new MockEmbeddingModelV4({
    doEmbed: async ({ values }) => ({ embeddings: values.map(wordVector), warnings: [] }),
  });
  let ownerId: string;
  let available = false;

  beforeAll(async () => {
    await testBase.setup();
    await runAssistantMigrations();
    vi.mocked(embeddingSetup).mockResolvedValue({ model, modelId: "fake-words" });
    available = await embeddingStoreReady();
  });

  beforeEach(async () => {
    const [user] = await testBase.beforeEachTest();

    ownerId = user.id;
    await sweepRecipeEmbeddings();
    model.doEmbedCalls.length = 0;
  });

  afterAll(async () => {
    await testBase.teardown();
  });

  it("does nothing without pgvector", async (ctx) => {
    if (available) ctx.skip();

    expect(await sweepRecipeEmbeddings()).toEqual({ embedded: 0, unchanged: 0 });
    expect(await nearestRecipeIds("lemon chicken", 10)).toEqual([]);
  });

  it("embeds new recipes and finds the nearest", async (ctx) => {
    if (!available) ctx.skip();
    const lemon = await createTestRecipe(ownerId, {
      name: "Lemon chicken",
      description: "Bright roast",
    });
    const cake = await createTestRecipe(ownerId, {
      name: "Chocolate cake",
      description: "Rich dessert",
    });

    await insertTestRecipeLine({ recipeId: lemon.id, name: "lemon" });

    expect(await sweepRecipeEmbeddings()).toEqual({ embedded: 2, unchanged: 0 });
    expect((await nearestRecipeIds("lemon chicken", 10))[0]).toBe(lemon.id);
    expect((await nearestRecipeIds("chocolate dessert", 10))[0]).toBe(cake.id);
    expect(await sweepRecipeEmbeddings()).toEqual({ embedded: 0, unchanged: 0 });
  });

  it("re-embeds only when the embedded text changed", async (ctx) => {
    if (!available) ctx.skip();
    const made = await createTestRecipe(ownerId, { name: "Pea soup" });

    await sweepRecipeEmbeddings();
    model.doEmbedCalls.length = 0;

    // A step is not part of the embedded text: the vector is only re-dated.
    await createTestRecipeStep(made.id, "metric", { step: "simmer" });
    expect(await sweepRecipeEmbeddings()).toEqual({ embedded: 0, unchanged: 1 });
    expect(model.doEmbedCalls).toHaveLength(0);

    await getTestDb()
      .update(recipes)
      .set({ name: "Minted pea soup" })
      .where(eq(recipes.id, made.id));
    expect(await sweepRecipeEmbeddings()).toEqual({ embedded: 1, unchanged: 0 });
    expect((await nearestRecipeIds("minted", 5))[0]).toBe(made.id);
  });

  it("embeds a recipe again once it has a profile, which then finds it", async (ctx) => {
    if (!available) ctx.skip();
    const made = await createTestRecipe(ownerId, { name: "Bean pot" });

    await sweepRecipeEmbeddings();
    expect(await sweepRecipeEmbeddings()).toEqual({ embedded: 0, unchanged: 0 });

    await getTestDb().execute(sql`
      INSERT INTO assistant_recipe_profiles (recipe_id, profile, text, source_hash, model, profiled_at)
      VALUES (${made.id}, '{}'::jsonb, 'main · hearty · easy — A cosy winter supper.', 'h1', 'fake', now())
    `);
    expect(await sweepRecipeEmbeddings()).toEqual({ embedded: 1, unchanged: 0 });
    expect((await nearestRecipeIds("cosy winter supper", 5))[0]).toBe(made.id);
    expect(await sweepRecipeEmbeddings()).toEqual({ embedded: 0, unchanged: 0 });
  });

  it("drops a deleted recipe's vector", async (ctx) => {
    if (!available) ctx.skip();
    const made = await createTestRecipe(ownerId, { name: "Gone" });

    await sweepRecipeEmbeddings();
    await getTestDb().delete(recipes).where(eq(recipes.id, made.id));

    const { rows } = await getTestDb().execute(
      sql`SELECT 1 FROM assistant_recipe_embeddings WHERE recipe_id = ${made.id}`
    );

    expect(rows).toHaveLength(0);
  });
});
