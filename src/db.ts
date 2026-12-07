import { type NeonQueryFunction, neon } from "@neondatabase/serverless";
import type { Env } from "./env.ts";
import { ApiError } from "./errors.ts";

/**
 * A tagged-template SQL client for this environment's Neon branch, over HTTP.
 * Use it per request: `const rows = await sql(env)\`select 1\``.
 * For a transaction, use `sql(env).transaction([...])`.
 */
export function sql(env: Env): NeonQueryFunction<false, false> {
  if (env.DATABASE_URL === undefined || env.DATABASE_URL === "") {
    throw new ApiError(
      500,
      "internal_error",
      "DATABASE_URL is not set for this environment. See AGENTS.md, 'Secrets and environments'.",
    );
  }
  return neon(env.DATABASE_URL);
}
