/**
 * A recipe profile: what a recipe's own text rarely says but a question often asks
 * ("not too heavy", "to impress guests", "uses up rice"). Written by the model from the
 * recipe, rendered as one line for search cards and embeddings.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

/** Bump to have every recipe profiled again after a change to the prompt or schema. */
export const PROFILE_VERSION = 1;

export const PROFILE_COURSES = [
  "main",
  "side",
  "starter",
  "soup",
  "salad",
  "dessert",
  "baking",
  "breakfast",
  "snack",
  "drink",
  "sauce or basic",
] as const;
const SEASONS = ["spring", "summer", "autumn", "winter", "all year"] as const;

// Every field required and no length limits: strict JSON-schema output accepts no other shape.
export const recipeProfileSchema = z.object({
  course: z.enum(PROFILE_COURSES),
  heaviness: z.enum(["light", "medium", "hearty"]),
  effort: z.enum(["minimal", "easy", "moderate", "involved"]),
  served: z.enum(["warm", "cold", "either"]),
  seasons: z.array(z.enum(SEASONS)).describe("When it fits best; 'all year' alone if always"),
  occasions: z
    .array(z.string())
    .describe(
      "Up to 4, e.g. weeknight, guests, party, picnic, brunch, holiday, date night, meal prep, lunchbox"
    ),
  suits: z
    .array(z.string())
    .describe(
      "Up to 4 diets or eaters it suits, e.g. vegetarian, vegan, gluten-free, kids, beginners"
    ),
  makeAhead: z.boolean().describe("Keeps well or is better made in advance"),
  usesUp: z
    .array(z.string())
    .describe("Up to 3 leftovers or surplus foods it is a good way to use"),
  summary: z.string().describe("One plain English sentence, at most 25 words, on what it is like"),
});

export type RecipeProfile = z.infer<typeof recipeProfileSchema>;

const few = (items: readonly string[], n: number) =>
  items
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, n);

/** The profile tidied: lists cut to size, the summary to one short sentence. */
export function tidyProfile(profile: RecipeProfile): RecipeProfile {
  return {
    ...profile,
    seasons: [...new Set(profile.seasons)],
    occasions: few(profile.occasions, 4),
    suits: few(profile.suits, 4),
    usesUp: few(profile.usesUp, 3),
    summary: profile.summary.trim().slice(0, 220),
  };
}

/** One line: "main · light · easy · warm · summer · for weeknight, guests · … — summary". */
export function profileLine(profile: RecipeProfile): string {
  const parts: string[] = [profile.course, profile.heaviness, profile.effort];

  if (profile.served !== "either") parts.push(profile.served);
  if (profile.seasons.length && !profile.seasons.includes("all year")) {
    parts.push(profile.seasons.join("/"));
  }
  if (profile.occasions.length) parts.push(`for ${profile.occasions.join(", ")}`);
  if (profile.suits.length) parts.push(`suits ${profile.suits.join(", ")}`);
  if (profile.makeAhead) parts.push("make-ahead");
  if (profile.usesUp.length) parts.push(`uses up ${profile.usesUp.join(", ")}`);

  return `${parts.join(" · ")} — ${profile.summary}`;
}

export interface ProfileSource {
  name: string;
  description: string | null;
  tags: readonly string[];
  ingredients: readonly string[];
  steps: readonly string[];
  totalMinutes: number | null;
  servings: number | null;
}

const STEPS_LENGTH = 900;

/** What the model reads about one recipe. */
export function profileInput(source: ProfileSource): string {
  const lines = [`Title: ${source.name.trim()}`];

  if (source.description?.trim())
    lines.push(`Description: ${source.description.trim().slice(0, 500)}`);
  if (source.tags.length) lines.push(`Tags: ${source.tags.slice(0, 12).join(", ")}`);
  if (source.totalMinutes) lines.push(`Total time: ${source.totalMinutes} min`);
  if (source.servings) lines.push(`Servings: ${source.servings}`);
  if (source.ingredients.length) {
    lines.push(`Ingredients: ${source.ingredients.slice(0, 30).join("; ")}`);
  }
  if (source.steps.length) lines.push(`Method: ${source.steps.join(" ").slice(0, STEPS_LENGTH)}`);

  return lines.join("\n");
}

export function profileHash(input: string): string {
  return createHash("sha256").update(`v${PROFILE_VERSION}\n${input}`).digest("hex");
}
