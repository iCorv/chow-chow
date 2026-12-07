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
}));

vi.mock("@norish/db/repositories/library", () => ({
  listLibrary: db.listLibrary,
  listLibraryDiscover: db.listLibraryDiscover,
  listLibrarySuggestions: db.listLibrarySuggestions,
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
    });
  });
});
