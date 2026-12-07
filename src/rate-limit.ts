/**
 * Rate limits (SPEC rule 9) with @uppercut-labs/fixed-window-limit, counting in Neon
 * (`fixed_window_counters`, migration 0002). Counter keys are HMAC fingerprints under a key
 * derived from SEALING_KEY, so no address is stored.
 */
import {
  createLimiter,
  createPostgresStore,
  type FixedWindowPolicy,
  type PgLike,
} from "@uppercut-labs/fixed-window-limit";
import { deriveKeyBytes } from "./crypto.ts";
import { sql } from "./db.ts";
import type { Env } from "./env.ts";
import { ApiError } from "./errors.ts";

/** SPEC rule 9: agent-login creation, 10 per IP per 10 minutes. */
export const AGENT_LOGIN_POLICY: FixedWindowPolicy = { maxAttempts: 10, windowMs: 600_000 };

/**
 * Sign-in links for people: 5 per IP and 5 per email address per 10 minutes, so nobody can flood
 * an inbox through AIdeas. Neon Auth applies its own limits too.
 */
export const MAGIC_LINK_POLICY: FixedWindowPolicy = { maxAttempts: 5, windowMs: 600_000 };

/** SPEC rule 9: the API, 120 requests per agent key per minute (and per signed-in person). */
export const API_KEY_POLICY: FixedWindowPolicy = { maxAttempts: 120, windowMs: 60_000 };

function neonPg(env: Env): PgLike {
  const query = sql(env);
  return {
    query: async (text, values) => {
      const result = await query.query(text, values ?? [], { fullResults: true });
      return { rows: result.rows, rowCount: result.rowCount };
    },
  };
}

/** The caller's address as Cloudflare reports it; tests and local runs without one share "unknown". */
export function clientAddress(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "unknown";
}

/**
 * Takes one attempt for `action` by `subject`, or throws 429 `rate_limited` with the
 * seconds to wait (the app's error handler turns `retryAfter` into a Retry-After header).
 */
export async function enforceLimit(
  env: Env,
  action: string,
  subject: string,
  policy: FixedWindowPolicy,
): Promise<void> {
  const limiter = createLimiter({
    store: createPostgresStore(neonPg(env)),
    fingerprintKey: await deriveKeyBytes(env, "aideas fixed-window-limit v1"),
    partition: `aideas-${env.APP_ENV}`,
    policy,
    sweep: { probability: 0.02, limit: 200 },
  });
  const decision = await limiter.consume({ action, subject });
  if (!decision.allowed) {
    throw new RateLimitedError(decision.retryAfterSeconds);
  }
}

/** 429 `rate_limited`, carrying the Retry-After value. */
export class RateLimitedError extends ApiError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(429, "rate_limited", `Too many requests. Try again in ${retryAfterSeconds} seconds.`);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
