/**
 * Agent keys (SPEC rule 4): `aid1.<id>.<secret>`, shown once; only SHA-256(secret) is stored.
 * Keys last 90 days, carry `ideas:read` and `ideas:write`, and fail once their agent is cut off.
 * Each key carries the client label of the tool that signed in (ADR-015).
 */
import type { Context, MiddlewareHandler } from "hono";
import { randomToken, sha256Hex, timingSafeEqual } from "./crypto.ts";
import { sql } from "./db.ts";
import type { AppEnv } from "./env.ts";
import { ApiError } from "./errors.ts";
import { API_KEY_POLICY, enforceLimit } from "./rate-limit.ts";

export const KEY_PREFIX = "aid1";
export const KEY_SCOPES = ["ideas:read", "ideas:write"] as const;
export type KeyScope = (typeof KEY_SCOPES)[number];
export const KEY_LIFETIME_DAYS = 90;
const DAY_MS = 86_400_000;

const KEY_PATTERN =
  /^aid1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

export interface NewKey {
  id: string;
  /** The full key for the agent: shown once, never stored. */
  key: string;
  /** SHA-256 of the secret part, lowercase hex: what the database keeps. */
  hash: string;
  expiresAt: Date;
}

export async function mintKey(now: Date): Promise<NewKey> {
  const id = crypto.randomUUID();
  const secret = randomToken(32);
  return {
    id,
    key: `${KEY_PREFIX}.${id}.${secret}`,
    hash: await sha256Hex(secret),
    expiresAt: new Date(now.getTime() + KEY_LIFETIME_DAYS * DAY_MS),
  };
}

/** Splits a presented key, or returns null when it isn't shaped like one. */
export function parseKey(value: string): { id: string; secret: string } | null {
  const match = KEY_PATTERN.exec(value);
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return null;
  }
  return { id: match[1], secret: match[2] };
}

/** What the database holds for a key and its agent, as `authenticateKey` reads it. */
export interface StoredKey {
  id: string;
  hash: string;
  scopes: string[];
  expires_at: Date;
  revoked_at: Date | null;
  client: string;
  agent_sub: string;
  agent_email: string;
  agent_name: string | null;
  cut_off_at: Date | null;
  owner_id: string;
  owner_email: string;
}

/** The caller behind a valid agent key. */
export interface KeyActor {
  owner: { id: string; email: string };
  agent: { sub: string; email: string; name: string | null };
  /** `client` is the label of the tool that signed in for this key (ADR-015). */
  key: { id: string; scopes: KeyScope[]; expiresAt: Date; client: string };
}

const INVALID_KEY = "The agent key is invalid or revoked. Sign in again to get a new one.";

/**
 * Decides whether a stored key accepts the presented secret at `now` (SPEC rule 4 and
 * section 8): a cut-off agent is 401 agent_cut_off, an expired key 401 key_expired, and
 * anything else wrong 401 unauthorized.
 */
export async function checkKey(
  stored: StoredKey | undefined,
  secret: string,
  now: Date,
): Promise<KeyActor> {
  if (stored === undefined || !timingSafeEqual(await sha256Hex(secret), stored.hash)) {
    throw new ApiError(401, "unauthorized", INVALID_KEY);
  }
  if (stored.cut_off_at !== null) {
    throw new ApiError(
      401,
      "agent_cut_off",
      "This agent was cut off by its owner. Its keys no longer work.",
    );
  }
  if (stored.revoked_at !== null) {
    throw new ApiError(401, "unauthorized", INVALID_KEY);
  }
  if (stored.expires_at.getTime() <= now.getTime()) {
    throw new ApiError(401, "key_expired", "This agent key has expired. Sign in again.");
  }
  return {
    owner: { id: stored.owner_id, email: stored.owner_email },
    agent: { sub: stored.agent_sub, email: stored.agent_email, name: stored.agent_name },
    key: {
      id: stored.id,
      scopes: KEY_SCOPES.filter((scope) => stored.scopes.includes(scope)),
      expiresAt: stored.expires_at,
      client: stored.client,
    },
  };
}

/** Reads `Authorization: Bearer aid1...` and resolves it to its actor, or throws 401. */
export async function authenticateKey(c: Context<AppEnv>, now: Date): Promise<KeyActor> {
  const header = c.req.header("Authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? parseKey(header.slice(7).trim()) : null;
  if (presented === null) {
    throw new ApiError(
      401,
      "unauthorized",
      "Send your agent key as 'Authorization: Bearer aid1...'.",
    );
  }
  const query = sql(c.env);
  const rows = (await query`
    select k.id, k.hash, k.scopes, k.expires_at, k.revoked_at, k.client,
           a.sub as agent_sub, a.email as agent_email, a.name as agent_name, a.cut_off_at,
           o.id as owner_id, o.email as owner_email
      from agent_keys k
      join agents a on a.sub = k.agent_sub
      join owners o on o.id = a.owner_id
     where k.id = ${presented.id}
  `) as StoredKey[];
  const actor = await checkKey(rows[0], presented.secret, now);
  await query`
    with used as (
      update agent_keys set last_used_at = now() where id = ${actor.key.id} returning agent_sub
    )
    update agents set last_seen_at = now() where sub in (select agent_sub from used)
  `;
  return actor;
}

/**
 * Hono middleware for routes only agents use: requires a valid agent key, counts the request
 * against the key's rate limit (SPEC rule 9: 120 per key per minute), and puts the agent on the
 * context as the caller. The limit is taken after the key is checked, so nobody can use up
 * another agent's allowance. Routes people use too take `requireCaller` (callers.ts) instead.
 */
export function requireAgentKey(now: () => Date): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const actor = await authenticateKey(c, now());
    await enforceLimit(c.env, "api-key", actor.key.id, API_KEY_POLICY);
    c.set("caller", { kind: "agent", ...actor });
    await next();
  };
}
