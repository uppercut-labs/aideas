/**
 * Everything the Worker reads from its environment.
 *
 * - Plain variables live in wrangler.jsonc. `npm run types` regenerates their types into
 *   src/worker-configuration.d.ts (`CloudflareBindings`).
 * - Secrets are set with `wrangler pages secret put` (production and preview) and in .dev.vars
 *   (local). They are listed here by hand because they are not in wrangler.jsonc.
 *
 * AGENTS.md, "Secrets and environments", lists every secret and where its value comes from.
 */
import type { Caller } from "./callers.ts";

export interface Env extends CloudflareBindings {
  /** The files in dist/ other than _worker.js, served by Pages. */
  ASSETS: Fetcher;
  /** Neon pooled connection string for this environment's branch. Secret. */
  DATABASE_URL?: string;
  /** AIdeas' client ID at AgentID (the `aud` of every ID token). Secret. */
  AGENTID_CLIENT_ID?: string;
  /** AIdeas' AgentID client secret, sent with client_secret_basic. Secret. */
  AGENTID_CLIENT_SECRET?: string;
  /**
   * 32 random bytes, base64url. Seals stored PKCE verifiers, signs the person session cache cookie
   * and keys the rate-limit fingerprints, each through its own derived key. Secret.
   */
  SEALING_KEY?: string;
  /**
   * The Neon Auth base URL of this environment's Neon branch (people sign in with it, ADR-002).
   * Not a secret, but set per environment like DATABASE_URL because each branch has its own.
   */
  NEON_AUTH_BASE_URL?: string;
}

/**
 * Per-request values routes share: `caller` is the agent (by its key) or the person (by their
 * session) behind the request, set by `requireCaller` (callers.ts) or `requireAgentKey` (keys.ts).
 */
export type AppEnv = { Bindings: Env; Variables: { caller: Caller } };
