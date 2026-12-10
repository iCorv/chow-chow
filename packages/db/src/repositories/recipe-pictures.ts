import { and, eq, inArray, isNotNull, notExists, or, sql } from "drizzle-orm";

import { db } from "@norish/db/drizzle";
import { recipeImages, recipes } from "@norish/db/schema";

/** Whether a recipe came from a link and has no picture at all. */
export async function isLinkedRecipeWithoutPicture(recipeId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: recipes.id })
    .from(recipes)
    .where(
      and(
        eq(recipes.id, recipeId),
        isNotNull(recipes.url),
        notExists(
          db
            .select({ one: sql`1` })
            .from(recipeImages)
            .where(eq(recipeImages.recipeId, recipes.id))
        )
      )
    )
    .limit(1);

  return row !== undefined;
}

export interface StoredPlaceholder {
  imageId: string;
  recipeId: string;
  image: string;
  userId: string;
  householdId: string;
}

/** The recipe images stored under one of these file names (`<name>.jpg`), with their owners. */
export async function listRecipeImagesNamed(fileNames: string[]): Promise<StoredPlaceholder[]> {
  if (fileNames.length === 0) return [];

  return await db
    .select({
      imageId: recipeImages.id,
      recipeId: recipeImages.recipeId,
      image: recipeImages.image,
      userId: recipes.userId,
      householdId: recipes.householdId,
    })
    .from(recipeImages)
    .innerJoin(recipes, eq(recipes.id, recipeImages.recipeId))
    .where(or(...fileNames.map((name) => sql`${recipeImages.image} like ${`%/${name}.jpg`}`)));
}

/** Deletes recipe image rows; the files go with the next media cleanup. */
export async function deleteRecipeImagesById(imageIds: string[]): Promise<number> {
  if (imageIds.length === 0) return 0;

  const deleted = await db
    .delete(recipeImages)
    .where(inArray(recipeImages.id, imageIds))
    .returning({ id: recipeImages.id });

  return deleted.length;
}

export interface LinkedRecipeOwner {
  recipeId: string;
  userId: string;
  householdId: string;
}

/** Every recipe that came from a link and has no picture at all, with its owners. */
export async function listLinkedRecipesWithoutPicture(): Promise<LinkedRecipeOwner[]> {
  return await db
    .select({ recipeId: recipes.id, userId: recipes.userId, householdId: recipes.householdId })
    .from(recipes)
    .where(
      and(
        isNotNull(recipes.url),
        notExists(
          db
            .select({ one: sql`1` })
            .from(recipeImages)
            .where(eq(recipeImages.recipeId, recipes.id))
        )
      )
    );
}
