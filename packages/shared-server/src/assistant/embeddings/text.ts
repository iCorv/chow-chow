/**
 * What a recipe's vector is made from: its title, tags, description and ingredient
 * lines, the same fields its search document carries (steps aside: long, and mostly
 * method). Changing this text changes every hash, so every recipe is embedded again.
 */
import { createHash } from "node:crypto";

export interface EmbeddingSource {
  name: string;
  description: string | null;
  tags: readonly string[];
  ingredients: readonly string[];
}

const MAX_INGREDIENTS = 40;
const MAX_LENGTH = 6000;

export function recipeEmbeddingText(source: EmbeddingSource): string {
  const parts = [source.name.trim()];

  if (source.tags.length) parts.push(`Tags: ${source.tags.join(", ")}`);
  if (source.description?.trim()) parts.push(source.description.trim());
  if (source.ingredients.length) {
    parts.push(`Ingredients: ${source.ingredients.slice(0, MAX_INGREDIENTS).join("; ")}`);
  }

  return parts.join("\n").slice(0, MAX_LENGTH);
}

/** Model and text together: the same text under another model is another vector. */
export function embeddingHash(modelId: string, text: string): string {
  return createHash("sha256").update(`${modelId}\n${text}`).digest("hex");
}
