/**
 * Agent login (SPEC rule 3): an agent starts a login, its browser signs in at AgentID, and the
 * agent collects its own key by polling.
 *
 *   POST /api/agent-login          -> { login_url, poll_secret, expires_in: 600, client }
 *                                     (optional body { client }: the tool's label, ADR-015)
 *   GET  /auth/agentid/login/:id   -> 302 to AgentID (PKCE S256, state, nonce)
 *   GET  /auth/agentid/callback    -> checks the token (SPEC rule 2), links the owner (rule 1)
 *   POST /api/agent-login/poll     -> pending | complete (once, with the key) | collected
 *
 * State, nonce and the PKCE verifier live in `agent_logins` for the login's 10 minutes, not in
 * a cookie, so the browser that signs in needn't be the process that polls.
 */
import { BodyError, readBodyJson } from "@uppercut-labs/read-body-with-size-limit";
import type { Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  AGENTID_CALLBACK_PATH,
  AGENTID_ISSUER,
  AGENTID_SCOPES,
  type AgentIdentity,
  agentFromClaims,
  OWNER_EMAIL_MISSING_MESSAGE,
} from "./agentid.ts";
import { parseClientLabel } from "./client-label.ts";
import { pkceChallenge, randomToken, seal, sha256Hex, unseal } from "./crypto.ts";
import { sql } from "./db.ts";
import type { AppEnv, Env } from "./env.ts";
import { ApiError } from "./errors.ts";
import { KEY_SCOPES, mintKey } from "./keys.ts";
import { type OidcClient, OidcError } from "./oidc.ts";
import { resultPage } from "./pages.ts";
import { AGENT_LOGIN_POLICY, clientAddress, enforceLimit } from "./rate-limit.ts";

/** SPEC rule 3: a login lasts 10 minutes. */
export const LOGIN_TTL_SECONDS = 600;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const POLL_SECRET = /^[A-Za-z0-9_-]{43}$/;

/** Why a login failed, as stored in `agent_logins.failure_code` and returned by the poll. */
type FailureCode = "owner_email_missing" | "agent_cut_off" | "sign_in_failed";

const FAILURES: Record<FailureCode, { status: ContentfulStatusCode; message: string }> = {
  owner_email_missing: { status: 403, message: OWNER_EMAIL_MISSING_MESSAGE },
  agent_cut_off: {
    status: 401,
    message: "This agent was cut off by its owner, so AIdeas won't give it a key.",
  },
  sign_in_failed: {
    status: 400,
    message: "The AgentID sign-in did not complete. Start a new agent login and try again.",
  },
};

export interface AgentLoginDeps {
  oidc: OidcClient;
  now: () => Date;
  /**
   * The MCP connector's AgentID branch (mcp-oauth.ts) shares this callback, because AgentID only
   * redirects to the registered callback. A `state` that isn't an agent login's goes here.
   */
  otherCallback?: (c: Context<AppEnv>) => Promise<Response>;
}

/** AIdeas' AgentID client, or a 500 that says it isn't configured. */
export function agentIdClient(env: Env): { id: string; secret: string } {
  const id = env.AGENTID_CLIENT_ID;
  const secret = env.AGENTID_CLIENT_SECRET;
  if (id === undefined || id === "" || secret === undefined || secret === "") {
    throw new ApiError(
      500,
      "internal_error",
      "AgentID sign-in is not configured for this environment. See AGENTS.md, 'Secrets and environments'.",
    );
  }
  return { id, secret };
}

/** The AgentID callback on the origin this request came to (registered for production and localhost). */
export function agentIdCallbackUrl(c: Context<AppEnv>): string {
  return `${new URL(c.req.url).origin}${AGENTID_CALLBACK_PATH}`;
}

function page(
  c: Context<AppEnv>,
  status: ContentfulStatusCode,
  content: Parameters<typeof resultPage>[0],
) {
  c.header("Cache-Control", "no-store");
  return c.html(resultPage(content), status);
}

