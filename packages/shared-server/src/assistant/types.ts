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

export const PLAN_SLOTS = ["Breakfast", "Lunch", "Dinner", "Snack"] as const;
export type PlanSlot = (typeof PLAN_SLOTS)[number];

/** One entry of the household's own meal plan: a recipe or a note. */
export interface PlannedEntry {
  id: string;
  date: string;
  slot: PlanSlot;
  recipeId: string | null;
  /** The recipe's name, or the note's text. */
  title: string;
  isNote: boolean;
}

export interface PantryFood {
  id: string;
  name: string;
}

export interface ShoppingLine {
  id: string;
  /** As the list shows it: amount, unit and name. */
  text: string;
  done: boolean;
  /** The recipe the line came from, if any. */
  recipe: string | null;
}

/** Where the Assistant may change something on the member's behalf. */
export type AssistantArea = "plan" | "pantry" | "shopping";

export type AssistantChangeAction =
  "planned" | "moved" | "added" | "edited" | "checked" | "unchecked";

/** One change the Assistant made in a turn, shown to the member under the answer. */
export interface AssistantChange {
  area: AssistantArea;
  action: AssistantChangeAction;
  /** The entry, food or line it concerns, as the member reads it. */
  text: string;
}

/**
 * One removal the Assistant proposes. Nothing is removed in the turn: the member confirms
 * it with a tap, which sends it back with the version it was proposed at.
 */
export interface AssistantRemoval {
  area: AssistantArea;
  id: string;
  /** Of a plan entry or a shopping line; a pantry food has none. */
  version: number | null;
  label: string;
}

/** A tool's answer: what it did, or why not, in words the model can relay. */
export type ActionResult<T = Record<string, unknown>> =
  ({ ok: true } & T) | { ok: false; error: string };

export interface AssistantToolbox {
  searchRecipes(input: RecipeSearchInput): Promise<RecipeSearchResult>;
  getRecipe(id: string): Promise<RecipeDetail | null>;
  listVocabulary(): Promise<{ tags: string[]; categories: string[] }>;
  remember(text: string): Promise<{ id: string; text: string } | null>;
  forget(id: string): Promise<boolean>;

  listMealPlan(from: string, to: string): Promise<PlannedEntry[]>;
  planMeal(entry: {
    date: string;
    slot: PlanSlot;
    recipeId?: string;
    note?: string;
  }): Promise<ActionResult<{ entry: PlannedEntry }>>;
  movePlannedMeal(change: {
    id: string;
    date?: string;
    slot?: PlanSlot;
  }): Promise<ActionResult<{ entry: PlannedEntry }>>;

  listPantry(): Promise<PantryFood[]>;
  addToPantry(names: readonly string[]): Promise<{ added: string[]; failed: string[] }>;

  listShoppingList(): Promise<ShoppingLine[]>;
  addToShoppingList(
    items: ReadonlyArray<{ name: string; amount?: number | null; unit?: string | null }>
  ): Promise<ActionResult<{ added: string[] }>>;
  /** The recipe's foods at `servings`, leaving out those the pantry holds unless asked. */
  /**
   * Several recipes' ingredients at once: each food once, in the member's measurement system,
   * rounded up to what a shop sells, and folded into a line already on the list.
   */
  addRecipesToShoppingList(input: {
    recipes: ReadonlyArray<{ recipeId: string; servings?: number }>;
    includePantryFoods?: boolean;
  }): Promise<
    ActionResult<{
      recipes: string[];
      added: string[];
      merged: string[];
      inPantry: string[];
      notFound?: string[];
    }>
  >;
  editShoppingLine(id: string, text: string): Promise<ActionResult<{ line: string }>>;
  setShoppingLinesDone(
    ids: readonly string[],
    done: boolean
  ): Promise<ActionResult<{ lines: string[] }>>;

  /** The removals the ids name, checked against the household; unknown ids are left out. */
  proposeRemovals(area: AssistantArea, ids: readonly string[]): Promise<AssistantRemoval[]>;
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
  changes: AssistantChange[];
  removals: AssistantRemoval[];
}
