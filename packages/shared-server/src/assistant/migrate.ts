import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import { db } from "@norish/db";

import { resolveExistingWorkspacePath } from "../lib/workspace-paths";
import { dbLogger } from "../logger";

const ASSISTANT_MIGRATIONS = path.join(
  "packages",
  "shared-server",
  "src",
  "assistant",
  "migrations"
);

/**
 * Apply the Assistant's own migrations, after Norish's. A separate journal table keeps
 * them out of upstream's numbering, so neither side's migrations can collide.
 */
export async function runAssistantMigrations(): Promise<void> {
  try {
    await migrate(db, {
      migrationsFolder: resolveExistingWorkspacePath(ASSISTANT_MIGRATIONS),
      migrationsTable: "__assistant_migrations",
      migrationsSchema: "drizzle",
    });
    dbLogger.info("Assistant migrations complete");
  } catch (err) {
    dbLogger.error({ err }, "Assistant migration failed");
    throw err;
  }
}
