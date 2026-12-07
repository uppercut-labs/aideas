import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MIGRATIONS_DIR = join(import.meta.dirname, "..", "..", "migrations");

/** File names look like `0001_initial_schema.sql`: four digits, then lowercase words. */
export const MIGRATION_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

/** Every table SPEC section 4 stores. `npm run db:check` asserts each one exists. */
export const SPEC_TABLES = [
  "owners",
  "agents",
  "persons",
  "agent_keys",
  "agent_logins",
  "ideas",
  "links",
  "changes",
  "mcp_grants",
] as const;

export interface Migration {
  name: string;
  sql: string;
  /** SHA-256 of the file, recorded when applied, so an edited migration is caught. */
  checksum: string;
}

/**
 * Reads every migration in order. Throws when a file name breaks the pattern or the
 * numbers are not 0001, 0002, ... without gaps or repeats.
 */
export function listMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const names = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  return names.map((name, index) => {
    const match = MIGRATION_NAME.exec(name);
    if (match === null) {
      throw new Error(`Migration file name "${name}" must look like 0001_short_name.sql.`);
    }
    const expected = String(index + 1).padStart(4, "0");
    if (match[1] !== expected) {
      throw new Error(`Migration "${name}" should be numbered ${expected}: no gaps or repeats.`);
    }
    const sql = readFileSync(join(dir, name), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    return { name, sql, checksum };
  });
}
