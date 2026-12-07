/**
 * Who is calling (SPEC section 6): an agent with its key as a Bearer token, or a person with
 * their Neon Auth session cookie on the web. Both resolve to one Owner by verified email
 * (ADR-008), and every query is scoped to that owner (SPEC rule 8).
 */
import type { MiddlewareHandler } from "hono";
import { sql } from "./db.ts";
import type { AppEnv, Env } from "./env.ts";
import { ApiError } from "./errors.ts";
import type { Actor } from "./ideas.ts";
import { authenticateKey, type KeyActor, type KeyScope } from "./keys.ts";
import { checkOrigin, type PersonAuth, type PersonSession } from "./person-auth.ts";
import { API_KEY_POLICY, enforceLimit } from "./rate-limit.ts";

export type AgentCaller = { kind: "agent" } & KeyActor;

export interface PersonCaller {
  kind: "person";
  owner: { id: string; email: string };
  /** `id` is the Neon Auth user ID (`persons.neon_user_id`). */
  person: { id: string; email: string };
}

export type Caller = AgentCaller | PersonCaller;

export interface CallerDeps {
  now: () => Date;
  personAuth: PersonAuth;
}

/** The Change actor for an edit made by this caller. */
export function changeActor(caller: Caller): Actor {
  return caller.kind === "agent"
    ? { kind: "agent", ownerId: caller.owner.id, id: caller.agent.sub, client: caller.key.client }
    : { kind: "person", ownerId: caller.owner.id, id: caller.person.id };
}

/** Agents need the scope on their key; a signed-in person can do everything with their ideas. */
export function requireScope(caller: Caller, scope: KeyScope): void {
  if (caller.kind === "agent" && !caller.key.scopes.includes(scope)) {
    throw new ApiError(403, "forbidden", `This agent key lacks the ${scope} scope.`);
  }
}

const SIGN_IN_REQUIRED =
  "Send your agent key as 'Authorization: Bearer aid1...', or sign in to AIdeas on the web.";

/**
 * Links a Neon Auth user to the Owner with the same verified email, creating either as needed.
 * Reads first, so a signed-in person's requests write nothing once they are linked.
 */
export async function linkPerson(env: Env, session: PersonSession): Promise<PersonCaller> {
  const email = session.email.trim().toLowerCase();
  const query = sql(env);
  const found = (await query`
    select p.owner_id, o.email as owner_email
      from persons p join owners o on o.id = p.owner_id
     where p.neon_user_id = ${session.userId}
  `) as { owner_id: string; owner_email: string }[];
  let ownerId = found[0]?.owner_email === email ? found[0].owner_id : undefined;
  if (ownerId === undefined) {
    const linked = (await query`
      with owner as (
        insert into owners (email) values (${email})
        on conflict (email) do update set email = excluded.email
        returning id
      )
      insert into persons (neon_user_id, owner_id, email)
      select ${session.userId}, owner.id, ${email} from owner
      on conflict (neon_user_id) do update
        set owner_id = excluded.owner_id, email = excluded.email
      returning owner_id
    `) as { owner_id: string }[];
    ownerId = linked[0]?.owner_id;
    if (ownerId === undefined) {
      throw new Error("Linking the person to an owner returned no row.");
    }
  }
  return {
    kind: "person",
    owner: { id: ownerId, email },
    person: { id: session.userId, email },
  };
}

/**
 * Hono middleware for routes both agents and people use. A request with an Authorization header
 * is an agent (SPEC rule 4, a cut-off agent gets 401 agent_cut_off); otherwise the session cookie
 * must belong to a person with a verified email. People's state-changing requests must carry
 * this site's Origin. Either way the request counts against a 120-per-minute limit (SPEC rule 9).
 */
export function requireCaller(deps: CallerDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.header("Authorization") !== undefined) {
      const actor = await authenticateKey(c, deps.now());
      await enforceLimit(c.env, "api-key", actor.key.id, API_KEY_POLICY);
      c.set("caller", { kind: "agent", ...actor });
      await next();
      return;
    }
    const { session, cookies } = await deps.personAuth.getSession(c.req.raw, c.env);
    if (session === null) {
      throw new ApiError(401, "unauthorized", SIGN_IN_REQUIRED);
    }
    if (!session.emailVerified) {
      throw new ApiError(401, "unauthorized", "Confirm your email address, then sign in again.");
    }
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      checkOrigin(c);
    }
    const caller = await linkPerson(c.env, session);
    await enforceLimit(c.env, "api-person", caller.person.id, API_KEY_POLICY);
    c.set("caller", caller);
    await next();
    for (const cookie of cookies) {
      c.res.headers.append("Set-Cookie", cookie);
    }
  };
}

/** For routes only the person may use (deleting ideas, the Agents page): agents get 403. */
export function requirePerson(message: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.get("caller").kind !== "person") {
      throw new ApiError(403, "forbidden", message);
    }
    await next();
  };
}
