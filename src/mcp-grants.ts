/**
 * MCP grants (SPEC rule 5, AID-005): what each OAuth grant of the MCP connector acts for. The
 * OAuth library keeps clients and tokens in KV (OAUTH_KV); this table keeps who the grant is for
 * (an agent through AgentID, or the person through Neon Auth), the client label of the MCP client
 * (ADR-015), and whether the grant still works. Every MCP request and token refresh reads it, so
 * revoking a grant or cutting off its agent takes effect at once.
 */
import type { NeonQueryFunction } from "@neondatabase/serverless";
import type { KeyScope } from "./keys.ts";
import { KEY_SCOPES } from "./keys.ts";

type Query = NeonQueryFunction<false, false>;

/** A grant lasts as long as an agent key (SPEC rule 4): 90 days. */
export const GRANT_LIFETIME_DAYS = 90;
export const GRANT_LIFETIME_SECONDS = GRANT_LIFETIME_DAYS * 86_400;

/** The longest OAuth client name stored; longer registered names are cut for display. */
export const CLIENT_NAME_MAX = 200;

/** Who a new grant acts for. */
export type GrantSubject =
  | { kind: "agent"; ownerId: string; agentSub: string }
  | { kind: "person"; ownerId: string; neonUserId: string };

export interface NewGrant {
  subject: GrantSubject;
  /** The MCP client's client label (`clientLabelFromName`). */
  client: string;
  oauthClientId: string;
  oauthClientName: string;
  scopes: KeyScope[];
}

/** The caller behind a working MCP grant, for the tools and for Changes. */
export type GrantActor =
  | {
      kind: "agent";
      grantId: string;
      owner: { id: string; email: string };
      agent: { sub: string; email: string; name: string | null };
      client: string;
      scopes: KeyScope[];
    }
  | {
      kind: "person";
      grantId: string;
      owner: { id: string; email: string };
      person: { id: string; email: string };
      client: string;
      scopes: KeyScope[];
    };

/** Why a grant doesn't work any more. */
export type GrantRefusal = "agent_cut_off" | "revoked" | "expired" | "unknown";

export type GrantCheck = { ok: true; actor: GrantActor } | { ok: false; reason: GrantRefusal };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function onlyKnownScopes(scopes: readonly string[]): KeyScope[] {
  return KEY_SCOPES.filter((scope) => scopes.includes(scope));
}

/** Inserts the grant's row before the OAuth library stores it; returns the new grant ID. */
export async function insertGrant(query: Query, grant: NewGrant): Promise<string> {
  const subject = grant.subject;
  const rows = (await query`
    insert into mcp_grants (owner_id, actor_kind, agent_sub, neon_user_id, client,
                            oauth_client_id, oauth_client_name, scopes, expires_at)
    values (${subject.ownerId}, ${subject.kind},
            ${subject.kind === "agent" ? subject.agentSub : null},
            ${subject.kind === "person" ? subject.neonUserId : null},
            ${grant.client}, ${grant.oauthClientId},
            ${[...grant.oauthClientName].slice(0, CLIENT_NAME_MAX).join("")},
            ${grant.scopes}, now() + make_interval(secs => ${GRANT_LIFETIME_SECONDS}))
    returning id
  `) as { id: string }[];
  const id = rows[0]?.id;
  if (id === undefined) {
    throw new Error("Inserting the MCP grant returned no id.");
  }
  return id;
}

/** Removes a grant row whose OAuth grant was never stored (the authorization failed). */
export async function discardGrant(query: Query, id: string): Promise<void> {
  await query`delete from mcp_grants where id = ${id}`;
}

/**
 * After a new grant is stored, revokes the same agent's (or person's) older grants with the same
 * client label (ADR-015): a client that signs in again replaces its own grant and leaves the
 * other tools on the shared inbox working.
 */
