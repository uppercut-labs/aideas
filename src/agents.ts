/**
 * The owner's agents, for the Agents page (SPEC section 7): each agent with its last use, and
 * cutting one off (SPEC rule 4 and section 8). Only the signed-in person reaches these; agents
 * get 403 from the routes.
 *
 *   GET  /api/agents                          the owner's agents, active first, most recently
 *                                             used first, each with its working keys by client
 *   POST /api/agents/:sub/cut-off             cut the agent off: every key fails with 401
 *                                             agent_cut_off, whatever its client label
 *   POST /api/agents/:sub/keys/:id/revoke     revoke one key (one tool on the shared inbox,
 *                                             ADR-015); the agent and its other keys keep working
 *   POST /api/grants/:id/revoke               revoke one MCP grant (AID-005), an agent's or the
 *                                             person's own; the client gets 401 until it connects
 *                                             again
 *
 * GET /api/agents also lists each agent's working MCP grants by client label, and the MCP grants
 * the person made for themselves ("Sign in as yourself").
 */
import type { NeonQueryFunction } from "@neondatabase/serverless";
import type { Hono, MiddlewareHandler } from "hono";
import { type Caller, type CallerDeps, requireCaller, requirePerson } from "./callers.ts";
import { sql } from "./db.ts";
import type { AppEnv } from "./env.ts";
import { ApiError } from "./errors.ts";

type Query = NeonQueryFunction<false, false>;

/** One working agent key: not revoked, not expired, and its agent not cut off. */
export interface AgentKeySummary {
  id: string;
  /** The label of the tool that signed in for this key (ADR-015), such as `codex`. */
  client: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
}

/** One working MCP grant (AID-005): not revoked, not expired, and its agent not cut off. */
export interface GrantSummary {
  id: string;
  /** The client label made from the MCP client's registered name (ADR-015). */
  client: string;
  /** The name the MCP client registered, as the authorization page showed it. */
  oauth_client_name: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
}

export interface AgentSummary {
  /** AgentID's subject for the agent. */
  sub: string;
  /** The agent's inbox address. */
  email: string;
  name: string | null;
  first_seen_at: string;
  /** The agent's last sign-in or API request. */
  last_seen_at: string;
  cut_off_at: string | null;
  /** When the agent's latest working key expires, or null when it has none that works. */
  key_expires_at: string | null;
  /** The agent's working keys, one per client label at most, most recently used first. */
  keys: AgentKeySummary[];
  /** The agent's working MCP grants, one per client label at most, most recently used first. */
  grants: GrantSummary[];
}

interface AgentRow {
  sub: string;
  email: string;
  name: string | null;
  first_seen_at: Date;
  last_seen_at: Date;
  cut_off_at: Date | null;
  /** Built with json_agg, so its times arrive as strings. */
  keys: {
    id: string;
    client: string;
    created_at: string;
    last_used_at: string | null;
    expires_at: string;
  }[];
  grants: GrantRow[];
}

/** Built with json_agg, so its times arrive as strings. */
interface GrantRow {
  id: string;
  client: string;
  oauth_client_name: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
}

function iso(value: string | Date): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toGrant(row: GrantRow): GrantSummary {
  return {
    id: row.id,
    client: row.client,
    oauth_client_name: row.oauth_client_name,
    created_at: iso(row.created_at),
    last_used_at: row.last_used_at === null ? null : iso(row.last_used_at),
    expires_at: iso(row.expires_at),
  };
}

function toSummary(row: AgentRow): AgentSummary {
  const keys = row.keys.map((key) => ({
    id: key.id,
    client: key.client,
    created_at: iso(key.created_at),
    last_used_at: key.last_used_at === null ? null : iso(key.last_used_at),
    expires_at: iso(key.expires_at),
  }));
  const latest = keys
    .map((key) => key.expires_at)
    .sort()
    .at(-1);
  return {
    sub: row.sub,
    email: row.email,
    name: row.name,
    first_seen_at: row.first_seen_at.toISOString(),
    last_seen_at: row.last_seen_at.toISOString(),
    cut_off_at: row.cut_off_at === null ? null : row.cut_off_at.toISOString(),
    key_expires_at: latest ?? null,
    keys,
    grants: row.grants.map(toGrant),
  };
}

