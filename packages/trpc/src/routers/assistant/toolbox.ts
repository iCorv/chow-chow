/**
 * The Assistant's tools for one signed-in member. Each one reads through the same
 * household-scoped, permission-checked repositories the Library, the Pantry and the
 * recipe page use, so the Assistant can never see more than the member can.
 */
import type { LibraryListItem } from "@norish/db/repositories/library";
import type {
  AssistantToolbox,
  RecipeDetail,
  RecipeHit,
  RecipeSearchInput,
} from "@norish/shared-server/assistant/types";
import type { RecipeDashboardDTO } from "@norish/shared/contracts";
import type { SearchField } from "@norish/shared/contracts/store-types";
import {
  listLibrary,
  listLibraryDiscover,
  listLibrarySuggestions,
} from "@norish/db/repositories/library";
import { nearestRecipeIds } from "@norish/shared-server/assistant/embeddings/search";
import { addAssistantMemory, deleteAssistantMemory } from "@norish/shared-server/assistant/memory";
import { profileFilterSql } from "@norish/shared-server/assistant/profiles/filter";
import { profileLinesOf } from "@norish/shared-server/assistant/profiles/store";
import {
  fuseRankings,
  plausibleCalories,
  searchWords,
} from "@norish/shared-server/assistant/ranking";
import { resolveTags } from "@norish/shared-server/assistant/tags/concepts";
import { lineReadingsOf } from "@norish/shared-server/ingredients/line-readings";
import { readRecipeNutrition } from "@norish/shared-server/ingredients/nutrition/recipe-nutrition";

import type { AuthedProcedureContext } from "../../middleware";
import type { MemberActions } from "./actions";
import { findRecipeForViewer } from "../recipes/helpers";
import { memberActions } from "./actions";

/** Compact cards per search: enough for the model to choose well, not to drown in. */
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 40;
const CARD_TAGS = 6;
/** How many candidates without stated calories may be worked out per search. */
const MAX_WORKED_OUT = 15;
const DESCRIPTION_LENGTH = 120;
/** How many recipes each of the word and the meaning search offers to the merge. */
const POOL = 40;
/** Nearest vectors asked for before the member's filters and permissions narrow them. */
const NEAREST = 200;
/** A word match's vote against a meaning match's 1 (measured on the library, 2026-12-08). */
const WORD_WEIGHT = 0.5;

interface Member {
  userId: string;
  householdId: string;
}

interface Found {
  recipe: RecipeDashboardDTO;
  calories: number | null;
}

/** Compact cards: a recipe's profile stands in for its description where it has one. */
async function cardsOf(found: readonly Found[]): Promise<RecipeHit[]> {
  const profiles = await profileLinesOf(found.map((f) => f.recipe.id));

  return found.map(({ recipe, calories }) => {
    const profile = profiles.get(recipe.id) ?? null;

    return {
      id: recipe.id,
      name: recipe.name,
      description:
        !profile && recipe.description ? recipe.description.slice(0, DESCRIPTION_LENGTH) : null,
      totalMinutes: recipe.totalMinutes ?? null,
      caloriesPerServing: calories,
      tags: recipe.tags.slice(0, CARD_TAGS).map((tag) => tag.name),
      categories: recipe.categories,
      profile,
    };
  });
}

/** Calories per serving as the recipe page shows them: stated, else worked out. */
async function caloriesOf(member: Member, recipeId: string): Promise<number | null> {
  const recipe = await findRecipeForViewer(member, recipeId);

  if (!recipe) return null;
  const answer = await readRecipeNutrition(recipe, { householdId: member.householdId });

  return plausibleCalories(answer.perServing?.calories);
}

/** Everything the Assistant may do for this member: read the library, change their plans. */
export function assistantToolbox(ctx: AuthedProcedureContext): AssistantToolbox {
  return {
    ...recipeTools({ userId: ctx.user.id, householdId: ctx.householdId }),
    ...memberActions(ctx),
  };
}

type RecipeTools = Omit<AssistantToolbox, keyof MemberActions>;

