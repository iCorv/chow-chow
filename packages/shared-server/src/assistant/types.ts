/**
 * The Assistant's contract with the app. The model only ever acts through an
 * `AssistantToolbox`, which the caller builds for one signed-in member: every
 * implementation reads through the same household-scoped, permission-checked
 * functions the rest of the app uses, so the Assistant sees no more than the member.
 */
import type { ProfileFilter } from "./profiles/filter";

export interface RecipeSearchInput {
  /** Words to find in titles, descriptions, ingredients and tags. */
  text?: string;
  /** Foods the recipes should use. */
  ingredients?: string[];
  /** "all": every listed food; "any": at least one. */
  ingredientMode?: "all" | "any";
  tags?: string[];
  categories?: string[];
  maxMinutes?: number;
  /** Per serving. Recipes whose calories are unknown are left out when this is set. */
  maxCalories?: number;
  /** Only recipes the household's Pantry covers, most covered first. */
  pantryOnly?: boolean;
  /** On the recipes' profiles; recipes not profiled yet are left out while one is set. */
  profile?: ProfileFilter;
  limit?: number;
}

export interface RecipeHit {
  id: string;
  name: string;
  description: string | null;
  totalMinutes: number | null;
  caloriesPerServing: number | null;
  tags: string[];
  categories: string[];
  /** The AI-written profile line: course, heaviness, effort, occasions, … */
  profile: string | null;
}

export interface RecipeSearchResult {
  recipes: RecipeHit[];
  /** Foods asked for that the household's catalogue does not know. */
  unknownIngredients: string[];
  /** Recipes dropped by `maxCalories` because their calories are unknown. */
  droppedUnknownCalories: number;
  /** Tags asked for that match no tag of the library, under any name; left out of the search. */
  unknownTags: string[];
}

export interface RecipeDetail extends RecipeHit {
  servings: number;
  ingredients: string[];
  stepCount: number;
}

export interface AssistantToolbox {
  searchRecipes(input: RecipeSearchInput): Promise<RecipeSearchResult>;
  getRecipe(id: string): Promise<RecipeDetail | null>;
  listPantry(): Promise<string[]>;
  listVocabulary(): Promise<{ tags: string[]; categories: string[] }>;
  remember(text: string): Promise<{ id: string; text: string } | null>;
  forget(id: string): Promise<boolean>;
}

export interface AssistantHistoryMessage {
  role: "user" | "assistant";
  text: string;
}

export interface AssistantPick {
  recipeId: string;
  reason: string;
}

export interface AssistantTurnResult {
  reply: string;
  picks: AssistantPick[];
  memoryChanged: boolean;
}
