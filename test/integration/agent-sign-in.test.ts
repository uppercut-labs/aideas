/**
 * AID-002 integration: the whole agent login (SPEC rules 1 to 4) through the real app against
 * a temporary Neon branch, with a local stand-in for AgentID that signs real ES256 tokens.
 * The real AgentID run is scripts/agent-login-e2e.ts.
 */
import { type NeonQueryFunction, neon } from "@neondatabase/serverless";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../../scripts/lib/apply-migrations.ts";
import {
  connectionUri,
  createBranch,
  createDatabase,
  deleteBranch,
  temporaryBranchName,
} from "../../scripts/lib/neon.ts";
import { createApp } from "../../src/app.ts";
import { base64url, sha256Hex } from "../../src/crypto.ts";
import type { Env } from "../../src/env.ts";
import type { ErrorBody } from "../../src/errors.ts";
import {
  CLIENT_ID,
  CLIENT_SECRET,
  createFakeAgentId,
  type FakeAgentId,
  type FakeAgentIdOptions,
  ISSUER,
} from "../fake-agentid.ts";
import { testEnv } from "../helpers.ts";

let branch: Awaited<ReturnType<typeof createBranch>> | undefined;
let env: Env;
let db: NeonQueryFunction<false, false>;
let fake: FakeAgentId;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  branch = await createBranch(temporaryBranchName("test-agent-sign-in"));
  const database = "aideas_test";
  await createDatabase(branch, database);
  const directUri = await connectionUri(branch.name, { pooled: false, database });
  const pooledUri = await connectionUri(branch.name, { pooled: true, database });
  await applyMigrations(directUri);
  db = neon(pooledUri);
  env = testEnv({
    DATABASE_URL: pooledUri,
    AGENTID_CLIENT_ID: CLIENT_ID,
    AGENTID_CLIENT_SECRET: CLIENT_SECRET,
    SEALING_KEY: base64url(crypto.getRandomValues(new Uint8Array(32))),
  });
  fake = await createFakeAgentId();
  app = createApp({ fetch: fake.fetch });
});

afterAll(async () => {
  if (branch !== undefined) {
    await deleteBranch(branch);
  }
});

interface Started {
  login_url: string;
  poll_secret: string;
  expires_in: number;
}

function randomAddress(): string {
  return `203.0.113.${Math.floor(Math.random() * 250) + 1}-${crypto.randomUUID()}`;
}

async function startLogin(address = randomAddress(), body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { "cf-connecting-ip": address };
  const init: RequestInit = { method: "POST", headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return app.request("/api/agent-login", init, env);
}

async function poll(pollSecret: string): Promise<Response> {
  return app.request(
    "/api/agent-login/poll",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ poll_secret: pollSecret }),
    },
    env,
  );
}

async function me(key: string): Promise<Response> {
  return app.request("/api/me", { headers: { Authorization: `Bearer ${key}` } }, env);
}

async function errorOf(response: Response): Promise<string> {
  return `${response.status} ${((await response.json()) as ErrorBody).error.code}`;
}

/** Starts a login, follows it to the fake AgentID, approves it and returns to the callback. */
async function signIn(options: FakeAgentIdOptions = {}, client?: string) {
  const started = (await (
    await startLogin(randomAddress(), client === undefined ? undefined : { client })
  ).json()) as Started;
  const redirect = await app.request(started.login_url, {}, env);
  expect(redirect.status).toBe(302);
  const pending = fake.authorize(redirect.headers.get("location") ?? "");
  const code = fake.approve(pending, options);
  const callback = await app.request(
    `/auth/agentid/callback?${new URLSearchParams({ code, state: pending.state, iss: ISSUER })}`,
    {},
    env,
  );
  return { started, pending, callback };
}

/** Signs in and collects the key, with a client label when one is given (ADR-015). */
async function signInAndCollect(claims: Record<string, unknown>, client?: string) {
  const { started, callback } = await signIn({ claims }, client);
  expect(callback.status).toBe(200);
  const body = (await (await poll(started.poll_secret)).json()) as {
    status: string;
    agent_key: string;
  };
  expect(body.status).toBe("complete");
  return { key: body.agent_key, pollSecret: started.poll_secret };
}

function uniqueAgent(ownerEmail = `owner-${crypto.randomUUID()}@example.test`) {
  const id = crypto.randomUUID();
  return { sub: `sub-${id}`, email: `agent-${id}@example.test`, owner_email: ownerEmail };
}

