// @vitest-environment node
/**
 * Fork: the stored search documents follow every write that changes what a search sees,
 * through triggers. A search reads only the stored vectors, so a missed trigger would hide
 * a recipe from search.
 */

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { SearchField } from "@norish/shared/contracts/store-types";
import { listLibrary } from "@norish/db/repositories/library";
import { listRecipes } from "@norish/db/repositories/recipes";
import {
  recipeIngredients,
  recipes,
  recipeTags,
  steps as stepsTable,
  tags,
} from "@norish/db/schema";

import { recipeSearchDocuments } from "../../../../src/search-documents/schema";
import {
  createTestRecipe,
  createTestRecipeStep,
  getTestDb,
  insertTestRecipeLine,
  testHouseholdOf,
} from "../../../helpers/db-test-helpers";
import { RepositoryTestBase } from "../../../helpers/repository-test-base";

const ALL: SearchField[] = ["title", "tags", "ingredients", "description", "steps"];

describe("stored search documents", () => {
  const testBase = new RepositoryTestBase("test_search_documents");
  let ownerId: string;

  async function found(search: string, fields: SearchField[] = ALL): Promise<string[]> {
    const result = await listRecipes(
      { userId: ownerId, householdId: testHouseholdOf(ownerId) },
      50,
      0,
      search,
      fields,
      undefined,
      "OR",
      "titleAsc"
    );

    return result.recipes.map((r) => r.name);
  }

  beforeAll(async () => {
    await testBase.setup();
  });

  beforeEach(async () => {
    const [user] = await testBase.beforeEachTest();

    ownerId = user.id;
  });

  afterAll(async () => {
    await testBase.teardown();
  });

  it("follows a recipe's title and description", async () => {
    const made = await createTestRecipe(ownerId, { name: "Quince tart", description: "flaky" });

    expect(await found("quince")).toContain("Quince tart");
    expect(await found("flaky", ["description"])).toContain("Quince tart");

    await getTestDb()
      .update(recipes)
      .set({ name: "Medlar tart", description: "crumbly" })
      .where(eq(recipes.id, made.id));

    expect(await found("quince")).not.toContain("Medlar tart");
    expect(await found("medlar")).toContain("Medlar tart");
    expect(await found("flaky", ["description"])).toEqual([]);
    expect(await found("crumbly", ["description"])).toContain("Medlar tart");
  });

  it("follows ingredient lines and steps as they are added, changed and removed", async () => {
    const made = await createTestRecipe(ownerId, { name: "Stew" });
    const line = await insertTestRecipeLine({ recipeId: made.id, name: "celeriac" });
    const step = await createTestRecipeStep(made.id, "metric", { step: "braise slowly" });

    expect(await found("celeriac", ["ingredients"])).toEqual(["Stew"]);
    expect(await found("braise", ["steps"])).toEqual(["Stew"]);

    const db = getTestDb();

    await db
      .update(recipeIngredients)
      .set({ name: "parsnip" })
      .where(eq(recipeIngredients.id, line.id));
    await db.delete(stepsTable).where(eq(stepsTable.id, step.id));

    expect(await found("celeriac", ["ingredients"])).toEqual([]);
    expect(await found("parsnip", ["ingredients"])).toEqual(["Stew"]);
    expect(await found("braise", ["steps"])).toEqual([]);
  });

  it("follows tags as they are linked, renamed and unlinked", async () => {
    const made = await createTestRecipe(ownerId, { name: "Salad" });
    const db = getTestDb();
    const [tag] = await db
      .insert(tags)
      .values({ householdId: testHouseholdOf(ownerId), name: "summery", nameFold: "summery" })
      .returning();

    await db.insert(recipeTags).values({ recipeId: made.id, tagId: tag!.id });
    expect(await found("summery", ["tags"])).toEqual(["Salad"]);

    await db.update(tags).set({ name: "wintry", nameFold: "wintry" }).where(eq(tags.id, tag!.id));
    expect(await found("summery", ["tags"])).toEqual([]);
    expect(await found("wintry", ["tags"])).toEqual(["Salad"]);

    await db.delete(recipeTags).where(eq(recipeTags.recipeId, made.id));
    expect(await found("wintry", ["tags"])).toEqual([]);
  });

  it("dates each change, so work derived from the text can find what to redo", async () => {
    const made = await createTestRecipe(ownerId, { name: "Soup" });
    const db = getTestDb();
    const refreshedAt = async () =>
      (
        await db
          .select({ at: recipeSearchDocuments.refreshedAt })
          .from(recipeSearchDocuments)
          .where(eq(recipeSearchDocuments.recipeId, made.id))
      )[0]!.at;
    const before = await refreshedAt();

    await insertTestRecipeLine({ recipeId: made.id, name: "leek" });

    expect((await refreshedAt()).getTime()).toBeGreaterThan(before.getTime());
  });

  it("narrows the Library to given recipes, its other filters still applying", async () => {
    const quick = await createTestRecipe(ownerId, { name: "Quick", totalMinutes: 10 });
    const slow = await createTestRecipe(ownerId, { name: "Slow", totalMinutes: 300 });
    await createTestRecipe(ownerId, { name: "Other", totalMinutes: 10 });
    const names = async (params: { recipeIds: string[]; maxCookingTime?: number }) =>
      (
        await listLibrary(
          { userId: ownerId, householdId: testHouseholdOf(ownerId) },
          { limit: 50, type: "recipes", sortMode: "titleAsc", ...params }
        )
      ).items.flatMap((item) => (item.kind === "recipe" ? [item.recipe.name] : []));

    expect(await names({ recipeIds: [quick.id, slow.id] })).toEqual(["Quick", "Slow"]);
    expect(await names({ recipeIds: [quick.id, slow.id], maxCookingTime: 30 })).toEqual(["Quick"]);
    expect(await names({ recipeIds: [] })).toEqual([]);
  });

  it("filters by tag groups: any tag of a group, every group", async () => {
    const db = getTestDb();
    const tagged = async (name: string, tagNames: string[]) => {
      const made = await createTestRecipe(ownerId, { name });

      for (const tagName of tagNames) {
        const [tag] = await db
          .insert(tags)
          .values({
            householdId: testHouseholdOf(ownerId),
            name: tagName,
            nameFold: tagName.toLowerCase(),
          })
          .onConflictDoNothing()
          .returning();
        const id =
          tag?.id ??
          (
            await db
              .select({ id: tags.id })
              .from(tags)
              .where(eq(tags.nameFold, tagName.toLowerCase()))
          )[0]!.id;

        await db.insert(recipeTags).values({ recipeId: made.id, tagId: id });
      }
    };

    await tagged("German", ["abendessen", "vegetarisch"]);
    await tagged("English", ["dinner"]);
    await tagged("Lunch", ["mittagessen", "vegetarisch"]);
    const names = async (tagGroups: string[][], filterMode: "AND" | "OR" = "AND") =>
      (
        await listLibrary(
          { userId: ownerId, householdId: testHouseholdOf(ownerId) },
          { limit: 50, type: "recipes", sortMode: "titleAsc", tagGroups, filterMode }
        )
      ).items.flatMap((item) => (item.kind === "recipe" ? [item.recipe.name] : []));

    expect(await names([["abendessen", "dinner"]])).toEqual(["English", "German"]);
    expect(await names([["abendessen", "dinner"], ["vegetarisch"]])).toEqual(["German"]);
    expect(await names([["abendessen", "dinner"], ["vegetarisch"]], "OR")).toEqual([
      "English",
      "German",
      "Lunch",
    ]);
  });

  it("ranks a title match above a steps match", async () => {
    await createTestRecipe(ownerId, { name: "Fennel gratin" });
    const other = await createTestRecipe(ownerId, { name: "Roast fish" });

    await createTestRecipeStep(other.id, "metric", { step: "scatter fennel seeds" });

    const result = await listRecipes(
      { userId: ownerId, householdId: testHouseholdOf(ownerId) },
      50,
      0,
      "fennel",
      ALL,
      undefined,
      "OR",
      "none"
    );

    expect(result.recipes.map((r) => r.name)).toEqual(["Fennel gratin", "Roast fish"]);
  });
});
