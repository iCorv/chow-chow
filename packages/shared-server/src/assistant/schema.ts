/**
 * The Assistant's own tables. They live outside `@norish/db-schema` and have their
 * own migrations (`./migrations`, journal table `drizzle.__assistant_migrations`),
 * so merging upstream Norish never touches them.
 */
import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { households, users } from "@norish/db/schema";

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
