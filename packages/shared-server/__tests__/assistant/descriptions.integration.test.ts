// @vitest-environment node
/**
 * AI descriptions for recipes without one, against a real database, written by a fake model.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestRecipe,
  createTestRecipeStep,
  getTestDb,
} from "@norish/db/__tests__/helpers/db-test-helpers";
import { RepositoryTestBase } from "@norish/db/__tests__/helpers/repository-test-base";
import { recipes } from "@norish/db/schema";

import { backgroundModel } from "../../src/assistant/background-model";
import { sweepRecipeDescriptions, tidyDescription } from "../../src/assistant/descriptions/sweeper";
import { runAssistantMigrations } from "../../src/assistant/migrate";
import { fakeJsonModel } from "./fake-model";

vi.mock("../../src/assistant/background-model", () => ({ backgroundModel: vi.fn() }));

/** Describes every recipe of the prompt except those titled "Skip…". */
const model = fakeJsonModel((text) => ({
  descriptions: [...text.matchAll(/## Recipe (\d+)\nTitle: (.*)/g)]
    .filter((m) => !m[2]!.startsWith("Skip"))
    .map((m) => ({ recipe: Number(m[1]), description: `A comforting dish called ${m[2]}.` })),
}));

describe("recipe descriptions", () => {
  const testBase = new RepositoryTestBase("test_assistant_descriptions");
  let ownerId: string;

  const descriptionOf = async (id: string) =>
    (await getTestDb().select().from(recipes).where(eq(recipes.id, id)))[0]!;

  const recipeWithStep = async (name: string, description = "") => {
    const recipe = await createTestRecipe(ownerId, { name, description });

    await createTestRecipeStep(recipe.id, "metric", { step: "Cook it." });

    return recipe;
  };

  beforeAll(async () => {
    await testBase.setup();
    await runAssistantMigrations();
  });

  beforeEach(async () => {
    const [user] = await testBase.beforeEachTest();

    ownerId = user.id;
    model.doGenerateCalls.length = 0;
    vi.mocked(backgroundModel).mockResolvedValue({
      model,
      modelId: "fake",
      config: { timeoutMs: 5000 } as never,
    });
    await sweepRecipeDescriptions();
  });

  afterAll(async () => {
    await testBase.teardown();
  });

  it("fills empty descriptions once, and leaves written ones alone", async () => {
    const soup = await recipeWithStep("Pumpkin soup");
    const pie = await recipeWithStep("Apple pie", "Grandma's own words.");
    const before = await descriptionOf(soup.id);

    expect(await sweepRecipeDescriptions()).toEqual({ described: 1, failed: 0 });
    const after = await descriptionOf(soup.id);

    expect(after.description).toBe("A comforting dish called Pumpkin soup.");
    expect(after.version).toBe(before.version + 1);
    expect((await descriptionOf(pie.id)).description).toBe("Grandma's own words.");

    // Cleared by its owner: stays empty.
    await getTestDb().update(recipes).set({ description: "" }).where(eq(recipes.id, soup.id));
    expect(await sweepRecipeDescriptions()).toEqual({ described: 0, failed: 0 });
    expect(model.doGenerateCalls.length).toBe(1);
  });

  it("skips recipes with nothing to read, and backs off failures", async () => {
    await createTestRecipe(ownerId, { name: "Empty shell", description: "" });
    const skipped = await recipeWithStep("Skip me");

    expect(await sweepRecipeDescriptions()).toEqual({ described: 0, failed: 1 });
    expect(await sweepRecipeDescriptions()).toEqual({ described: 0, failed: 0 });
    expect((await descriptionOf(skipped.id)).description).toBe("");
  });

  it("tidies what the model writes", () => {
    expect(tidyDescription('  "Crisp, salty\n and quick."  ')).toBe("Crisp, salty and quick.");
    expect(tidyDescription("Too short")).toBeNull();
    const long = `${"A rich and slow braise. ".repeat(20)}`;

    expect(tidyDescription(long)!.length).toBeLessThanOrEqual(300);
    expect(tidyDescription(long)!.endsWith(".")).toBe(true);
  });
});