/** The library, the vocabulary and the household memory, read as the member reads them. */
export function recipeTools(member: Member): RecipeTools {
  return {
    async searchRecipes(input: RecipeSearchInput) {
      const limit = Math.min(input.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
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
        return { recipes: [], unknownIngredients, droppedUnknownCalories: 0, unknownTags: [] };
      }

      // A tag stands for its synonyms and translations; one the library lacks is reported.
      const resolvedTags = input.tags?.length
        ? await resolveTags(input.tags)
        : { groups: [], unknown: [] };
      const profileWhere = input.profile ? profileFilterSql(input.profile) : undefined;
      const filters = {
        offset: 0,
        searchFields: ["title", "description", "ingredients", "tags"] as SearchField[],
        tagGroups: resolvedTags.groups.length ? resolvedTags.groups : undefined,
        where: profileWhere ? [profileWhere] : undefined,
        ingredientIds: ingredientIds.length ? ingredientIds : undefined,
        filterMode: input.ingredientMode === "all" ? ("AND" as const) : ("OR" as const),
        categories: input.categories,
        maxCookingTime: input.maxMinutes,
        pantryOnly: input.pantryOnly,
        lineReadings: input.pantryOnly
          ? await lineReadingsOf(member.householdId, { of: "visible" })
          : undefined,
        type: "recipes" as const,
      };
      const recipesOf = (items: LibraryListItem[]) =>
        items.flatMap((item) => (item.kind === "recipe" ? [item.recipe] : []));
      const text = input.text?.trim() ?? "";
      const words = searchWords(text);
      const pool = Math.max(input.maxCalories ? 60 : text ? POOL : limit, limit);

      // Words and meaning side by side: the words find what the question names, the
      // vectors what it means ("something cosy"), each within the member's filters.
      const nearIds = text ? await nearestRecipeIds(text, NEAREST) : [];
      const [byWords, byMeaning] = await Promise.all([
        words || !text || nearIds.length === 0
          ? listLibrary(member, { ...filters, limit: pool, search: words || undefined })
          : Promise.resolve({ items: [] }),
        nearIds.length
          ? listLibrary(member, { ...filters, limit: nearIds.length, recipeIds: nearIds })
          : Promise.resolve({ items: [] }),
      ]);
      const wordRecipes = recipesOf(byWords.items);
      const nearRank = new Map(nearIds.map((id, index) => [id, index]));
      const meaningRecipes = recipesOf(byMeaning.items)
        .sort((a, b) => nearRank.get(a.id)! - nearRank.get(b.id)!)
        .slice(0, pool);
      const byId = new Map([...wordRecipes, ...meaningRecipes].map((r) => [r.id, r]));
      // Meaning leads; a word match mostly lifts what both agree on. Natural questions
      // match words loosely ("noodles" in a lasagne's ingredients), meaning seldom does.
      const recipes = fuseRankings(
        { ids: meaningRecipes.map((r) => r.id) },
        { ids: wordRecipes.map((r) => r.id), weight: WORD_WEIGHT }
      ).map((id) => byId.get(id)!);

      if (!input.maxCalories) {
        return {
          recipes: await cardsOf(
            recipes
              .slice(0, limit)
              .map((recipe) => ({ recipe, calories: plausibleCalories(recipe.calories) }))
          ),
          unknownIngredients,
          droppedUnknownCalories: 0,
          unknownTags: resolvedTags.unknown,
        };
      }

      const hits: Found[] = [];
      let workedOut = 0;
      let droppedUnknownCalories = 0;

      for (const recipe of recipes) {
        if (hits.length >= limit) break;
        let calories = plausibleCalories(recipe.calories);

        if (calories === null && workedOut < MAX_WORKED_OUT) {
          workedOut++;
          calories = await caloriesOf(member, recipe.id);
        }
        if (calories === null) droppedUnknownCalories++;
        else if (calories <= input.maxCalories) hits.push({ recipe, calories });
      }

      return {
        recipes: await cardsOf(hits),
        unknownIngredients,
        droppedUnknownCalories,
        unknownTags: resolvedTags.unknown,
      };
    },

    async getRecipe(id: string): Promise<RecipeDetail | null> {
      const recipe = await findRecipeForViewer(member, id).catch(() => null);

      if (!recipe) return null;
      const [nutrition, profiles] = await Promise.all([
        readRecipeNutrition(recipe, { householdId: member.householdId }),
        profileLinesOf([recipe.id]),
      ]);

      return {
        id: recipe.id,
        name: recipe.name,
        description: recipe.description ?? null,
        totalMinutes: recipe.totalMinutes ?? null,
        caloriesPerServing: plausibleCalories(nutrition.perServing?.calories),
        tags: recipe.tags.map((tag) => tag.name),
        categories: recipe.categories,
        profile: profiles.get(recipe.id) ?? null,
        servings: recipe.servings ?? 1,
        // The active system's lines only: a converted recipe also stores its original ones.
        ingredients: recipe.recipeIngredients
          .filter((line) => line.systemUsed === recipe.systemUsed)
          .slice(0, 40)
          .map((line) =>
            [line.amount ?? "", line.unit ?? "", line.ingredientName].filter(Boolean).join(" ")
          ),
        stepCount: recipe.steps.filter((step) => step.systemUsed === recipe.systemUsed).length,
      };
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
