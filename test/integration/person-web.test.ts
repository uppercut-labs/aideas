/**
 * AID-004 integration: a person signed in on the web (Neon Auth, here the stand-in in
 * test/fake-person-auth.ts) sees and edits the ideas their agents keep, deletes ideas and cuts
 * off agents, through the real app against a temporary Neon branch. Agents sign in through the
 * real agent login with the local stand-in for AgentID. Synthetic addresses only.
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
import type { AgentSummary } from "../../src/agents.ts";
import { createApp } from "../../src/app.ts";
import { base64url } from "../../src/crypto.ts";
import type { Env } from "../../src/env.ts";
import type { ErrorBody } from "../../src/errors.ts";
import type { Change, Idea } from "../../src/ideas.ts";
import { CLIENT_ID, CLIENT_SECRET, createFakeAgentId, type FakeAgentId } from "../fake-agentid.ts";
import { createFakePersonAuth, type FakePersonAuth } from "../fake-person-auth.ts";
import { testEnv } from "../helpers.ts";

const ORIGIN = "http://localhost";

let branch: Awaited<ReturnType<typeof createBranch>> | undefined;
let env: Env;
let db: NeonQueryFunction<false, false>;
let fake: FakeAgentId;
let people: FakePersonAuth;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  branch = await createBranch(temporaryBranchName("test-person-web"));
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
  people = createFakePersonAuth();
  app = createApp({ fetch: fake.fetch, personAuth: people });
});

afterAll(async () => {
  if (branch !== undefined) {
    await deleteBranch(branch);
  }
});

interface Agent {
  key: string;
  sub: string;
  email: string;
  name: string;
}

/**
 * Signs an agent in through the agent login and collects its key (SPEC rule 3). With `client` it
 * labels the key (ADR-015); with `as` it signs in as that existing agent (the shared inbox).
 */
async function signInAgent(
  ownerEmail: string,
  name: string,
  options: { client?: string; as?: Agent } = {},
): Promise<Agent> {
  const id = crypto.randomUUID();
  const claims =
    options.as === undefined
      ? { sub: `sub-${id}`, email: `agent-${id}@example.test`, name }
      : { sub: options.as.sub, email: options.as.email, name: options.as.name };
  const headers: Record<string, string> = { "cf-connecting-ip": `198.51.100.2-${id}` };
  const init: RequestInit = { method: "POST", headers };
  if (options.client !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify({ client: options.client });
  }
  const started = (await (await app.request("/api/agent-login", init, env)).json()) as {
    login_url: string;
    poll_secret: string;
  };
  const redirect = await app.request(started.login_url, {}, env);
  const pending = fake.authorize(redirect.headers.get("location") ?? "");
  const code = fake.approve(pending, { claims: { ...claims, owner_email: ownerEmail } });
  const callback = await app.request(
    `/auth/agentid/callback?${new URLSearchParams({ code, state: pending.state })}`,
    {},
    env,
  );
  expect(callback.status).toBe(200);
  const polled = (await (
    await app.request(
      "/api/agent-login/poll",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ poll_secret: started.poll_secret }),
      },
      env,
    )
  ).json()) as { status: string; agent_key: string };
  expect(polled.status).toBe("complete");
  return { key: polled.agent_key, ...claims };
}

function newOwner(): string {
  return `owner-${crypto.randomUUID()}@example.test`;
}

