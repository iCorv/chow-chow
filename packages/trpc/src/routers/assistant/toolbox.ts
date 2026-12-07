/**
 * The Assistant's tools for one signed-in member. Each one reads through the same
 * household-scoped, permission-checked repositories the Library, the Pantry and the
 * recipe page use, so the Assistant can never see more than the member can.
 */
import type {
  AssistantToolbox,
  RecipeDetail,
  RecipeHit,
  RecipeSearchInput,
} from "@norish/shared-server/assistant/types";
import type { RecipeDashboardDTO } from "@norish/shared/contracts";
import {
  listLibrary,
  listLibraryDiscover,
  listLibrarySuggestions,
} from "@norish/db/repositories/library";
import { listPantryIngredientsByHousehold } from "@norish/db/repositories/pantry";
import { addAssistantMemory, deleteAssistantMemory } from "@norish/shared-server/assistant/memory";
import { lineReadingsOf } from "@norish/shared-server/ingredients/line-readings";
import { readRecipeNutrition } from "@norish/shared-server/ingredients/nutrition/recipe-nutrition";

import { findRecipeForViewer } from "../recipes/helpers";

const DEFAULT_LIMIT = 15;
/** How many candidates without stated calories may be worked out per search. */
const MAX_WORKED_OUT = 15;
const DESCRIPTION_LENGTH = 160;

interface Member {
  userId: string;
  householdId: string;
}

function hitOf(recipe: RecipeDashboardDTO, calories: number | null): RecipeHit {
  return {
    id: recipe.id,
    name: recipe.name,
    description: recipe.description ? recipe.description.slice(0, DESCRIPTION_LENGTH) : null,
    totalMinutes: recipe.totalMinutes ?? null,
    caloriesPerServing: calories,
    tags: recipe.tags.map((tag) => tag.name),
    categories: recipe.categories,
  };
}

/** Calories per serving as the recipe page shows them: stated, else worked out. */
async function caloriesOf(member: Member, recipeId: string): Promise<number | null> {
  const recipe = await findRecipeForViewer(member, recipeId);

  if (!recipe) return null;
  const answer = await readRecipeNutrition(recipe, { householdId: member.householdId });
  const calories = answer.perServing?.calories;

  return typeof calories === "number" ? Math.round(calories) : null;
}

export function assistantToolbox(member: Member): AssistantToolbox {
  return {
    async searchRecipes(input: RecipeSearchInput) {
      const limit = Math.min(input.limit ?? DEFAULT_LIMIT, 25);
      const ingredientIds: string[] = [];
      const unknownIngredients: string[] = [];

      for (const name of input.ingredients ?? []) {
        const found = await listLibrarySuggestions(member, name);
        const food = found.ingredients[0];

        if (food) ingredientIds.push(food.id);
        else unknownIngredients.push(name);
      }

      // Every food asked for is unknown: there is nothing to narrow by, so say so.
      if (input.ingredients?.length && ingredientIds.length === 0 && !input.text) {
        return { recipes: [], unknownIngredients, droppedUnknownCalories: 0 };
      }

      const { items } = await listLibrary(member, {
        limit: input.maxCalories ? 60 : limit,
        offset: 0,
        search: input.text?.trim() || undefined,
        searchFields: ["title", "description", "ingredients", "tags"],
        tags: input.tags,
        ingredientIds: ingredientIds.length ? ingredientIds : undefined,
        filterMode: input.ingredientMode === "all" ? "AND" : "OR",
        categories: input.categories,
        maxCookingTime: input.maxMinutes,
        pantryOnly: input.pantryOnly,
        lineReadings: input.pantryOnly
          ? await lineReadingsOf(member.householdId, { of: "visible" })
          : undefined,
        type: "recipes",
      });
      const recipes = items.flatMap((item) => (item.kind === "recipe" ? [item.recipe] : []));

      if (!input.maxCalories) {
        return {
          recipes: recipes.slice(0, limit).map((r) => hitOf(r, r.calories ?? null)),
          unknownIngredients,
          droppedUnknownCalories: 0,
        };
      }

      const hits: RecipeHit[] = [];
      let workedOut = 0;
      let droppedUnknownCalories = 0;

      for (const recipe of recipes) {
        if (hits.length >= limit) break;
        let calories = recipe.calories ?? null;

        if (calories === null && workedOut < MAX_WORKED_OUT) {
          workedOut++;
          calories = await caloriesOf(member, recipe.id);
        }
        if (calories === null) droppedUnknownCalories++;
        else if (calories <= input.maxCalories) hits.push(hitOf(recipe, calories));
      }

      return { recipes: hits, unknownIngredients, droppedUnknownCalories };
    },

    async getRecipe(id: string): Promise<RecipeDetail | null> {
      const recipe = await findRecipeForViewer(member, id).catch(() => null);

      if (!recipe) return null;
      const nutrition = await readRecipeNutrition(recipe, { householdId: member.householdId });
      const calories = nutrition.perServing?.calories;

      return {
        id: recipe.id,
        name: recipe.name,
        description: recipe.description ?? null,
        totalMinutes: recipe.totalMinutes ?? null,
        caloriesPerServing: typeof calories === "number" ? Math.round(calories) : null,
        tags: recipe.tags.map((tag) => tag.name),
        categories: recipe.categories,
        servings: recipe.servings ?? 1,
        ingredients: recipe.recipeIngredients
          .slice(0, 40)
          .map((line) =>
            [line.amount ?? "", line.unit ?? "", line.ingredientName].filter(Boolean).join(" ")
          ),
        stepCount: recipe.steps.length,
      };
    },

    async listPantry() {
      return (await listPantryIngredientsByHousehold(member.householdId)).map((item) => item.name);
    },

    async listVocabulary() {
      const discover = await listLibraryDiscover(member);

      return { tags: discover.tags, categories: discover.categories.map((c) => c.name) };
    },

    async remember(text: string) {
      return addAssistantMemory(member.householdId, member.userId, text);
    },

    async forget(id: string) {
      return deleteAssistantMemory(member.householdId, id);
    },
  };
}