function failurePage(c: Context<AppEnv>, code: FailureCode, message?: string) {
  const failure = FAILURES[code];
  return page(c, failure.status, {
    title: "Sign-in failed",
    heading: "Sign-in failed",
    paragraphs: [
      message ?? failure.message,
      "Your agent will see this reason when it checks the login.",
    ],
    code,
  });
}

async function recordFailure(env: Env, loginId: string, code: FailureCode): Promise<void> {
  await sql(env)`
    update agent_logins set failure_code = ${code}
     where id = ${loginId} and completed_agent_sub is null and failure_code is null
  `;
}

/** Creates or updates the owner (by verified email) and the agent; returns its cut-off time. */
export async function linkAgent(env: Env, agent: AgentIdentity): Promise<Date | null> {
  const rows = (await sql(env)`
    with owner as (
      insert into owners (email) values (${agent.ownerEmail})
      on conflict (email) do update set email = excluded.email
      returning id
    )
    insert into agents (sub, email, name, owner_id, owner_sub)
    select ${agent.sub}, ${agent.email}, ${agent.name}, owner.id, ${agent.ownerSub} from owner
    on conflict (sub) do update
      set email = excluded.email,
          name = excluded.name,
          owner_id = excluded.owner_id,
          owner_sub = excluded.owner_sub,
          last_seen_at = now()
    returning cut_off_at
  `) as { cut_off_at: Date | null }[];
  return rows[0]?.cut_off_at ?? null;
}

/**
 * Reads the optional body of `POST /api/agent-login`: `{ "client": "<label>" }` (ADR-015). No body
 * at all is fine and gives the default label; a body that is there must be a JSON object.
 */
async function readLoginStart(request: Request): Promise<string> {
  if (request.body === null || request.headers.get("Content-Length") === "0") {
    return parseClientLabel(undefined);
  }
  let body: unknown;
  try {
    body = await readBodyJson(request, { maxBytes: 1024, allowMissing: true });
  } catch (error) {
    if (error instanceof BodyError) {
      throw new ApiError(
        error.status,
        "invalid_field",
        'Send no body, or a JSON body such as { "client": "claude-code" }.',
        "body",
      );
    }
    throw error;
  }
  if (body === undefined) {
    return parseClientLabel(undefined);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ApiError(400, "invalid_field", 'Send a JSON object: { "client": "..." }.', "body");
  }
  return parseClientLabel("client" in body ? body.client : undefined);
}

