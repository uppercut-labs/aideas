/**
 * Applies the migrations in migrations/ to one database.
 *
 *   npm run db:migrate -- --branch main      Neon branch by name (needs NEON_API_KEY)
 *   npm run db:migrate                       DATABASE_URL from the environment
 *
 * Safe to run again: applied migrations are skipped, and edited ones fail loudly.
 */
import { parseArgs } from "node:util";
import { applyMigrations } from "./lib/apply-migrations.ts";
import { connectionUri } from "./lib/neon.ts";

const { values } = parseArgs({ options: { branch: { type: "string" } } });

async function target(): Promise<{ label: string; uri: string }> {
  if (values.branch !== undefined) {
    return {
      label: `Neon branch ${values.branch}`,
      uri: await connectionUri(values.branch, { pooled: false }),
    };
  }
  const uri = process.env["DATABASE_URL"];
  if (uri === undefined || uri === "") {
    throw new Error("Pass --branch <neon branch name>, or set DATABASE_URL.");
  }
  return { label: "DATABASE_URL", uri };
}

const { label, uri } = await target();
const result = await applyMigrations(uri);
console.info(
  `${label}: applied ${result.applied.length} (${result.applied.join(", ") || "none"}), ` +
    `already applied ${result.alreadyApplied.length}.`,
);
