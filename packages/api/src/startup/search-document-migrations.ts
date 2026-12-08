import path from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import { db } from "@norish/db";
import { resolveExistingWorkspacePath } from "@norish/shared-server/lib/workspace-paths";
import { dbLogger } from "@norish/shared-server/logger";

const SEARCH_DOCUMENT_MIGRATIONS = path.join(
  "packages",
  "db",
  "src",
  "search-documents",
  "migrations"
);

/**
 * Apply the stored search documents' own migrations, after Norish's. A separate journal table
 * keeps them out of upstream's numbering, so neither side's migrations can collide.
 */
export async function runSearchDocumentMigrations(): Promise<void> {
  try {
    await migrate(db, {
      migrationsFolder: resolveExistingWorkspacePath(SEARCH_DOCUMENT_MIGRATIONS),
      migrationsTable: "__search_document_migrations",
      migrationsSchema: "drizzle",
    });
    dbLogger.info("Search document migrations complete");
  } catch (err) {
    dbLogger.error({ err }, "Search document migration failed");
    throw err;
  }
}