export function registerAgentLogin(app: Hono<AppEnv>, deps: AgentLoginDeps): void {
  app.post("/api/agent-login", async (c) => {
    agentIdClient(c.env);
    await enforceLimit(c.env, "agent-login-create", clientAddress(c.req.raw), AGENT_LOGIN_POLICY);
    const client = await readLoginStart(c.req.raw);
    const pollSecret = randomToken(32);
    const state = randomToken(32);
    const nonce = randomToken(32);
    const verifier = randomToken(48);
    const sealedVerifier = await seal(c.env, verifier, state);
    const query = sql(c.env);
    const [, inserted] = await query.transaction([
      // Logins are useless after 10 minutes; keep a day for debugging, then drop them.
      query`delete from agent_logins where expires_at < now() - interval '1 day'`,
      query`
        insert into agent_logins (poll_hash, state, nonce, code_verifier, expires_at, client)
        values (${await sha256Hex(pollSecret)}, ${state}, ${nonce}, ${sealedVerifier},
                now() + make_interval(secs => ${LOGIN_TTL_SECONDS}), ${client})
        returning id
      `,
    ]);
    const id = (inserted as { id: string }[])[0]?.id;
    if (id === undefined) {
      throw new Error("Inserting the agent login returned no id.");
    }
    c.header("Cache-Control", "no-store");
    return c.json({
      login_url: `${new URL(c.req.url).origin}/auth/agentid/login/${id}`,
      poll_secret: pollSecret,
      expires_in: LOGIN_TTL_SECONDS,
      client,
    });
  });

  app.get("/auth/agentid/login/:id", async (c) => {
    const client = agentIdClient(c.env);
    const id = c.req.param("id");
    const rows = UUID.test(id)
      ? ((await sql(c.env)`
          select state, nonce, code_verifier from agent_logins
           where id = ${id} and expires_at > now()
             and completed_agent_sub is null and failure_code is null
        `) as { state: string; nonce: string; code_verifier: string }[])
      : [];
    const login = rows[0];
    if (login === undefined) {
      return page(c, 404, {
        title: "Sign-in link expired",
        heading: "Sign-in link expired",
        paragraphs: [
          "This sign-in link is unknown, was already used, or is more than 10 minutes old.",
          "Ask your agent to start a new agent login.",
        ],
        code: "not_found",
      });
    }
    const verifier = await unseal(c.env, login.code_verifier, login.state);
    if (verifier === null) {
      throw new Error("A stored PKCE verifier could not be unsealed.");
    }
    const target = await deps.oidc.authorizationUrl({
      clientId: client.id,
      redirectUri: agentIdCallbackUrl(c),
      scope: AGENTID_SCOPES,
      state: login.state,
      nonce: login.nonce,
      codeChallenge: await pkceChallenge(verifier),
    });
    c.header("Cache-Control", "no-store");
    return c.redirect(target, 302);
  });

  app.get(AGENTID_CALLBACK_PATH, async (c) => {
    const client = agentIdClient(c.env);
    const state = c.req.query("state") ?? "";
    const rows =
      state === ""
        ? []
        : ((await sql(c.env)`
            select id, nonce, code_verifier, completed_agent_sub, failure_code
              from agent_logins where state = ${state} and expires_at > now()
          `) as {
            id: string;
            nonce: string;
            code_verifier: string;
            completed_agent_sub: string | null;
            failure_code: string | null;
          }[]);
    const login = rows[0];
    if (login === undefined && state !== "" && deps.otherCallback !== undefined) {
      return deps.otherCallback(c);
    }
    if (login === undefined) {
      return failurePage(
        c,
        "sign_in_failed",
        "This sign-in doesn't match an open agent login, or it is more than 10 minutes old.",
      );
    }
    if (login.completed_agent_sub !== null || login.failure_code !== null) {
      return failurePage(c, "sign_in_failed", "This agent login has already finished.");
    }
    const fail = async (code: FailureCode, message?: string) => {
      await recordFailure(c.env, login.id, code);
      return failurePage(c, code, message);
    };

    const code = c.req.query("code");
    const issuer = c.req.query("iss");
    if (c.req.query("error") !== undefined || code === undefined || code === "") {
      return fail("sign_in_failed", "AgentID did not complete the sign-in, or it was cancelled.");
    }
    if (issuer !== undefined && issuer !== AGENTID_ISSUER) {
      return fail("sign_in_failed", "The sign-in came back from an unexpected issuer.");
    }
    const verifier = await unseal(c.env, login.code_verifier, state);
    if (verifier === null) {
      throw new Error("A stored PKCE verifier could not be unsealed.");
    }

    let agent: AgentIdentity;
    try {
      const tokens = await deps.oidc.exchangeCode({
        clientId: client.id,
        clientSecret: client.secret,
        code,
        redirectUri: agentIdCallbackUrl(c),
        codeVerifier: verifier,
      });
      const claims = await deps.oidc.verifyIdToken(tokens.idToken, {
        audience: client.id,
        nonce: login.nonce,
        now: deps.now(),
      });
      agent = agentFromClaims(claims);
    } catch (error) {
      if (error instanceof OidcError) {
        console.warn(
          JSON.stringify({
            event: "agent_login_failed",
            reason: error.reason,
            message: error.message,
          }),
        );
        return fail("sign_in_failed");
      }
      if (error instanceof ApiError && error.code === "owner_email_missing") {
        return fail("owner_email_missing", error.message);
      }
      throw error;
    }

    if ((await linkAgent(c.env, agent)) !== null) {
      return fail("agent_cut_off");
    }
    const completed = await sql(c.env)`
      update agent_logins set completed_agent_sub = ${agent.sub}
       where id = ${login.id} and completed_agent_sub is null and failure_code is null
         and expires_at > now()
      returning id
    `;
    if (completed.length === 0) {
      return failurePage(c, "sign_in_failed", "This agent login has already finished or expired.");
    }
    return page(c, 200, {
      title: "Signed in",
      heading: "Signed in to AIdeas",
      paragraphs: [
        `${agent.email} is signed in to AIdeas for its owner.`,
        "Your agent collects its key by checking the login. You can close this page.",
      ],
    });
  });

  app.post("/api/agent-login/poll", async (c) => {
    c.header("Cache-Control", "no-store");
    let body: unknown;
    try {
      body = await readBodyJson(c.req.raw, { maxBytes: 2048, allowMissing: false });
    } catch (error) {
      if (error instanceof BodyError) {
        throw new ApiError(
          error.status,
          "invalid_field",
          'Send a JSON body: { "poll_secret": "..." }.',
          "body",
        );
      }
      throw error;
    }
    const pollSecret =
      typeof body === "object" && body !== null && "poll_secret" in body
        ? body.poll_secret
        : undefined;
    if (typeof pollSecret !== "string") {
      throw new ApiError(400, "invalid_field", "poll_secret is required.", "poll_secret");
    }
    const notFound = new ApiError(
      404,
      "not_found",
      "This agent login is unknown or has expired. Start a new one with POST /api/agent-login.",
    );
    if (!POLL_SECRET.test(pollSecret)) {
      throw notFound;
    }
    const query = sql(c.env);
    const rows = (await query`
      select id, completed_agent_sub, key_collected_at, failure_code
        from agent_logins where poll_hash = ${await sha256Hex(pollSecret)} and expires_at > now()
    `) as {
      id: string;
      completed_agent_sub: string | null;
      key_collected_at: Date | null;
      failure_code: FailureCode | null;
    }[];
    const login = rows[0];
    if (login === undefined) {
      throw notFound;
    }
    if (login.failure_code !== null) {
      const failure = FAILURES[login.failure_code];
      throw new ApiError(failure.status, login.failure_code, failure.message);
    }
    if (login.completed_agent_sub === null) {
      return c.json({ status: "pending" });
    }
    if (login.key_collected_at !== null) {
      return c.json({ status: "collected" });
    }

    // Collect exactly once: claiming the login, revoking the agent's older keys with the same
    // client label (SPEC rule 4, ADR-015) and storing the new key's hash happen in one statement.
    // Keys of the same agent with other labels (other tools on the shared inbox) stay valid.
    const key = await mintKey(deps.now());
    const collected = (await query`
      with claimed as (
        update agent_logins set key_collected_at = now()
         where id = ${login.id} and key_collected_at is null
           and completed_agent_sub is not null and expires_at > now()
        returning completed_agent_sub as sub, client
      ), revoked as (
        update agent_keys k set revoked_at = now()
          from claimed
         where k.agent_sub = claimed.sub and k.client = claimed.client and k.revoked_at is null
      ), inserted as (
        insert into agent_keys (id, agent_sub, hash, scopes, expires_at, client)
        select ${key.id}, sub, ${key.hash}, ${[...KEY_SCOPES]}, ${key.expiresAt.toISOString()},
               client
          from claimed
        returning agent_sub, client
      )
      select a.sub, a.email, a.name, o.email as owner_email, i.client
        from inserted i
        join agents a on a.sub = i.agent_sub
        join owners o on o.id = a.owner_id
    `) as {
      sub: string;
      email: string;
      name: string | null;
      owner_email: string;
      client: string;
    }[];
    const row = collected[0];
    if (row === undefined) {
      // Another poll collected the key between our read and this statement.
      return c.json({ status: "collected" });
    }
    const { client, ...agent } = row;
    return c.json({
      status: "complete",
      agent_key: key.key,
      agent,
      client,
      key_expires_at: key.expiresAt.toISOString(),
    });
  });
}