/** The owner's agents with their working keys; `sub` narrows it to one agent. */
async function selectAgents(query: Query, ownerId: string, sub: string | null) {
  const rows = (await query`
    select a.sub, a.email, a.name, a.first_seen_at, a.last_seen_at, a.cut_off_at,
           coalesce(
             (select json_agg(json_build_object(
                       'id', k.id, 'client', k.client, 'created_at', k.created_at,
                       'last_used_at', k.last_used_at, 'expires_at', k.expires_at)
                     order by coalesce(k.last_used_at, k.created_at) desc, k.id)
                from agent_keys k
               where k.agent_sub = a.sub and k.revoked_at is null and k.expires_at > now()
                 and a.cut_off_at is null),
             '[]'::json
           ) as keys,
           coalesce(
             (select json_agg(json_build_object(
                       'id', g.id, 'client', g.client, 'oauth_client_name', g.oauth_client_name,
                       'created_at', g.created_at, 'last_used_at', g.last_used_at,
                       'expires_at', g.expires_at)
                     order by coalesce(g.last_used_at, g.created_at) desc, g.id)
                from mcp_grants g
               where g.agent_sub = a.sub and g.revoked_at is null and g.expires_at > now()
                 and a.cut_off_at is null),
             '[]'::json
           ) as grants
      from agents a
     where a.owner_id = ${ownerId} and (${sub}::text is null or a.sub = ${sub})
     order by a.cut_off_at is not null, a.last_seen_at desc, a.sub
  `) as AgentRow[];
  return rows.map(toSummary);
}

export async function listAgents(query: Query, ownerId: string): Promise<AgentSummary[]> {
  return selectAgents(query, ownerId, null);
}

/** The MCP grants the person made for themselves (Sign in as yourself) that still work. */
export async function listPersonGrants(query: Query, neonUserId: string): Promise<GrantSummary[]> {
  const rows = (await query`
    select id, client, oauth_client_name, created_at, last_used_at, expires_at
      from mcp_grants
     where neon_user_id = ${neonUserId} and revoked_at is null and expires_at > now()
     order by coalesce(last_used_at, created_at) desc, id
  `) as {
    id: string;
    client: string;
    oauth_client_name: string;
    created_at: Date;
    last_used_at: Date | null;
    expires_at: Date;
  }[];
  return rows.map((row) => ({
    id: row.id,
    client: row.client,
    oauth_client_name: row.oauth_client_name,
    created_at: row.created_at.toISOString(),
    last_used_at: row.last_used_at === null ? null : row.last_used_at.toISOString(),
    expires_at: row.expires_at.toISOString(),
  }));
}

/**
 * Revokes one of the owner's MCP grants (AID-005), an agent's or the person's own: the client
 * gets 401 at its next request and its refresh fails, while the agent's other tools keep working.
 * Revoking a grant that is already revoked keeps it as it is. Another owner's grant is 404.
 */
