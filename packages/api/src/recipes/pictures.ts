/**
 * Every recipe imported from a link gets a picture: when its source has no photo of the dish
 * (NYT Cooking shows a patterned wallpaper instead), a generated one, as image imports get.
 */

import type { RecipeEnrichmentContext } from "@norish/queue/enrichment/coordinator";
import {
  deleteRecipeImagesById,
  isLinkedRecipeWithoutPicture,
  listLinkedRecipesWithoutPicture,
  listRecipeImagesNamed,
} from "@norish/db/repositories/recipe-pictures";
import { enrichRecipe } from "@norish/queue/enrichment/coordinator";
import { createLogger } from "@norish/shared-server/logger";
import { PLACEHOLDER_IMAGE_FILES } from "@norish/shared-server/media/placeholder-images";

const log = createLogger("recipe-pictures");

/**
 * Requests a generated picture for a linked recipe that has none. Origin "manual", like an image
 * import, so it runs whatever the automatic Image Generation switch says; when that switch also
 * queues one, the deterministic job id makes the two one. Skipped without an image provider.
 */
export async function requestPictureIfMissing(context: RecipeEnrichmentContext): Promise<boolean> {
  if (!(await isLinkedRecipeWithoutPicture(context.recipeId))) return false;

  const [result] = await enrichRecipe(context, { origin: "manual", kind: "image-generation" });

  log.info({ recipeId: context.recipeId, result }, "Requested a picture for a recipe without one");

  return true;
}

/**
 * Removes placeholders imported before the import skipped them, and requests a picture for each
 * recipe left without one. Finds nothing once done, so it is safe at every boot.
 */
export async function replaceStoredPlaceholders(): Promise<void> {
  const stored = await listRecipeImagesNamed([...PLACEHOLDER_IMAGE_FILES]);

  if (stored.length > 0) {
    const removed = await deleteRecipeImagesById(stored.map((row) => row.imageId));

    log.info({ removed }, "Removed stored placeholder images");
  }

  await requestMissingPictures();
}

/**
 * Requests a picture for every linked recipe that has none, such as those whose wrong pictures
 * were removed by hand. Generation that is already queued is not queued twice (same job id).
 */
export async function requestMissingPictures(): Promise<void> {
  const owners = await listLinkedRecipesWithoutPicture();

  if (owners.length === 0) return;

  let requested = 0;

  for (const { recipeId, userId, householdId } of owners) {
    try {
      if (await requestPictureIfMissing({ recipeId, userId, householdId })) requested++;
    } catch (err) {
      log.warn({ err, recipeId }, "Could not request a picture for a recipe without one");
    }
  }

  log.info({ recipes: owners.length, requested }, "Requested pictures for recipes without one");
}