async function asAgent(
  agent: Agent,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${agent.key}` };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return app.request(path, init, env);
}

/** A person's request with their session cookie, from an AIdeas page (Origin set). */
async function asPerson(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { cookie, Origin: ORIGIN };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return app.request(path, init, env);
}

async function json<T>(response: Response, status = 200): Promise<T> {
  expect(response.status).toBe(status);
  return (await response.json()) as T;
}

async function errorOf(response: Response): Promise<string> {
  return `${response.status} ${((await response.json()) as ErrorBody).error.code}`;
}

async function createAs(agent: Agent, title: string): Promise<Idea> {
  return json<Idea>(await asAgent(agent, "POST", "/api/ideas", { title }), 201);
}

describe("signing in with the owner's email (AID-004 acceptance 1, SPEC success criterion 3)", () => {
  it("shows the ideas the owner's agents created, with the agent behind each change", async () => {
    const owner = newOwner();
    const first = await signInAgent(owner, "Agent One");
    const second = await signInAgent(owner, "Agent Two");
    const a = await createAs(first, "Plant shop");
    const b = await createAs(second, "Combo trainer");
    const stranger = await signInAgent(newOwner(), "Someone Else's Agent");
    await createAs(stranger, "Not yours");

    // The person's email differs only in case: it still selects the same owner (ADR-008).
    const cookie = people.signIn({ email: owner.toUpperCase() });
    const me = await json<{ owner: { email: string }; person: { email: string } }>(
      await asPerson(cookie, "GET", "/api/me"),
    );
    expect(me).toEqual({ owner: { email: owner }, person: { email: owner } });

    const { ideas } = await json<{ ideas: Idea[] }>(await asPerson(cookie, "GET", "/api/ideas"));
    expect(ideas.map((idea) => idea.id).sort()).toEqual([a.id, b.id].sort());
    const byId = new Map(ideas.map((idea) => [idea.id, idea]));
    expect(byId.get(a.id)?.last_change?.actor).toEqual({
      kind: "agent",
      sub: first.sub,
      email: first.email,
      name: "Agent One",
      client: "unlabeled",
    });
    expect(byId.get(b.id)?.last_change?.actor).toMatchObject({ kind: "agent", sub: second.sub });

    const persons = await db`select owner_id, email from persons`;
    expect(persons.filter((row) => row["email"] === owner)).toHaveLength(1);
  });

  it("lets the person edit an idea; the agents see it, and the Change names the person", async () => {
    const owner = newOwner();
    const agent = await signInAgent(owner, "Agent One");
    const idea = await createAs(agent, "Weekend game");
    const cookie = people.signIn({ email: owner });
    const updated = await json<Idea>(
      await asPerson(cookie, "PATCH", `/api/ideas/${idea.id}`, {
        status: "planned",
        tags: ["Game", "weekend"],
        links: [{ label: "Doc", url: "https://example.test/doc" }],
      }),
    );
    expect(updated).toMatchObject({ status: "planned", tags: ["game", "weekend"] });
    expect(updated.last_change?.actor).toEqual({ kind: "person", email: owner });

    const seen = await json<Idea>(await asAgent(agent, "GET", `/api/ideas/${idea.id}`));
    expect(seen.status).toBe("planned");
    const { changes } = await json<{ changes: Change[] }>(
      await asPerson(cookie, "GET", `/api/ideas/${idea.id}/changes`),
    );
    expect(changes.map((change) => change.actor.kind)).toEqual(["person", "agent"]);
    expect(changes[0]?.summary).toBe("Changed status to Planned, tags and links.");
  });

  it("creates the owner for a person who signs in before any agent", async () => {
    const cookie = people.signIn({ email: newOwner() });
    const { ideas } = await json<{ ideas: Idea[] }>(await asPerson(cookie, "GET", "/api/ideas"));
    expect(ideas).toEqual([]);
    const { agents } = await json<{ agents: AgentSummary[] }>(
      await asPerson(cookie, "GET", "/api/agents"),
    );
    expect(agents).toEqual([]);
  });

  it("needs this site's Origin for a person's change, but not for an agent's", async () => {
    const owner = newOwner();
    const agent = await signInAgent(owner, "Agent One");
    const idea = await createAs(agent, "Origin check");
    const cookie = people.signIn({ email: owner });
    const response = await app.request(
      `/api/ideas/${idea.id}`,
      {
        method: "PATCH",
        headers: { cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "done" }),
      },
      env,
    );
    expect(await errorOf(response)).toBe("403 forbidden");
    expect(
      (await asAgent(agent, "PATCH", `/api/ideas/${idea.id}`, { status: "done" })).status,
    ).toBe(200);
  });
});

describe("deleting on the web (SPEC rule 7)", () => {
  it("soft-deletes for the person, hides the idea everywhere, and records the Change", async () => {
    const owner = newOwner();
    const agent = await signInAgent(owner, "Agent One");
    const idea = await createAs(agent, "Delete me");
    const cookie = people.signIn({ email: owner });

    const deleted = await json<{ id: string; deleted_at: string; removed_after: string }>(
      await asPerson(cookie, "DELETE", `/api/ideas/${idea.id}`),
    );
    expect(deleted.id).toBe(idea.id);
    const days = (Date.parse(deleted.removed_after) - Date.parse(deleted.deleted_at)) / 86_400_000;
    expect(days).toBe(30);

    expect(await errorOf(await asPerson(cookie, "GET", `/api/ideas/${idea.id}`))).toBe(
      "404 not_found",
    );
    expect(await errorOf(await asAgent(agent, "GET", `/api/ideas/${idea.id}`))).toBe(
      "404 not_found",
    );
    expect(
      (await json<{ ideas: Idea[] }>(await asAgent(agent, "GET", "/api/ideas"))).ideas,
    ).toEqual([]);
    expect(await errorOf(await asPerson(cookie, "DELETE", `/api/ideas/${idea.id}`))).toBe(
      "404 not_found",
    );
    const rows = await db`
      select summary, actor_kind from changes where idea_id = ${idea.id} order by at desc`;
    expect(rows[0]).toEqual({ summary: 'Deleted "Delete me".', actor_kind: "person" });
  });

  it("still refuses an agent's delete, and 404s another owner's idea for the person", async () => {
    const agent = await signInAgent(newOwner(), "Agent One");
    const idea = await createAs(agent, "Not the person's");
    expect(await errorOf(await asAgent(agent, "DELETE", `/api/ideas/${idea.id}`))).toBe(
      "403 forbidden",
    );
    const other = people.signIn({ email: newOwner() });
    expect(await errorOf(await asPerson(other, "DELETE", `/api/ideas/${idea.id}`))).toBe(
      "404 not_found",
    );
    expect((await asAgent(agent, "GET", `/api/ideas/${idea.id}`)).status).toBe(200);
  });

  it("removes ideas deleted more than 30 days ago, with their links and Changes", async () => {
    const owner = newOwner();
    const agent = await signInAgent(owner, "Agent One");
    const old = await createAs(agent, "Deleted long ago");
    await asAgent(agent, "PATCH", `/api/ideas/${old.id}`, {
      links: [{ label: "Live", url: "https://example.test" }],
    });
    await db`update ideas set deleted_at = now() - interval '31 days' where id = ${old.id}`;
    const recent = await createAs(agent, "Deleted now");
    const cookie = people.signIn({ email: owner });
    expect((await asPerson(cookie, "DELETE", `/api/ideas/${recent.id}`)).status).toBe(200);

    expect(await db`select id from ideas where id = ${old.id}`).toEqual([]);
    expect(await db`select id from links where idea_id = ${old.id}`).toEqual([]);
    expect(await db`select id from changes where idea_id = ${old.id}`).toEqual([]);
    expect(await db`select id from ideas where id = ${recent.id}`).toHaveLength(1);
  });
});

describe("the Agents page and cutting off (AID-004 acceptance 2, SPEC rule 4)", () => {
  it("lists the owner's agents with their last use, and refuses agents", async () => {
    const owner = newOwner();
    const first = await signInAgent(owner, "Agent One");
    const second = await signInAgent(owner, "Agent Two");
    await signInAgent(newOwner(), "Someone Else's Agent");
    await asAgent(second, "GET", "/api/ideas");
    const cookie = people.signIn({ email: owner });

    const { agents } = await json<{ agents: AgentSummary[] }>(
      await asPerson(cookie, "GET", "/api/agents"),
    );
    expect(agents.map((agent) => agent.sub)).toEqual([second.sub, first.sub]);
    expect(agents[0]).toMatchObject({ email: second.email, name: "Agent Two", cut_off_at: null });
    expect(Date.parse(agents[0]?.key_expires_at ?? "")).toBeGreaterThan(Date.now());
    expect(Date.parse(agents[0]?.last_seen_at ?? "")).toBeGreaterThanOrEqual(
      Date.parse(agents[1]?.last_seen_at ?? ""),
    );

    expect(await errorOf(await asAgent(first, "GET", "/api/agents"))).toBe("403 forbidden");
    expect(await errorOf(await asAgent(first, "POST", `/api/agents/${second.sub}/cut-off`))).toBe(
      "403 forbidden",
    );
  });

  it("cuts an agent off: its next API call is 401 agent_cut_off, and the others keep working", async () => {
    const owner = newOwner();
    const doomed = await signInAgent(owner, "Agent One");
    const kept = await signInAgent(owner, "Agent Two");
    const cookie = people.signIn({ email: owner });
    expect((await asAgent(doomed, "GET", "/api/ideas")).status).toBe(200);

    const { agent } = await json<{ agent: AgentSummary }>(
      await asPerson(cookie, "POST", `/api/agents/${encodeURIComponent(doomed.sub)}/cut-off`),
    );
    expect(agent.sub).toBe(doomed.sub);
    expect(agent.cut_off_at).not.toBeNull();
    expect(agent.key_expires_at).toBeNull();

    expect(await errorOf(await asAgent(doomed, "GET", "/api/ideas"))).toBe("401 agent_cut_off");
    expect(await errorOf(await asAgent(doomed, "GET", "/api/me"))).toBe("401 agent_cut_off");
    expect((await asAgent(kept, "GET", "/api/ideas")).status).toBe(200);

    // Cutting off again keeps the first time; the list shows the agent as cut off, last.
    const again = await json<{ agent: AgentSummary }>(
      await asPerson(cookie, "POST", `/api/agents/${encodeURIComponent(doomed.sub)}/cut-off`),
    );
    expect(again.agent.cut_off_at).toBe(agent.cut_off_at);
    const { agents } = await json<{ agents: AgentSummary[] }>(
      await asPerson(cookie, "GET", "/api/agents"),
    );
    expect(agents.map((row) => [row.sub, row.cut_off_at !== null])).toEqual([
      [kept.sub, false],
      [doomed.sub, true],
    ]);

    // Its keys are revoked too, and a new sign-in is refused (agent-login.ts).
    const keys = await db`
      select count(*)::int as open from agent_keys
       where agent_sub = ${doomed.sub} and revoked_at is null`;
    expect(keys[0]).toEqual({ open: 0 });
  });

  it("answers 404 for another owner's agent and changes nothing", async () => {
    const theirs = await signInAgent(newOwner(), "Their Agent");
    const cookie = people.signIn({ email: newOwner() });
    expect(
      await errorOf(
        await asPerson(cookie, "POST", `/api/agents/${encodeURIComponent(theirs.sub)}/cut-off`),
      ),
    ).toBe("404 not_found");
    expect((await asAgent(theirs, "GET", "/api/ideas")).status).toBe(200);
  });
});

describe("one shared inbox with a key per client (ADR-015)", () => {
  it("lists each client's working key, and revokes one without touching the others", async () => {
    const owner = newOwner();
    const claude = await signInAgent(owner, "Shared Agent", { client: "claude-code" });
    const codex = await signInAgent(owner, "Shared Agent", { client: "codex", as: claude });
    await asAgent(codex, "GET", "/api/ideas");
    const cookie = people.signIn({ email: owner });

    const { agents } = await json<{ agents: AgentSummary[] }>(
      await asPerson(cookie, "GET", "/api/agents"),
    );
    expect(agents).toHaveLength(1);
    expect(agents[0]?.keys.map((key) => key.client)).toEqual(["codex", "claude-code"]);
    const codexKey = agents[0]?.keys.find((key) => key.client === "codex");
    expect(codexKey?.id).toBe(codex.key.split(".")[1]);
    expect(codexKey?.last_used_at).not.toBeNull();

    // An agent can't revoke keys; another owner's person gets 404.
    const path = `/api/agents/${encodeURIComponent(claude.sub)}/keys/${codexKey?.id}/revoke`;
    expect(await errorOf(await asAgent(claude, "POST", path))).toBe("403 forbidden");
    const stranger = people.signIn({ email: newOwner() });
    expect(await errorOf(await asPerson(stranger, "POST", path))).toBe("404 not_found");
    expect((await asAgent(codex, "GET", "/api/ideas")).status).toBe(200);

    const { agent } = await json<{ agent: AgentSummary }>(await asPerson(cookie, "POST", path));
    expect(agent.cut_off_at).toBeNull();
    expect(agent.keys.map((key) => key.client)).toEqual(["claude-code"]);
    expect(await errorOf(await asAgent(codex, "GET", "/api/ideas"))).toBe("401 unauthorized");
    expect((await asAgent(claude, "GET", "/api/ideas")).status).toBe(200);

    // Revoking it again changes nothing; an unknown key is 404. The tool may sign in again.
    expect((await asPerson(cookie, "POST", path)).status).toBe(200);
    expect(
      await errorOf(
        await asPerson(
          cookie,
          "POST",
          `/api/agents/${encodeURIComponent(claude.sub)}/keys/${crypto.randomUUID()}/revoke`,
        ),
      ),
    ).toBe("404 not_found");
    const again = await signInAgent(owner, "Shared Agent", { client: "codex", as: claude });
    expect((await asAgent(again, "GET", "/api/ideas")).status).toBe(200);
  });

  it("shows the client label on the person's view of each Change", async () => {
    const owner = newOwner();
    const claude = await signInAgent(owner, "Shared Agent", { client: "claude-code" });
    const codex = await signInAgent(owner, "Shared Agent", { client: "codex", as: claude });
    const idea = await createAs(claude, "Labelled idea");
    await asAgent(codex, "PATCH", `/api/ideas/${idea.id}`, { next_step: "Try it" });
    const cookie = people.signIn({ email: owner });
    await asPerson(cookie, "PATCH", `/api/ideas/${idea.id}`, { status: "planned" });

    const { changes } = await json<{ changes: Change[] }>(
      await asPerson(cookie, "GET", `/api/ideas/${idea.id}/changes`),
    );
    expect(changes.map((change) => change.actor)).toEqual([
      { kind: "person", email: owner },
      {
        kind: "agent",
        sub: claude.sub,
        email: claude.email,
        name: "Shared Agent",
        client: "codex",
      },
      {
        kind: "agent",
        sub: claude.sub,
        email: claude.email,
        name: "Shared Agent",
        client: "claude-code",
      },
    ]);
  });
});

describe("sign-in links (the Neon Auth pass-through)", () => {
  it("sends only the email to Neon, with this site's own pages as the landing URLs", async () => {
    const before = people.proxied.length;
    const response = await app.request(
      "/api/auth/sign-in/magic-link",
      {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "Content-Type": "application/json",
          "cf-connecting-ip": "203.0.113.50",
        },
        body: JSON.stringify({
          email: "  Person@Example.test ",
          callbackURL: "https://evil.example.test/steal",
        }),
      },
      env,
    );
    expect(response.status).toBe(200);
    const sent = people.proxied.slice(before);
    expect(sent.map((entry) => entry.path)).toEqual(["sign-in/magic-link"]);
    expect(await sent[0]?.request.json()).toEqual({
      email: "person@example.test",
      callbackURL: `${ORIGIN}/ideas`,
      newUserCallbackURL: `${ORIGIN}/ideas`,
      errorCallbackURL: `${ORIGIN}/sign-in`,
    });
  });

  it("allows 5 links per email per 10 minutes, then 429 with Retry-After", async () => {
    const email = `limit-${crypto.randomUUID()}@example.test`;
    const send = (ip: string) =>
      app.request(
        "/api/auth/sign-in/magic-link",
        {
          method: "POST",
          headers: { Origin: ORIGIN, "Content-Type": "application/json", "cf-connecting-ip": ip },
          body: JSON.stringify({ email }),
        },
        env,
      );
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await send(`203.0.113.${100 + attempt}`)).status).toBe(200);
    }
    const limited = await send("203.0.113.200");
    expect(await errorOf(limited.clone())).toBe("429 rate_limited");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