export async function revokeGrant(query: Query, ownerId: string, id: string): Promise<void> {
  const rows = UUID.test(id)
    ? ((await query`
        with target as (
          select id from mcp_grants where id = ${id} and owner_id = ${ownerId}
        ), revoked as (
          update mcp_grants set revoked_at = now()
           where id in (select id from target) and revoked_at is null
        )
        select id from target
      `) as { id: string }[])
    : [];
  if (rows.length === 0) {
    throw new ApiError(404, "not_found", "No MCP grant with that ID.");
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Cuts an agent off for good: `cut_off_at` makes every key and MCP grant fail with 401
 * agent_cut_off and refuses its next sign-in (agent-login.ts, mcp-oauth.ts), and its open keys
 * and grants are revoked as well. Cutting off
 * an agent that is already cut off keeps the first time. Another owner's agent is 404.
 */
export async function cutOffAgent(
  query: Query,
  ownerId: string,
  sub: string,
): Promise<AgentSummary> {
  const rows = (await query`
    with cut as (
      update agents set cut_off_at = coalesce(cut_off_at, now())
       where sub = ${sub} and owner_id = ${ownerId}
      returning sub, email, name, first_seen_at, last_seen_at, cut_off_at
    ), revoked as (
      update agent_keys set revoked_at = now()
       where agent_sub in (select sub from cut) and revoked_at is null
    ), revoked_grants as (
      update mcp_grants set revoked_at = now()
       where agent_sub in (select sub from cut) and revoked_at is null
    )
    select sub, email, name, first_seen_at, last_seen_at, cut_off_at, '[]'::json as keys,
           '[]'::json as grants
      from cut
  `) as AgentRow[];
  const row = rows[0];
  if (row === undefined) {
    throw new ApiError(404, "not_found", "No agent with that ID.");
  }
  return toSummary(row);
}

/**
 * Revokes one key of one of the owner's agents (ADR-015): the tool that used it gets 401 on its
 * next request and can sign in again, while the agent's other keys keep working. This is not a
 * cut-off. Revoking a key that is already revoked or expired keeps it as it is. A key or agent of
 * another owner is 404.
 */
export async function revokeAgentKey(
  query: Query,
  ownerId: string,
  sub: string,
  keyId: string,
): Promise<AgentSummary> {
  const found = (await query`
    with target as (
      select k.id from agent_keys k join agents a on a.sub = k.agent_sub
       where k.id = ${keyId} and k.agent_sub = ${sub} and a.owner_id = ${ownerId}
    ), revoked as (
      update agent_keys set revoked_at = now()
       where id in (select id from target) and revoked_at is null
    )
    select id from target
  `) as { id: string }[];
  const agent = found.length === 0 ? undefined : (await selectAgents(query, ownerId, sub))[0];
  if (agent === undefined) {
    throw new ApiError(404, "not_found", "No key with that ID for that agent.");
  }
  return agent;
}

const PEOPLE_ONLY = "Only the owner, signed in to AIdeas on the web, can see and cut off agents.";

export function registerAgents(app: Hono<AppEnv>, deps: CallerDeps): void {
  const auth = requireCaller(deps);
  const personOnly = requirePerson(PEOPLE_ONLY);
  const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  };

  /** The Agents page's data: the owner's agents, and the person's own MCP grants. */
  const agentsPage = async (query: Query, caller: Caller) => ({
    agents: await listAgents(query, caller.owner.id),
    person_grants: caller.kind === "person" ? await listPersonGrants(query, caller.person.id) : [],
  });

  app.get("/api/agents", auth, personOnly, noStore, async (c) => {
    return c.json(await agentsPage(sql(c.env), c.get("caller")));
  });

  app.post("/api/grants/:id/revoke", auth, personOnly, noStore, async (c) => {
    const query = sql(c.env);
    await revokeGrant(query, c.get("caller").owner.id, c.req.param("id"));
    return c.json(await agentsPage(query, c.get("caller")));
  });

  app.post("/api/agents/:sub/cut-off", auth, personOnly, noStore, async (c) => {
    const agent = await cutOffAgent(sql(c.env), c.get("caller").owner.id, c.req.param("sub"));
    return c.json({ agent });
  });

  app.post("/api/agents/:sub/keys/:id/revoke", auth, personOnly, noStore, async (c) => {
    const agent = await revokeAgentKey(
      sql(c.env),
      c.get("caller").owner.id,
      c.req.param("sub"),
      c.req.param("id"),
    );
    return c.json({ agent });
  });
}