export async function replaceOlderGrants(query: Query, id: string, grant: NewGrant): Promise<void> {
  const subject = grant.subject;
  if (subject.kind === "agent") {
    await query`
      update mcp_grants set revoked_at = now()
       where agent_sub = ${subject.agentSub} and client = ${grant.client}
         and id <> ${id} and revoked_at is null
    `;
  } else {
    await query`
      update mcp_grants set revoked_at = now()
       where neon_user_id = ${subject.neonUserId} and client = ${grant.client}
         and id <> ${id} and revoked_at is null
    `;
  }
}

interface GrantRow {
  id: string;
  owner_id: string;
  owner_email: string;
  actor_kind: "agent" | "person";
  agent_sub: string | null;
  agent_email: string | null;
  agent_name: string | null;
  cut_off_at: Date | null;
  neon_user_id: string | null;
  person_email: string | null;
  client: string;
  scopes: string[];
  expires_at: Date;
  revoked_at: Date | null;
}

/**
 * Decides whether a grant still works at `now` (SPEC rule 5 and section 8): a grant of a cut-off
 * agent fails with `agent_cut_off`, whatever its label; a revoked or expired grant fails too.
 */
export function judgeGrant(row: GrantRow | undefined, now: Date): GrantCheck {
  if (row === undefined) {
    return { ok: false, reason: "unknown" };
  }
  if (row.actor_kind === "agent" && row.cut_off_at !== null) {
    return { ok: false, reason: "agent_cut_off" };
  }
  if (row.revoked_at !== null) {
    return { ok: false, reason: "revoked" };
  }
  if (row.expires_at.getTime() <= now.getTime()) {
    return { ok: false, reason: "expired" };
  }
  const owner = { id: row.owner_id, email: row.owner_email };
  const scopes = onlyKnownScopes(row.scopes);
  if (row.actor_kind === "agent" && row.agent_sub !== null && row.agent_email !== null) {
    return {
      ok: true,
      actor: {
        kind: "agent",
        grantId: row.id,
        owner,
        agent: { sub: row.agent_sub, email: row.agent_email, name: row.agent_name },
        client: row.client,
        scopes,
      },
    };
  }
  if (row.actor_kind === "person" && row.neon_user_id !== null && row.person_email !== null) {
    return {
      ok: true,
      actor: {
        kind: "person",
        grantId: row.id,
        owner,
        person: { id: row.neon_user_id, email: row.person_email },
        client: row.client,
        scopes,
      },
    };
  }
  return { ok: false, reason: "unknown" };
}

/** Reads a grant with its owner and its agent or person, and judges it. */
export async function checkGrant(query: Query, id: string, now: Date): Promise<GrantCheck> {
  if (!UUID.test(id)) {
    return { ok: false, reason: "unknown" };
  }
  const rows = (await query`
    select g.id, g.owner_id, o.email as owner_email, g.actor_kind, g.agent_sub,
           a.email as agent_email, a.name as agent_name, a.cut_off_at,
           g.neon_user_id, p.email as person_email, g.client, g.scopes, g.expires_at, g.revoked_at
      from mcp_grants g
      join owners o on o.id = g.owner_id
      left join agents a on a.sub = g.agent_sub
      left join persons p on p.neon_user_id = g.neon_user_id
     where g.id = ${id}
  `) as GrantRow[];
  return judgeGrant(rows[0], now);
}

/** Records a request made with a working grant: the grant's and the agent's last use. */
export async function touchGrant(query: Query, actor: GrantActor): Promise<void> {
  await query`
    with used as (
      update mcp_grants set last_used_at = now() where id = ${actor.grantId} returning agent_sub
    )
    update agents set last_seen_at = now() where sub in (select agent_sub from used)
  `;
}

/** What each refusal tells the MCP client (an OAuth `invalid_token` description). */
export const GRANT_REFUSALS: Record<GrantRefusal, string> = {
  agent_cut_off:
    "agent_cut_off: this agent was cut off by its owner, so its MCP access no longer works.",
  revoked: "This MCP grant was revoked. Connect AIdeas again.",
  expired: "This MCP grant has expired. Connect AIdeas again.",
  unknown: "This MCP grant is not valid. Connect AIdeas again.",
};
