/**
 * Pantry from photos: which foods a set of photos shows — a fridge, a shelf, a
 * shopping haul, a receipt — named as a member would type them into the Pantry.
 *
 * It only reads. Nothing is kept here: the member reviews the names, and each
 * one they keep goes through the Pantry's own add, so it resolves to a food
 * exactly as a typed name does.
 */

import { z } from "zod";

import { PANTRY_INGREDIENT_NAME_MAX_LENGTH } from "@norish/shared/contracts/zod";
import { foldName } from "@norish/shared/lib/fold-name";
import { aiLogger } from "@norish/shared-server/logger";

import type { AIImage } from "../ai/runtime/runtime";
import { generateStructured } from "../ai/runtime/runtime";

/** What the model answers: one plain name per food it sees. */
export const pantryDetectionSchema = z.object({
  foods: z.array(z.object({ name: z.string() })),
});

/**
 * The model's names as the Pantry can take them: trimmed, within the Pantry's
 * name length, and each food once however it was spelled across photos.
 */
export function pantryNamesFrom(foods: readonly { name: string }[]): string[] {
  const seen = new Set<string>();
  const names: string[] = [];

  for (const { name } of foods) {
    const trimmed = name.trim().replace(/\s+/g, " ");
    const key = foldName(trimmed);

    if (!key || trimmed.length > PANTRY_INGREDIENT_NAME_MAX_LENGTH || seen.has(key)) continue;
    seen.add(key);
    names.push(trimmed);
  }

  return names;
}

/** Ask the vision model which foods the photos show. Throws on AI failure. */
export async function detectPantryFoods(images: readonly AIImage[]): Promise<string[]> {
  if (images.length === 0) return [];

  aiLogger.info({ imageCount: images.length }, "Starting pantry photo detection");

  const output = await generateStructured({
    prompt: "pantry-detection",
    schema: pantryDetectionSchema,
    // The images themselves select the vision model.
    images,
  });
  const names = pantryNamesFrom(output.foods);

  aiLogger.info(
    { imageCount: images.length, returned: output.foods.length, kept: names.length },
    "Pantry photo detection completed"
  );

  return names;
}
