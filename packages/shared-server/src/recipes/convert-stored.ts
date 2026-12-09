/**
 * A stored recipe converted to another measurement system and written back: the conversion the
 * recipe page asks for, and the one the Assistant runs after an import and over the backlog.
 * Every conversion starts from the original lines, never from a copy of them; a copy already
 * there is switched to without converting again, unless AI is asked for and none exists.
 */
import type { FullRecipeDTO, MeasurementSystem } from "@norish/shared/contracts";
import { setActiveSystemForRecipe, writeConvertedCopy } from "@norish/db";

import { lineHousehold, withResolvedIngredients } from "../ingredients/recipe-lines";
import { writeResolved } from "../ingredients/resolver";
import { convertRecipeMeasurements } from "./measurement-conversion";

/**
 * Writes run a few at a time. Each holds a pooled connection for its transaction and needs
 * another for reads outside it, so as many concurrent writes as the pool has connections wait
 * on each other for good; the model requests before them run as wide as the caller likes.
 */
const MAX_CONCURRENT_WRITES = 2;
let writing = 0;
const waiting: Array<() => void> = [];

async function fewWritesAtATime<T>(write: () => Promise<T>): Promise<T> {
  // A finishing write hands its slot straight to the next waiting one.
  if (writing >= MAX_CONCURRENT_WRITES) await new Promise<void>((resolve) => waiting.push(resolve));
  else writing++;
  try {
    return await write();
  } finally {
    const next = waiting.shift();

    if (next) next();
    else writing--;
  }
}

export type StoredConversionOutcome =
  /** A new copy was written and is now the recipe's active system. */
  | { status: "converted" }
  /** A copy (or the original) was already there and is now active. */
  | { status: "switched" }
  /** The recipe changed meanwhile; nothing was written. */
  | { status: "stale" };

export class ConversionInputError extends Error {}

export interface StoredConversionRequest {
  recipe: FullRecipeDTO;
  target: MeasurementSystem;
  withAI: boolean;
  /** The version the conversion is valid for; the recipe's own when left out. */
  version?: number;
  /** Whose lines these are, for resolving the converted lines' foods. */
  userId: string;
  /** The household whose catalogue reads densities for a conversion without AI. */
  householdId: string;
}

export async function convertStoredRecipe(
  request: StoredConversionRequest
): Promise<StoredConversionOutcome> {
  const { recipe, target, withAI, userId, householdId } = request;
  const version = request.version ?? recipe.version;
  const original = recipe.originalSystem ?? recipe.systemUsed;
  const hasCopy = recipe.recipeIngredients.some((line) => line.systemUsed === target);

  if (recipe.recipeIngredients.length === 0) {
    throw new ConversionInputError("Recipe has no ingredients to convert");
  }

  // The original is only ever switched back to, and without AI a copy already there is kept.
  if (target === original || (hasCopy && !withAI)) {
    const result = await setActiveSystemForRecipe(recipe.id, target, version);

    return result.stale ? { status: "stale" } : { status: "switched" };
  }

  const source = {
    ...recipe,
    systemUsed: original,
    recipeIngredients: recipe.recipeIngredients.filter((line) => line.systemUsed === original),
    steps: recipe.steps.filter((step) => step.systemUsed === original),
  };

  // Lines stored under another system than the recipe says would leave nothing to convert,
  // and writing nothing would delete them.
  if (source.recipeIngredients.length === 0) {
    throw new ConversionInputError("Recipe has no ingredients in its original system");
  }

  const converted = await (withAI
    ? import("../ai/enrichment/unit-converter").then(({ convertRecipeDataWithAI }) =>
        convertRecipeDataWithAI(source, target)
      )
    : convertRecipeMeasurements(source, target, { householdId }));

  // The model rewrites a step's text only: its images and Step Ingredients stay with its place.
  const sourceSteps = new Map(source.steps.map((step) => [step.order, step]));
  const steps = converted.steps.map((step) => {
    const from = sourceSteps.get(step.order);

    return {
      images: from?.images.map(({ image, order }) => ({ image, order })) ?? [],
      stepIngredients: from?.stepIngredients ?? [],
      ...step,
      recipeId: recipe.id,
      systemUsed: target,
    };
  });
  const ingredients = converted.ingredients.map((line) => ({
    ...line,
    recipeId: recipe.id,
    systemUsed: target,
  }));

  const result = await fewWritesAtATime(() =>
    writeResolved(
      async () =>
        withResolvedIngredients(
          { recipeIngredients: ingredients },
          { userId, householdId: await lineHousehold(userId, recipe.id) }
        ),
      (resolved) =>
        writeConvertedCopy(
          recipe.id,
          { from: original, to: target },
          version,
          steps,
          resolved.recipeIngredients,
          resolved.ingredientResolutions
        )
    )
  );

  return result.stale ? { status: "stale" } : { status: "converted" };
}
