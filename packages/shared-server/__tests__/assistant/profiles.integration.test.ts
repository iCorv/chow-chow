// @vitest-environment node
/**
 * Recipe profiles and tag concepts against a real database, written by a fake model.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestRecipe,
  createTestRecipeStep,
  getTestDb,
  testHouseholdOf,
} from "@norish/db/__tests__/helpers/db-test-helpers";
import { RepositoryTestBase } from "@norish/db/__tests__/helpers/repository-test-base";
import { listLibrary } from "@norish/db/repositories/library";
import { recipes, recipeTags, tags } from "@norish/db/schema";
import { entryFold } from "@norish/shared/lib/fold-name";

import { backgroundModel } from "../../src/assistant/background-model";
import { runAssistantMigrations } from "../../src/assistant/migrate";
import { profileFilterSql } from "../../src/assistant/profiles/filter";
import { profileLinesOf } from "../../src/assistant/profiles/store";
import { sweepRecipeProfiles } from "../../src/assistant/profiles/sweeper";
import { resolveTags, sweepTagConcepts } from "../../src/assistant/tags/concepts";
import { fakeJsonModel } from "./fake-model";

vi.mock("../../src/assistant/background-model", () => ({ backgroundModel: vi.fn() }));

/** Profiles every recipe of the prompt except those titled "Skip…". */
const profileModel = fakeJsonModel((text) => ({
  profiles: [...text.matchAll(/## Recipe (\d+)\nTitle: (.*)/g)]
    .filter((m) => !m[2]!.startsWith("Skip"))
    .map((m) => ({
      recipe: Number(m[1]),
      course: "main",
      heaviness: /salad/i.test(m[2]!) ? "light" : "hearty",
      effort: "easy",
      served: "either",
      seasons: ["all year"],
      occasions: [],
      suits: [],
      makeAhead: false,
      usesUp: [],
      summary: `About ${m[2]}.`,
      checks: {
        lowGluten: { verdict: /stew/i.test(m[2]!) ? "no" : "fits", swap: "" },
        garlicOil: { verdict: "adaptable", swap: "garlic oil" },
        withoutOnion: { verdict: /salad/i.test(m[2]!) ? "fits" : "no", swap: "" },
      },
    })),
}));

const CONCEPTS: Record<string, string> = {
  Abendessen: "dinner",
  Dinner: "dinner",
  vegetarisch: "vegetarian",
};
const conceptModel = fakeJsonModel((text) => ({
  concepts: text
    .split("New tags:\n")[1]!
    .split("\n")
    .filter(Boolean)
    .map((tag) => ({ tag, concept: CONCEPTS[tag] ?? tag })),
}));

describe("recipe profiles", () => {
  const testBase = new RepositoryTestBase("test_assistant_profiles");
  let ownerId: string;

  beforeAll(async () => {
    await testBase.setup();
    await runAssistantMigrations();
  });

  beforeEach(async () => {
    const [user] = await testBase.beforeEachTest();

    ownerId = user.id;
    profileModel.doGenerateCalls.length = 0;
    vi.mocked(backgroundModel).mockResolvedValue({
      model: profileModel,
      modelId: "fake",
      config: { timeoutMs: 5000 } as never,
    });
    await sweepRecipeProfiles();
  });

  afterAll(async () => {
    await testBase.teardown();
  });

  it("profiles new recipes, and again only when their text changes", async () => {
    const salad = await createTestRecipe(ownerId, { name: "Summer salad" });

    expect(await sweepRecipeProfiles()).toEqual({ profiled: 1, unchanged: 0, failed: 0 });
    expect((await profileLinesOf([salad.id])).get(salad.id)).toBe(
      "main · light · easy · low-gluten ✓ · garlic oil instead of garlic: garlic oil · without onion ✓ — About Summer salad."
    );
    expect(await sweepRecipeProfiles()).toEqual({ profiled: 0, unchanged: 0, failed: 0 });

    await createTestRecipeStep(salad.id, "metric", { step: "Dress at the table." });
    expect(await sweepRecipeProfiles()).toEqual({ profiled: 1, unchanged: 0, failed: 0 });

    // Several recipes, one request.
    const calls = profileModel.doGenerateCalls.length;

    await createTestRecipe(ownerId, { name: "Stew" });
    await createTestRecipe(ownerId, { name: "Pie" });
    expect(await sweepRecipeProfiles()).toEqual({ profiled: 2, unchanged: 0, failed: 0 });
    expect(profileModel.doGenerateCalls.length).toBe(calls + 1);
  });

  it("filters the Library on profiles, leaving out recipes without one", async () => {
    await createTestRecipe(ownerId, { name: "Green salad" });
    await createTestRecipe(ownerId, { name: "Beef stew" });
    await sweepRecipeProfiles();
    await createTestRecipe(ownerId, { name: "Unprofiled salad" });
    const names = async (filter: Parameters<typeof profileFilterSql>[0]) =>
      (
        await listLibrary(
          { userId: ownerId, householdId: testHouseholdOf(ownerId) },
          { limit: 50, type: "recipes", sortMode: "titleAsc", where: [profileFilterSql(filter)!] }
        )
      ).items.flatMap((item) => (item.kind === "recipe" ? [item.recipe.name] : []));

    expect(await names({ heaviness: ["light", "medium"] })).toEqual(["Green salad"]);
    expect(await names({ heaviness: ["hearty"], course: ["main"] })).toEqual(
      expect.arrayContaining(["Beef stew"])
    );
    expect(await names({ heaviness: ["hearty"] })).not.toContain("Green salad");
    expect(await names({ served: "warm" })).toEqual(
      expect.arrayContaining(["Beef stew", "Green salad"])
    );
    expect(await names({ makeAhead: true })).toEqual([]);
    expect(await names({ workable: ["lowGluten", "withoutOnion"] })).toEqual(["Green salad"]);
    expect(await names({ workable: ["garlicOil"] })).toEqual(
      expect.arrayContaining(["Beef stew", "Green salad"])
    );
    expect(await names({ workable: ["lowGluten"] })).not.toContain("Beef stew");
    expect(await names({ occasion: "guests" })).toEqual([]);
    expect(profileFilterSql({})).toBeUndefined();
  });

  it("leaves a recipe the model skipped alone for a while", async () => {
    await createTestRecipe(ownerId, { name: "Skip me" });

    expect(await sweepRecipeProfiles()).toEqual({ profiled: 0, unchanged: 0, failed: 1 });
    expect(await sweepRecipeProfiles()).toEqual({ profiled: 0, unchanged: 0, failed: 0 });
  });

  it("goes with its recipe", async () => {
    const made = await createTestRecipe(ownerId, { name: "Gone" });

    await sweepRecipeProfiles();
    await getTestDb().delete(recipes).where(eq(recipes.id, made.id));

    expect((await profileLinesOf([made.id])).size).toBe(0);
  });

  it("does nothing while AI is off", async () => {
    vi.mocked(backgroundModel).mockResolvedValue(null);
    await createTestRecipe(ownerId, { name: "Unseen" });

    expect(await sweepRecipeProfiles()).toEqual({ profiled: 0, unchanged: 0, failed: 0 });
  });

  it("gives tags concepts, so a tag finds its translations and synonyms", async () => {
    vi.mocked(backgroundModel).mockResolvedValue({
      model: conceptModel,
      modelId: "fake",
      config: { timeoutMs: 5000 } as never,
    });
    const made = await createTestRecipe(ownerId, { name: "Tagged" });
    const db = getTestDb();

    for (const name of ["Abendessen", "Dinner", "vegetarisch"]) {
      const [tag] = await db
        .insert(tags)
        .values({ householdId: testHouseholdOf(ownerId), name, nameFold: entryFold(name) })
        .returning();

      await db.insert(recipeTags).values({ recipeId: made.id, tagId: tag!.id });
    }

    // A duplicate name kept apart under a fold of its own still gets its concept.
    const [kept] = await db
      .insert(tags)
      .values({ householdId: testHouseholdOf(ownerId), name: "Dinner", nameFold: "kept-apart-1" })
      .returning();

    await db.insert(recipeTags).values({ recipeId: made.id, tagId: kept!.id });

    expect(await sweepTagConcepts()).toBe(4);
    expect(await sweepTagConcepts()).toBe(0);

    const dinner = [entryFold("Abendessen"), entryFold("Dinner"), "kept-apart-1"].sort();
    const resolved = await resolveTags(["abendessen", "Vegetarian", "brunch"]);

    expect(resolved.groups.map((group) => [...group].sort())).toEqual([
      dinner,
      [entryFold("vegetarisch")],
    ]);
    expect(resolved.unknown).toEqual(["brunch"]);
  });
});
