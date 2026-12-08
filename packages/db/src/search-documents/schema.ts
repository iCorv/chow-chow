import { customType, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";

import { recipes } from "../schema";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * Each recipe's search text, one stored vector per field, kept current by triggers (see
 * `migrations/`). Lives outside the upstream schema and its migration journal, so neither
 * drizzle-kit nor an upstream migration ever sees it.
 */
export const recipeSearchDocuments = pgTable("recipe_search_documents", {
  recipeId: uuid("recipe_id")
    .primaryKey()
    .references(() => recipes.id, { onDelete: "cascade" }),
  title: tsvector("title").notNull(),
  tags: tsvector("tags").notNull(),
  ingredients: tsvector("ingredients").notNull(),
  description: tsvector("description").notNull(),
  steps: tsvector("steps").notNull(),
  /** When the document last changed; work derived from the same text compares against it. */
  refreshedAt: timestamp("refreshed_at", { withTimezone: true }).notNull().defaultNow(),
});
