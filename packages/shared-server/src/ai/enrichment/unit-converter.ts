import type { FullRecipeDTO, MeasurementSystem } from "@norish/shared/contracts";
import { aiLogger } from "@norish/shared-server/logger";
import { RecipeIngredientInputSchema, StepStepSchema } from "@norish/shared/contracts/zod";
import { rangeTop } from "@norish/shared/lib/ingredient-line";

import type { ConversionOutput } from "./conversion.schema";
import { AIResponseError } from "../runtime/errors";
import { generateStructured } from "../runtime/runtime";
import { conversionSchema } from "./conversion.schema";

// Re-export types for consumers
export type { ConversionOutput };

function normalizeIngredient(i: any, system: MeasurementSystem) {
  const amount = i.amount == null ? null : Number(i.amount);

  return {
    ingredientId: null,
    ingredientName: String(i.ingredientName || "").trim(),
    order: i.order ?? 0,
    amount,
    amountMax: rangeTop(amount, i.amountMax == null ? null : Number(i.amountMax)),
    unit: i.unit ? String(i.unit).trim() : null,
    systemUsed: system,
  };
}

function normalizeStep(s: any, system: MeasurementSystem) {
  return {
    step: String(s.step || "").trim(),
    order: s.order ?? 0,
    systemUsed: system,
  };
}

export interface ConversionResult {
  ingredients: ReturnType<typeof normalizeIngredient>[];
  steps: ReturnType<typeof normalizeStep>[];
}

/** How a German (European) kitchen measures, which a literal cup-to-millilitre conversion misses. */
const METRIC_RULES = `Metric, as German recipes measure:
- Solids by weight in g or kg, using the food's real density: butter, cheese, flour, sugar, nuts,
  rice, pasta, meat, chopped or grated vegetables ("1 stick butter" is 115 g, "1/2 cup grated
  Pecorino" about 50 g, "1 cup diced onion" about 150 g). Never give a solid in ml.
- Liquids in ml or l: water, milk, stock, wine, oil, cream, juice ("3/4 cup olive oil" is 180 ml).
- Small amounts of up to 3 tablespoons, of anything, in EL or TL (1 EL = 15 ml, 1 TL = 5 ml),
  halves and quarters allowed: "1 tablespoon tomato paste" is 1 EL, "1/4 teaspoon chili flakes"
  is 1/4 TL, "2 tablespoons butter" is 2 EL or 30 g. A pinch is a Prise.
- Counted things stay counted (2 eggs, 3 cloves garlic); a sprig, bunch or can keeps its word.
- Grams to the nearest 5 or 10, millilitres to the nearest 10 (50 above 200 ml), kilograms and
  litres from 1000 g / 1000 ml.
- In steps: °F to °C rounded to 5 (350 °F is 180 °C), inches to cm, ounces and pounds to g,
  cups as above, quarts to l.`;

const US_RULES = `US customary, as American recipes measure:
- Dry and liquid volumes in cups, tablespoons and teaspoons; butter in tablespoons or sticks;
  meat, cheese and produce sold by weight in ounces or pounds.
- Counted things stay counted; a sprig, bunch or can keeps its word.
- Round to common fractions (1/4, 1/3, 1/2, 2/3, 3/4).
- In steps: °C to °F rounded to 25 (180 °C is 350 °F), cm to inches, g to ounces or pounds.`;

export async function convertRecipeDataWithAI(
  recipe: FullRecipeDTO,
  targetSystem: MeasurementSystem
): Promise<ConversionResult> {
  const sourceSystem = recipe.systemUsed;

  aiLogger.info(
    { recipeId: recipe.id, recipeName: recipe.name, sourceSystem, targetSystem },
    "Starting measurement conversion"
  );

  // Early return if no conversion needed
  if (sourceSystem === targetSystem) {
    aiLogger.debug({ recipeId: recipe.id }, "Source and target systems match, skipping conversion");

    return {
      ingredients: recipe.recipeIngredients.map((i) => normalizeIngredient(i, targetSystem)),
      steps: recipe.steps.map((s) => normalizeStep(s, targetSystem)),
    };
  }

  const ingredients = recipe.recipeIngredients.map((i) => ({
    ingredientName: i.ingredientName,
    amount: i.amount ?? null,
    amountMax: i.amountMax ?? null,
    unit: i.unit ?? null,
    order: i.order,
    systemUsed: i.systemUsed,
  }));

  const steps = recipe.steps.map((s) => ({
    step: s.step,
    order: s.order,
    systemUsed: s.systemUsed,
  }));

  const units =
    targetSystem === "metric"
      ? "g, kg, ml, l, EL, TL, Prise, Stück, Bund, °C, cm"
      : "cups, tbsp, tsp, oz, lb, pinch, °F, inches";
  const rules = targetSystem === "metric" ? METRIC_RULES : US_RULES;

  const output = await generateStructured({
    prompt: "unit-conversion",
    schema: conversionSchema,
    fill: { sourceSystem, targetSystem, units, rules },
    sections: [JSON.stringify({ ingredients, steps }, null, 2)],
  });

  aiLogger.debug(
    {
      recipeId: recipe.id,
      convertedIngredients: output.ingredients?.length ?? 0,
      convertedSteps: output.steps?.length ?? 0,
    },
    "AI conversion response received"
  );

  // The conversion must land in the recipe contracts' own shape — a stricter
  // bar than the request schema, and the one the write path depends on.
  const ingredientsWithId = output.ingredients.map((i) => ({ ...i, ingredientId: "" }));
  const validatedIngredients = RecipeIngredientInputSchema.array().safeParse(ingredientsWithId);
  const validatedSteps = StepStepSchema.array().safeParse(output.steps);

  if (!validatedIngredients.success) {
    aiLogger.error(
      { recipeName: recipe.name, error: validatedIngredients.error.message },
      "Ingredient validation failed for AI conversion"
    );

    throw new AIResponseError("The converted ingredients did not match the recipe contract.");
  }

  if (!validatedSteps.success) {
    aiLogger.error(
      { recipeName: recipe.name, error: validatedSteps.error.message },
      "Step validation failed for AI conversion"
    );

    throw new AIResponseError("The converted steps did not match the recipe contract.");
  }

  aiLogger.info(
    { recipeId: recipe.id, recipeName: recipe.name, targetSystem },
    "Measurement conversion completed"
  );

  // Only a line that had an upper amount gets one back.
  const ranged = new Set(
    recipe.recipeIngredients
      .filter((i) => rangeTop(i.amount, i.amountMax) != null)
      .map((i) => i.order)
  );

  return {
    ingredients: validatedIngredients.data.map((i) =>
      normalizeIngredient(ranged.has(i.order) ? i : { ...i, amountMax: null }, targetSystem)
    ),
    steps: validatedSteps.data.map((s) => normalizeStep(s, targetSystem)),
  };
}