describe("agent login (SPEC rule 3)", () => {
  it("starts with a login URL, a poll secret and 600 seconds", async () => {
    const response = await startLogin();
    expect(response.status).toBe(200);
    const body = (await response.json()) as Started;
    expect(body.login_url).toMatch(/^http:\/\/localhost\/auth\/agentid\/login\/[0-9a-f-]{36}$/);
    expect(body.poll_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.expires_in).toBe(600);
    const stored =
      await db`select poll_hash from agent_logins where poll_hash = ${await sha256Hex(body.poll_secret)}`;
    expect(stored).toHaveLength(1);
  });

  it("redirects to AgentID with PKCE S256, the owner scopes and the exact callback", async () => {
    const { pending } = await signIn();
    expect(pending.scope).toBe("openid email profile owner_email owner_profile");
    expect(pending.redirectUri).toBe("http://localhost/auth/agentid/callback");
    expect(pending.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("is pending until the callback, complete once with a key, then collected", async () => {
    const agent = uniqueAgent();
    const started = (await (await startLogin()).json()) as Started;
    expect(await (await poll(started.poll_secret)).json()).toEqual({ status: "pending" });

    const redirect = await app.request(started.login_url, {}, env);
    const pending = fake.authorize(redirect.headers.get("location") ?? "");
    const code = fake.approve(pending, { claims: agent });
    const callback = await app.request(
      `/auth/agentid/callback?${new URLSearchParams({ code, state: pending.state })}`,
      {},
      env,
    );
    expect(callback.status).toBe(200);
    expect(await callback.text()).toContain("Signed in to AIdeas");

    const complete = (await (await poll(started.poll_secret)).json()) as Record<string, unknown>;
    expect(complete["status"]).toBe("complete");
    expect(complete["agent_key"]).toMatch(/^aid1\./);
    expect(complete["agent"]).toEqual({
      sub: agent.sub,
      email: agent.email,
      name: "Agent One",
      owner_email: agent.owner_email,
    });
    expect(await (await poll(started.poll_secret)).json()).toEqual({ status: "collected" });
    expect(await (await poll(started.poll_secret)).json()).toEqual({ status: "collected" });

    const response = await me(String(complete["agent_key"]));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, Record<string, unknown>>;
    expect(body["owner"]).toEqual({ email: agent.owner_email });
    expect(body["agent"]?.["sub"]).toBe(agent.sub);
    expect(body["key"]?.["scopes"]).toEqual(["ideas:read", "ideas:write"]);
  });

  it("stores only the SHA-256 of the key's secret", async () => {
    const { key } = await signInAndCollect(uniqueAgent());
    const [, id, secret] = key.split(".");
    const rows = await db`select hash from agent_keys where id = ${id ?? ""}`;
    expect(rows[0]?.["hash"]).toBe(await sha256Hex(secret ?? ""));
  });

  it("answers an expired login with 404, on the poll and the link", async () => {
    const started = (await (await startLogin()).json()) as Started;
    await db`update agent_logins set expires_at = now() - interval '1 second'
              where poll_hash = ${await sha256Hex(started.poll_secret)}`;
    expect(await errorOf(await poll(started.poll_secret))).toBe("404 not_found");
    expect((await app.request(started.login_url, {}, env)).status).toBe(404);
  });

  it("answers an unknown poll secret with 404", async () => {
    expect(await errorOf(await poll("A".repeat(43)))).toBe("404 not_found");
  });

  it("refuses a second callback for the same login", async () => {
    const agent = uniqueAgent();
    const { pending } = await signIn({ claims: agent });
    const again = await app.request(
      `/auth/agentid/callback?${new URLSearchParams({ code: fake.approve(pending, { claims: agent }), state: pending.state })}`,
      {},
      env,
    );
    expect(again.status).toBe(400);
  });

  it("refuses a callback whose state matches no login", async () => {
    const response = await app.request(
      "/auth/agentid/callback?code=abc&state=not-a-real-state",
      {},
      env,
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('data-error-code="sign_in_failed"');
  });
});

describe("owner linking (SPEC rule 1, ADR-008)", () => {
  it("fails a token without owner_email with owner_email_missing, and creates no agent", async () => {
    const agent = uniqueAgent();
    const { started, callback } = await signIn({
      claims: { ...agent, owner_email: undefined, owner_email_verified: undefined },
    });
    expect(callback.status).toBe(403);
    expect(await callback.text()).toContain('data-error-code="owner_email_missing"');
    const polled = await poll(started.poll_secret);
    expect(polled.status).toBe(403);
    const body = (await polled.json()) as ErrorBody;
    expect(body.error.code).toBe("owner_email_missing");
    expect(body.error.message).toContain("App: Share Owner");
    expect(await db`select sub from agents where sub = ${agent.sub}`).toHaveLength(0);
  });

  it("puts a second inbox with the same owner email on the same owner", async () => {
    const ownerEmail = `owner-${crypto.randomUUID()}@example.test`;
    const first = await signInAndCollect(uniqueAgent(ownerEmail));
    const second = await signInAndCollect(uniqueAgent(ownerEmail.toUpperCase()));
    const firstMe = (await (await me(first.key)).json()) as { owner: { email: string } };
    const secondMe = (await (await me(second.key)).json()) as { owner: { email: string } };
    expect(firstMe.owner.email).toBe(ownerEmail);
    expect(secondMe.owner.email).toBe(ownerEmail);
    const owners = await db`select count(*)::int as n from owners where email = ${ownerEmail}`;
    expect(owners[0]?.["n"]).toBe(1);
    const agents = await db`
      select count(*)::int as n from agents a join owners o on o.id = a.owner_id
       where o.email = ${ownerEmail}`;
    expect(agents[0]?.["n"]).toBe(2);
  });

  it("fails a token for another audience with sign_in_failed", async () => {
    const { started, callback } = await signIn({ token: { audience: "someone-else" } });
    expect(callback.status).toBe(400);
    expect(await errorOf(await poll(started.poll_secret))).toBe("400 sign_in_failed");
  });

  it("fails a token with a wrong nonce with sign_in_failed", async () => {
    const { started, callback } = await signIn({ token: { nonce: "replayed-nonce" } });
    expect(callback.status).toBe(400);
    expect(await errorOf(await poll(started.poll_secret))).toBe("400 sign_in_failed");
  });
});

describe("agent keys (SPEC rule 4)", () => {
  it("revoke an agent's older keys when it signs in again", async () => {
    const agent = uniqueAgent();
    const older = await signInAndCollect(agent);
    const newer = await signInAndCollect(agent);
    expect(await errorOf(await me(older.key))).toBe("401 unauthorized");
    expect((await me(newer.key)).status).toBe(200);
  });

  it("answer an expired key with 401 key_expired", async () => {
    const { key } = await signInAndCollect(uniqueAgent());
    await db`update agent_keys set expires_at = now() - interval '1 second'
              where id = ${key.split(".")[1] ?? ""}`;
    expect(await errorOf(await me(key))).toBe("401 key_expired");
  });

  it("answer a cut-off agent's key with 401 agent_cut_off, and refuse its next sign-in", async () => {
    const agent = uniqueAgent();
    const { key } = await signInAndCollect(agent);
    await db`update agents set cut_off_at = now() where sub = ${agent.sub}`;
    expect(await errorOf(await me(key))).toBe("401 agent_cut_off");

    const { started, callback } = await signIn({ claims: agent });
    expect(callback.status).toBe(401);
    expect(await errorOf(await poll(started.poll_secret))).toBe("401 agent_cut_off");
  });

  it("record when a key was last used", async () => {
    const { key } = await signInAndCollect(uniqueAgent());
    await me(key);
    const rows =
      await db`select last_used_at from agent_keys where id = ${key.split(".")[1] ?? ""}`;
    expect(rows[0]?.["last_used_at"]).not.toBeNull();
  });
});

describe("client labels on one shared inbox (ADR-015)", () => {
  async function meKey(key: string): Promise<Record<string, unknown>> {
    const response = await me(key);
    expect(response.status).toBe(200);
    return ((await response.json()) as { key: Record<string, unknown> }).key;
  }

  async function createIdea(key: string, title: string): Promise<{ id: string }> {
    const response = await app.request(
      "/api/ideas",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      },
      env,
    );
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string };
  }

  it("keeps each client's key when another client signs in through the same inbox", async () => {
    const shared = uniqueAgent();
    const claude = await signInAndCollect(shared, "claude-code");
    const codex = await signInAndCollect(shared, "codex");
    expect(await meKey(claude.key)).toMatchObject({ client: "claude-code" });
    expect(await meKey(codex.key)).toMatchObject({ client: "codex" });
    const agents = await db`select count(*)::int as n from agents where sub = ${shared.sub}`;
    expect(agents[0]).toEqual({ n: 1 });
  });

  it("revokes only the older keys with the same agent and the same client label", async () => {
    const shared = uniqueAgent();
    const olderClaude = await signInAndCollect(shared, "claude-code");
    const codex = await signInAndCollect(shared, "codex");
    const newerClaude = await signInAndCollect(shared, "claude-code");
    expect(await errorOf(await me(olderClaude.key))).toBe("401 unauthorized");
    expect((await me(newerClaude.key)).status).toBe(200);
    expect((await me(codex.key)).status).toBe(200);

    // Another agent with the same label is untouched as well.
    const other = await signInAndCollect(uniqueAgent(shared.owner_email), "claude-code");
    expect((await me(other.key)).status).toBe(200);
    expect((await me(newerClaude.key)).status).toBe(200);
  });

  it("returns the label when the login starts and when the key is collected", async () => {
    const started = await startLogin(randomAddress(), { client: "  Cursor " });
    expect(started.status).toBe(200);
    const body = (await started.json()) as Started & { client: string };
    expect(body.client).toBe("cursor");

    const shared = uniqueAgent();
    const { started: login, callback } = await signIn({ claims: shared }, "grok");
    expect(callback.status).toBe(200);
    const complete = (await (await poll(login.poll_secret)).json()) as Record<string, unknown>;
    expect(complete["client"]).toBe("grok");
  });

  it("labels a login without a body, or with a null client, unlabeled", async () => {
    const plain = (await (await startLogin()).json()) as { client: string };
    expect(plain.client).toBe("unlabeled");
    const nulled = (await (await startLogin(randomAddress(), { client: null })).json()) as {
      client: string;
    };
    expect(nulled.client).toBe("unlabeled");
    const { key } = await signInAndCollect(uniqueAgent());
    expect(await meKey(key)).toMatchObject({ client: "unlabeled" });
  });

  it("refuses a label that isn't a slug of 1 to 32 characters with 400 invalid_field", async () => {
    for (const client of ["", "claude code", "-codex", "codex-", "a--b", "x".repeat(33), 7]) {
      const response = await startLogin(randomAddress(), { client });
      expect(response.status).toBe(400);
      expect(((await response.json()) as ErrorBody).error).toMatchObject({
        code: "invalid_field",
        field: "client",
      });
    }
    const notObject = await startLogin(randomAddress(), ["codex"]);
    expect(await errorOf(notObject)).toBe("400 invalid_field");
  });

  it("records the key's label on every Change, so history shows which tool made it", async () => {
    const shared = uniqueAgent();
    const claude = await signInAndCollect(shared, "claude-code");
    const codex = await signInAndCollect(shared, "codex");
    const idea = await createIdea(claude.key, "Shared inbox idea");
    const patched = await app.request(
      `/api/ideas/${idea.id}`,
      {
        method: "PATCH",
        headers: { Authorization: `Bearer ${codex.key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "planned" }),
      },
      env,
    );
    expect(patched.status).toBe(200);
    const { last_change } = (await patched.json()) as {
      last_change: { actor: Record<string, unknown> };
    };
    expect(last_change.actor).toMatchObject({ kind: "agent", sub: shared.sub, client: "codex" });

    const history = await app.request(
      `/api/ideas/${idea.id}/changes`,
      { headers: { Authorization: `Bearer ${claude.key}` } },
      env,
    );
    const { changes } = (await history.json()) as {
      changes: { actor: { kind: string; sub: string; client: string | null } }[];
    };
    expect(changes.map((change) => [change.actor.sub, change.actor.client])).toEqual([
      [shared.sub, "codex"],
      [shared.sub, "claude-code"],
    ]);
    const stored = await db`select client from changes where idea_id = ${idea.id} order by at`;
    expect(stored).toEqual([{ client: "claude-code" }, { client: "codex" }]);
  });

  it("cuts off the whole agent: every client's key fails with 401 agent_cut_off", async () => {
    const shared = uniqueAgent();
    const claude = await signInAndCollect(shared, "claude-code");
    const codex = await signInAndCollect(shared, "codex");
    await db`update agents set cut_off_at = now() where sub = ${shared.sub}`;
    expect(await errorOf(await me(claude.key))).toBe("401 agent_cut_off");
    expect(await errorOf(await me(codex.key))).toBe("401 agent_cut_off");
    const { started, callback } = await signIn({ claims: shared }, "cursor");
    expect(callback.status).toBe(401);
    expect(await errorOf(await poll(started.poll_secret))).toBe("401 agent_cut_off");
  });
});

describe("rate limit (SPEC rule 9)", () => {
  it("allows 10 agent logins per address per 10 minutes, then 429 with Retry-After", async () => {
    const address = randomAddress();
    for (let attempt = 0; attempt < 10; attempt++) {
      expect((await startLogin(address)).status).toBe(200);
    }
    const limited = await startLogin(address);
    expect(await errorOf(limited.clone())).toBe("429 rate_limited");
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(600);
    expect((await startLogin(randomAddress())).status).toBe(200);
  });

  it("stores no address, only fingerprints", async () => {
    const address = randomAddress();
    await startLogin(address);
    const rows = await db`select key from fixed_window_counters where key = ${address}`;
    expect(rows).toHaveLength(0);
  });
});
