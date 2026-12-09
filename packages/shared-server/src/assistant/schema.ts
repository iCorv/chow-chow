/**
 * The Assistant's own tables. They live outside `@norish/db-schema` and have their
 * own migrations (`./migrations`, journal table `drizzle.__assistant_migrations`),
 * so merging upstream Norish never touches them.
 */
import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { households, recipes, users } from "@norish/db/schema";

import type { RecipeProfile } from "./profiles/profile";

/** What the Assistant keeps about a household: lasting food preferences, one per row. */
export const assistantMemories = pgTable(
  "assistant_memories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    householdId: uuid("household_id")
      .notNull()
      .references(() => households.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_assistant_memories_household").on(t.householdId, t.createdAt)]
);

/** An AI-written profile per recipe: what its text rarely says (occasion, heaviness, effort). */
export const assistantRecipeProfiles = pgTable("assistant_recipe_profiles", {
  recipeId: uuid("recipe_id")
    .primaryKey()
    .references(() => recipes.id, { onDelete: "cascade" }),
  profile: jsonb("profile").$type<RecipeProfile>().notNull(),
  /** The profile as one line, as search cards and embeddings carry it. */
  text: text("text").notNull(),
  /** Of the recipe text the profile was written from: an edit that changes it is profiled again. */
  sourceHash: text("source_hash").notNull(),
  model: text("model").notNull(),
  /** The search document's `refreshed_at` the profile was written from. */
  profiledAt: timestamp("profiled_at", { withTimezone: true }).notNull(),
});

/**
 * Each tag name's concept: a short English name that its translations, plurals and
 * synonyms share ("abendessen", "dinner" → "dinner"), so a tag filter finds them all.
 */
export const assistantTagConcepts = pgTable(
  "assistant_tag_concepts",
  {
    fold: text("fold").primaryKey(),
    concept: text("concept").notNull(),
    model: text("model").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("idx_assistant_tag_concepts_concept").on(t.concept)]
);

/**
 * Recipes whose empty description the Assistant filled, with what it wrote. A recipe is
 * described once: a description its owner later clears stays empty.
 */
export const assistantRecipeDescriptions = pgTable("assistant_recipe_descriptions", {
  recipeId: uuid("recipe_id")
    .primaryKey()
    .references(() => recipes.id, { onDelete: "cascade" }),
  description: text("description").notNull(),
  model: text("model").notNull(),
  writtenAt: timestamp("written_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Each recipe the Assistant converted to its owner's measurement system, or gave up on: one
 * row per recipe, so a member who switches a recipe back keeps it that way.
 */
export const assistantRecipeConversions = pgTable("assistant_recipe_conversions", {
  recipeId: uuid("recipe_id")
    .primaryKey()
    .references(() => recipes.id, { onDelete: "cascade" }),
  target: text("target").notNull(),
  /** done | failed */
  status: text("status").notNull(),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  convertedAt: timestamp("converted_at", { withTimezone: true }).notNull().defaultNow(),
});
