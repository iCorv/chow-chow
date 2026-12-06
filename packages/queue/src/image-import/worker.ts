/**
 * Image Import Worker
 *
 * Processes image-based recipe import jobs from the queue.
 * Uses AI vision models to extract recipe data from images.
 */

import type { Job } from "bullmq";

import type { ImageImportJobData } from "@norish/queue/contracts/job-types";
import { dashboardRecipe } from "@norish/db";
import { listCategoryNamesForViewer } from "@norish/db/repositories/categories";
import { requireQueueApiHandler } from "@norish/queue/api-handlers";
import { getRecipePermissionPolicy } from "@norish/shared-server/config/server-config-loader";
import { createResolvedRecipe } from "@norish/shared-server/ingredients/recipe-lines";
import { createLogger } from "@norish/shared-server/logger";
import { deleteRecipeImagesDir } from "@norish/shared-server/media/storage";
import { recipes } from "@norish/shared-server/realtime/recipes";

import { createWorker } from "../create-worker";
import { announceUsableRecipe } from "../enrichment/announce";
import { enrichRecipe } from "../enrichment/coordinator";
import { reportStep } from "../job-steps";
import { QUEUE_NAMES } from "../queue-names";

const log = createLogger("worker:image-import");

/**
 * Process a single image import job.
 */
export async function processImageImportJob(job: Job<ImageImportJobData>): Promise<void> {
  const extractRecipeFromImages = requireQueueApiHandler("extractRecipeFromImages");
  const { recipeId, userId, householdKey, householdUserIds, files } = job.data;

  log.info({ jobId: job.id, recipeId, fileCount: files.length }, "Processing image import job");

  const policy = await getRecipePermissionPolicy();
  const viewPolicy = policy.view;
  const ctx = { userId, householdKey };

  // Emit import started event (shows skeleton)
  void recipes.publish(
    "importStarted",
    {
      recipeId,
      url: `[${files.length} image(s)]`,
    },
    { viewPolicy: viewPolicy, ...ctx }
  );

  // Vision parsing reads the images; every inference happens afterwards.
  // A failure throws with its own message — extraction, not this worker,
  // knows whether the images held a recipe.
  const parsedRecipe = await extractRecipeFromImages(
    recipeId,
    files,
    await listCategoryNamesForViewer({ userId, householdUserIds })
  );

  // Save the recipe
  await reportStep(job, "saving");
  const created = await createResolvedRecipe(recipeId, userId, parsedRecipe, { userId });
  const createdId = created?.recipeId;

  if (!createdId) {
    throw new Error("Failed to save imported recipe");
  }

  // The uploaded files are the recipe's source, not its picture: a photo of a
  // cookbook page makes a poor cover. The picture comes from Image Generation
  // instead (requested below, once the recipe has been announced).

  const dashboardDto = await dashboardRecipe(createdId);

  if (dashboardDto) {
    log.info({ jobId: job.id, recipeId: createdId }, "Image recipe imported successfully");

    // Emit imported event (replaces skeleton with actual recipe)
    // Image import is always AI-based, so no processing will follow - show imported toast
    void recipes.publish(
      "imported",
      {
        recipe: dashboardDto,
        pendingRecipeId: recipeId,
        toast: "imported",
      },
      { viewPolicy: viewPolicy, ...ctx }
    );
  }

  // Vision parsing is a reader, not an inference step: an image import enters
  // the same enrichment flow as every other creation path.
  await announceUsableRecipe(created, { userId, householdKey, householdUserIds });

  // A match to an existing recipe keeps that recipe's picture.
  if (created.status !== "inserted") {
    return finishJob(job, files);
  }

  // Request the picture whatever the automatic Image Generation switch says:
  // without it an image import would have no picture at all. When the switch
  // is on, automatic enrollment queues the same kind too; the deterministic
  // enrichment job id coalesces the two into one generation. Origin "manual"
  // because the importing user asked for this recipe, so a failure is reported
  // to them. Skipped without a configured image provider, like the button.
  try {
    const [result] = await enrichRecipe(
      { recipeId: createdId, userId, householdKey, householdUserIds },
      { origin: "manual", kind: "image-generation" }
    );

    log.info({ recipeId: createdId, result }, "Requested generated picture for image import");
  } catch (err) {
    // The import already succeeded; a missing picture is recoverable with the
    // Generate Picture action.
    log.warn({ err, recipeId: createdId }, "Could not request generated picture");
  }

  await finishJob(job, files);
}

/**
 * A finished import is kept as long as the retention says, but not its images:
 * they are base64 in the job data and would sit in Valkey with it.
 */
async function finishJob(
  job: Job<ImageImportJobData>,
  files: ImageImportJobData["files"]
): Promise<void> {
  await job.updateData({ ...job.data, files: files.map((file) => ({ ...file, data: "" })) });
}

/**
 * Handle job failure.
 */
async function handleJobFailed(
  job: Job<ImageImportJobData> | undefined,
  error: Error
): Promise<void> {
  if (!job) return;

  const { recipeId, userId, householdKey, files } = job.data;

  await deleteRecipeImagesDir(recipeId);

  // Emit failed event (removes skeleton)
  const policy = await getRecipePermissionPolicy();
  const ctx = { userId, householdKey };

  void recipes.publish(
    "failed",
    {
      reason: error.message || "Failed to import recipe from images",
      recipeId,
      url: `[${files.length} image(s)]`,
    },
    { viewPolicy: policy.view, ...ctx }
  );
}

export function startImageImportWorker(): void {
  createWorker(QUEUE_NAMES.IMAGE_IMPORT, processImageImportJob, { onFailed: handleJobFailed });
}
