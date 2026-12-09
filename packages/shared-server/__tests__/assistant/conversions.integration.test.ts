// @vitest-environment node
/**
 * Recipes converted to their owner's measurement system in the background, against a real
 * database: once per recipe, and never against a member who switched one back.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getRecipeFull, setActiveSystemForRecipe } from "@norish/db";
import {
  createTestRecipe,
  createTestRecipeIngredients,
  getTestDb,
  mintTestFood,
  testHouseholdOf,
} from "@norish/db/__tests__/helpers/db-test-helpers";
import { RepositoryTestBase } from "@norish/db/__tests__/helpers/repository-test-base";
import { recipes, users } from "@norish/db/schema";

import {
  convertBeforeEnrichment,
  sweepRecipeConversions,
} from "../../src/assistant/measurements/sweeper";
import { runAssistantMigrations } from "../../src/assistant/migrate";

describe("recipe measurement conversions", () => {
  const testBase = new RepositoryTestBase("test_assistant_conversions");
  let ownerId: string;

  const usRecipe = async (name: string) => {
    const recipe = await createTestRecipe(ownerId, { name });
    const { ingredientId } = await mintTestFood(testHouseholdOf(ownerId), "potatoes");

    await createTestRecipeIngredients(recipe.id, ingredientId, "us", {
      name: "potatoes",
      amount: "2",
      unit: "pound",
    });
    await getTestDb().update(recipes).set({ systemUsed: "us" }).where(eq(recipes.id, recipe.id));

    return recipe;
  };

  const prefer = (measurementSystem: string) =>
    getTestDb()
      .update(users)
      .set({ preferences: { measurementSystem } })
      .where(eq(users.id, ownerId));

  beforeAll(async () => {
    await testBase.setup();
    await runAssistantMigrations();
  });

  beforeEach(async () => {
    const [user] = await testBase.beforeEachTest();

    ownerId = user.id;
  });

  afterAll(async () => {
    await testBase.teardown();
  });

  it("converts to the owner's system once, and leaves a recipe switched back alone", async () => {
    await prefer("metric");
    const recipe = await usRecipe("Stew");

    expect(await sweepRecipeConversions()).toEqual({ converted: 1, switched: 0, failed: 0 });
    const converted = (await getRecipeFull(recipe.id))!;
    const metric = converted.recipeIngredients.filter((line) => line.systemUsed === "metric");

    expect(converted.systemUsed).toBe("metric");
    expect(converted.originalSystem).toBe("us");
    expect(metric).toHaveLength(1);
    expect(metric[0]!.unit).not.toBe("pound");

    // The member switches back to the original: the sweep does not switch it again.
    await setActiveSystemForRecipe(recipe.id, "us");
    expect(await sweepRecipeConversions()).toEqual({ converted: 0, switched: 0, failed: 0 });
    expect((await getRecipeFull(recipe.id))!.systemUsed).toBe("us");
  });

  it("converts a new recipe before its enrichment, and nothing while the owner chose off", async () => {
    const off = await usRecipe("Soup");

    await convertBeforeEnrichment(off.id);
    expect((await getRecipeFull(off.id))!.systemUsed).toBe("us");

    await prefer("metric");
    await convertBeforeEnrichment(off.id);
    expect((await getRecipeFull(off.id))!.systemUsed).toBe("metric");
  });
});
