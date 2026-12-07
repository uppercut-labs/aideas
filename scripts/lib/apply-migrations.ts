import { neonConfig, Pool } from "@neondatabase/serverless";
import { listMigrations, type Migration } from "./migrations.ts";

neonConfig.webSocketConstructor = WebSocket;

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

/**
 * Applies every migration not yet recorded in `schema_migrations`, each in its own
 * transaction, under an advisory lock so two runs can't overlap. Fails when an applied
 * migration's file has changed since.
 */
export async function applyMigrations(
  connectionString: string,
  migrations: Migration[] = listMigrations(),
): Promise<MigrationResult> {
  const pool = new Pool({ connectionString });
  const client = await pool.connect();
  const result: MigrationResult = { applied: [], alreadyApplied: [] };
  try {
    await client.query("select pg_advisory_lock(hashtext('aideas_migrations'))");
    await client.query(`create table if not exists schema_migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    )`);
    const { rows } = await client.query<{ name: string; checksum: string }>(
      "select name, checksum from schema_migrations",
    );
    const applied = new Map(rows.map((row) => [row.name, row.checksum]));
    for (const migration of migrations) {
      const checksum = applied.get(migration.name);
      if (checksum !== undefined) {
        if (checksum !== migration.checksum) {
          throw new Error(
            `Migration ${migration.name} changed after it was applied. Revert the edit and add a new migration instead.`,
          );
        }
        result.alreadyApplied.push(migration.name);
        continue;
      }
      await client.query("begin");
      try {
        await client.query(migration.sql);
        await client.query("insert into schema_migrations (name, checksum) values ($1, $2)", [
          migration.name,
          migration.checksum,
        ]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
      result.applied.push(migration.name);
    }
  } finally {
    await client.query("select pg_advisory_unlock(hashtext('aideas_migrations'))").catch(() => {
      // The session ends just below, which releases the lock anyway.
    });
    client.release();
    await pool.end();
  }
  return result;
}
