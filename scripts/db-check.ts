/**
 * Proves the migrations apply cleanly to a fresh database (AID-001 acceptance):
 * makes a temporary Neon branch with an empty database, applies every migration,
 * applies them again (nothing should change), checks every SPEC table exists, and
 * deletes the branch. Needs NEON_API_KEY. Run: npm run db:check
 */
import { neonConfig, Pool } from "@neondatabase/serverless";
import { applyMigrations } from "./lib/apply-migrations.ts";
import { listMigrations, SPEC_TABLES } from "./lib/migrations.ts";
import { withTemporaryDatabase } from "./lib/neon.ts";

neonConfig.webSocketConstructor = WebSocket;

const migrations = listMigrations();

await withTemporaryDatabase("check-migrations", async (directUri) => {
  const first = await applyMigrations(directUri, migrations);
  if (first.applied.length !== migrations.length) {
    throw new Error(
      `Expected ${migrations.length} migrations applied, got ${first.applied.length}.`,
    );
  }
  const second = await applyMigrations(directUri, migrations);
  if (second.applied.length !== 0) {
    throw new Error(`A second run applied ${second.applied.join(", ")}; it should apply nothing.`);
  }

  const pool = new Pool({ connectionString: directUri });
  try {
    const { rows } = await pool.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    const present = new Set(rows.map((row) => row.table_name));
    const missing = SPEC_TABLES.filter((table) => !present.has(table));
    if (missing.length > 0) {
      throw new Error(`Tables missing after migrating: ${missing.join(", ")}.`);
    }
  } finally {
    await pool.end();
  }
  console.info(
    `Migrations apply cleanly to a fresh database: ${first.applied.join(", ")}; ` +
      `second run applied nothing; all ${SPEC_TABLES.length} SPEC tables present.`,
  );
});
