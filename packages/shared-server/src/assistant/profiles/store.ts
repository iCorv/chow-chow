import { inArray } from "drizzle-orm";

import { db } from "@norish/db";

import { assistantRecipeProfiles } from "../schema";

/** Each given recipe's profile line, where it has one. */
export async function profileLinesOf(recipeIds: readonly string[]): Promise<Map<string, string>> {
  if (recipeIds.length === 0) return new Map();
  const rows = await db
    .select({ recipeId: assistantRecipeProfiles.recipeId, text: assistantRecipeProfiles.text })
    .from(assistantRecipeProfiles)
    .where(inArray(assistantRecipeProfiles.recipeId, [...recipeIds]));

  return new Map(rows.map((row) => [row.recipeId, row.text]));
}
