// @vitest-environment node
/**
 * The Assistant's recipe search: foods resolve through the household's catalogue, and a
 * calorie limit keeps only recipes known to fit, working out calories a recipe does not state.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { assistantToolbox } from "../../src/routers/assistant/toolbox";

const db = vi.hoisted(() => ({
  listLibrary: vi.fn(),
  listLibraryDiscover: vi.fn(),
  listLibrarySuggestions: vi.fn(),
  findRecipeForViewer: vi.fn(),
  readRecipeNutrition: vi.fn(),
  nearestRecipeIds: vi.fn(),
  resolveTags: vi.fn(),
  profileLinesOf: vi.fn(),
}));

vi.mock("@norish/db/repositories/library", () => ({
  listLibrary: db.listLibrary,
  listLibraryDiscover: db.listLibraryDiscover,
  listLibrarySuggestions: db.listLibrarySuggestions,
}));
vi.mock("@norish/shared-server/assistant/embeddings/search", () => ({
  nearestRecipeIds: db.nearestRecipeIds,
}));
vi.mock("@norish/shared-server/assistant/tags/concepts", () => ({
  resolveTags: db.resolveTags,
}));
vi.mock("@norish/shared-server/assistant/profiles/store", () => ({
  profileLinesOf: db.profileLinesOf,
}));
vi.mock("@norish/db/repositories/pantry", () => ({ listPantryIngredientsByHousehold: vi.fn() }));
vi.mock("@norish/shared-server/assistant/memory", () => ({
  addAssistantMemory: vi.fn(),
  deleteAssistantMemory: vi.fn(),
}));
vi.mock("@norish/shared-server/ingredients/line-readings", () => ({ lineReadingsOf: vi.fn() }));
vi.mock("@norish/shared-server/ingredients/nutrition/recipe-nutrition", () => ({
  readRecipeNutrition: db.readRecipeNutrition,
}));
vi.mock("../../src/routers/recipes/helpers", () => ({
  findRecipeForViewer: db.findRecipeForViewer,
}));

const member = { userId: "u-1", householdId: "h-1" };
const recipe = (id: string, calories: number | null) => ({
  kind: "recipe" as const,
  recipe: {
    id,
    name: id,
    description: null,
    totalMinutes: 30,
    calories,
    tags: [{ name: "salat", version: 1 }],
    categories: [],
  },
});

describe("assistantToolbox.searchRecipes", () => {
  beforeEach(() => {
    Object.values(db).forEach((fn) => fn.mockReset());
    db.nearestRecipeIds.mockResolvedValue([]);
    db.profileLinesOf.mockResolvedValue(new Map());
  });

  it("filters by a tag's synonyms and reports tags the library lacks", async () => {
    db.resolveTags.mockResolvedValue({ groups: [["abendessen", "dinner"]], unknown: ["brunch"] });
    db.listLibrary.mockResolvedValue({ items: [recipe("r-1", 300)], total: 1 });

    const result = await assistantToolbox(member).searchRecipes({ tags: ["dinner", "brunch"] });

    expect(db.resolveTags).toHaveBeenCalledWith(["dinner", "brunch"]);
    expect(db.listLibrary).toHaveBeenCalledWith(
      member,
      expect.objectContaining({ tagGroups: [["abendessen", "dinner"]] })
    );
    expect(result.unknownTags).toEqual(["brunch"]);
  });

  it("narrows by the recipes' profiles", async () => {
    db.listLibrary.mockResolvedValue({ items: [], total: 0 });

    await assistantToolbox(member).searchRecipes({ profile: { heaviness: ["light"] } });

    expect(db.listLibrary).toHaveBeenCalledWith(
      member,
      expect.objectContaining({ where: [expect.anything()] })
    );
  });

  it("gives compact cards, a profile standing in for the description", async () => {
    db.listLibrary.mockResolvedValue({
      items: [
        { kind: "recipe", recipe: { ...recipe("p", 300).recipe, description: "Long text" } },
        { kind: "recipe", recipe: { ...recipe("d", 300).recipe, description: "Long text" } },
      ],
      total: 2,
    });
    db.profileLinesOf.mockResolvedValue(new Map([["p", "main · light · easy — Fresh."]]));

    const result = await assistantToolbox(member).searchRecipes({});

    expect(result.recipes.map((r) => [r.id, r.profile, r.description])).toEqual([
      ["p", "main · light · easy — Fresh.", null],
      ["d", null, "Long text"],
    ]);
  });

  it("merges word and meaning matches, the member's filters applying to both", async () => {
    db.nearestRecipeIds.mockResolvedValue(["c", "b", "hidden"]);
    db.listLibrary.mockImplementation(async (_m: unknown, params: { recipeIds?: string[] }) =>
      params.recipeIds
        ? // "hidden" is not the member's to see: the Library query leaves it out.
          { items: [recipe("b", 400), recipe("c", 500)], total: 2 }
        : { items: [recipe("a", 300), recipe("b", 400)], total: 2 }
    );

    const result = await assistantToolbox(member).searchRecipes({
      text: "something cosy with lentils",
      maxMinutes: 40,
    });

    expect(db.nearestRecipeIds).toHaveBeenCalledWith("something cosy with lentils", 200);
    expect(db.listLibrary).toHaveBeenCalledWith(
      member,
      expect.objectContaining({ search: "cosy lentils", maxCookingTime: 40 })
    );
    expect(db.listLibrary).toHaveBeenCalledWith(
      member,
      expect.objectContaining({ recipeIds: ["c", "b", "hidden"], maxCookingTime: 40 })
    );
    expect(result.recipes.map((r) => r.id)).toEqual(["b", "c", "a"]);
  });

  it("asks only by meaning when the question names no food", async () => {
    db.nearestRecipeIds.mockResolvedValue(["m"]);
    db.listLibrary.mockResolvedValue({ items: [recipe("m", 300)], total: 1 });

    const result = await assistantToolbox(member).searchRecipes({ text: "what can I make" });

    expect(db.listLibrary).toHaveBeenCalledTimes(1);
    expect(db.listLibrary).toHaveBeenCalledWith(
      member,
      expect.objectContaining({ recipeIds: ["m"] })
    );
    expect(result.recipes.map((r) => r.id)).toEqual(["m"]);
  });

  it("searches by words alone when there are no vectors", async () => {
    db.listLibrary.mockResolvedValue({ items: [recipe("w", 300)], total: 1 });

    const result = await assistantToolbox(member).searchRecipes({ text: "lentil soup" });

    expect(db.listLibrary).toHaveBeenCalledTimes(1);
    expect(db.listLibrary).toHaveBeenCalledWith(
      member,
      expect.objectContaining({ search: "lentil soup" })
    );
    expect(result.recipes.map((r) => r.id)).toEqual(["w"]);
  });

  it("does not trust an implausible stated calorie figure", async () => {
    db.listLibrary.mockResolvedValue({ items: [recipe("whole-pot", 3200)], total: 1 });

    const result = await assistantToolbox(member).searchRecipes({});

    expect(result.recipes.map((r) => r.caloriesPerServing)).toEqual([null]);
  });

  it("narrows by the foods the catalogue knows and names the ones it does not", async () => {
    db.listLibrarySuggestions.mockImplementation(async (_m: unknown, name: string) => ({
      ingredients: name === "Spargel" ? [{ id: "food-spargel" }] : [],
    }));
    db.listLibrary.mockResolvedValue({ items: [recipe("r-1", 300)], total: 1 });

    const result = await assistantToolbox(member).searchRecipes({
      ingredients: ["Spargel", "Drachenfrucht"],
      ingredientMode: "all",
    });

    expect(db.listLibrary).toHaveBeenCalledWith(
      member,
      expect.objectContaining({
        ingredientIds: ["food-spargel"],
        filterMode: "AND",
        type: "recipes",
      })
    );
    expect(result.unknownIngredients).toEqual(["Drachenfrucht"]);
    expect(result.recipes.map((r) => r.id)).toEqual(["r-1"]);
  });

  it("keeps only recipes known to fit a calorie limit, working out unstated ones", async () => {
    db.listLibrary.mockResolvedValue({
      items: [
        recipe("light", 350),
        recipe("heavy", 900),
        recipe("unstated", null),
        recipe("unknown", null),
      ],
      total: 4,
    });
    db.findRecipeForViewer.mockImplementation(async (_m: unknown, id: string) => ({ id }));
    db.readRecipeNutrition.mockImplementation(async (r: { id: string }) =>
      r.id === "unstated" ? { perServing: { calories: 410.4 } } : { perServing: null }
    );

    const result = await assistantToolbox(member).searchRecipes({ maxCalories: 500 });

    expect(result.recipes.map((r) => [r.id, r.caloriesPerServing])).toEqual([
      ["light", 350],
      ["unstated", 410],
    ]);
    expect(result.droppedUnknownCalories).toBe(1);
  });

  it("searches nothing when none of the foods is known", async () => {
    db.listLibrarySuggestions.mockResolvedValue({ ingredients: [] });

    const result = await assistantToolbox(member).searchRecipes({ ingredients: ["Drachenfrucht"] });

    expect(db.listLibrary).not.toHaveBeenCalled();
    expect(result).toEqual({
      recipes: [],
      unknownIngredients: ["Drachenfrucht"],
      droppedUnknownCalories: 0,
      unknownTags: [],
    });
  });
});
