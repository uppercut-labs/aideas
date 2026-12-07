/**
 * AID-005 integration: the MCP connector end to end through the real app against a temporary
 * Neon branch, with the local stand-in for AgentID (test/fake-agentid.ts), the stand-in for Neon
 * Auth (test/fake-person-auth.ts) and an in-memory KV. A scripted MCP client (test/mcp-client.ts)
 * registers, signs in through both branches, calls every tool, and checks revocation and
 * cut-off. Synthetic names and addresses only.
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
import { DOCUMENTED_MCP_TOOLS } from "../../src/agent-guide.ts";
import type { AgentSummary, GrantSummary } from "../../src/agents.ts";
import { createApp } from "../../src/app.ts";
import { base64url } from "../../src/crypto.ts";
import type { Env } from "../../src/env.ts";
import type { Change, Idea } from "../../src/ideas.ts";
import { CLIENT_ID, CLIENT_SECRET, createFakeAgentId, type FakeAgentId } from "../fake-agentid.ts";
import { createFakePersonAuth, type FakePersonAuth } from "../fake-person-auth.ts";
import { testEnv } from "../helpers.ts";
import {
  authorizationRequest,
  CookieJar,
  callTool,
  consentHandle,
  decide,
  exchangeCode,
  mcpRequest,
  ORIGIN,
  type RegisteredClient,
  refresh,
  registerClient,
  rpcResult,
  type Tokens,
} from "../mcp-client.ts";

let branch: Awaited<ReturnType<typeof createBranch>> | undefined;
let env: Env;
let db: NeonQueryFunction<false, false>;
let fake: FakeAgentId;
let people: FakePersonAuth;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  branch = await createBranch(temporaryBranchName("test-mcp-connector"));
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

interface AgentIdentity {
  sub: string;
  email: string;
  name: string;
  ownerEmail: string;
}

function newAgent(ownerEmail = `owner-${crypto.randomUUID()}@example.test`): AgentIdentity {
  const id = crypto.randomUUID();
  return { sub: `sub-${id}`, email: `agent-${id}@example.test`, name: "Shared agent", ownerEmail };
}

/** Opens the authorization page in a fresh browser and returns its handle and cookies. */
async function openAuthorization(client: RegisteredClient, scope?: string, cookie?: string) {
  const pending = await authorizationRequest(client, scope);
  const jar = new CookieJar();
  const headers: Record<string, string> = {};
  if (cookie !== undefined) headers["Cookie"] = cookie;
  const page = await app.request(pending.url, { headers }, env);
  expect(page.status).toBe(200);
  jar.store(page);
  return { pending, jar, handle: consentHandle(await page.text()) };
}

/**
 * The AgentID branch: Continue with AgentID, approve at (the stand-in for) AgentID as `agent`,
 * follow the callback back to the client. Returns the callback's response.
 */
async function agentIdCallback(client: RegisteredClient, agent: AgentIdentity, scope?: string) {
  const { pending, jar, handle } = await openAuthorization(client, scope);
  const started = await decide(app, env, jar, handle, "agentid");
  expect(started.status).toBe(302);
  const atAgentId = fake.authorize(started.headers.get("location") ?? "");
  const code = fake.approve(atAgentId, {
    claims: {
      sub: agent.sub,
      email: agent.email,
      name: agent.name,
      owner_email: agent.ownerEmail,
    },
  });
  const callback = await app.request(
    `/auth/agentid/callback?${new URLSearchParams({ code, state: atAgentId.state })}`,
    { headers: { Cookie: jar.header() } },
    env,
  );
  return { pending, callback };
}

/** Connects an MCP client as an agent through AgentID and returns its tokens. */
async function connectAsAgent(
  client: RegisteredClient,
  agent: AgentIdentity,
  scope?: string,
): Promise<Tokens> {
  const { pending, callback } = await agentIdCallback(client, agent, scope);
  expect(callback.status).toBe(302);
  return exchangeCode(app, env, pending, callback.headers.get("location") ?? "");
}

/** Connects an MCP client as the signed-in person and returns its tokens. */
async function connectAsPerson(client: RegisteredClient, cookie: string): Promise<Tokens> {
  const { pending, jar, handle } = await openAuthorization(client, undefined, cookie);
  const response = await decide(app, env, jar, handle, "person", cookie);
  expect(response.status).toBe(302);
  return exchangeCode(app, env, pending, response.headers.get("location") ?? "");
}

async function asPerson(cookie: string, method: string, path: string): Promise<Response> {
  return app.request(path, { method, headers: { Cookie: cookie, Origin: ORIGIN } }, env);
}

describe("the MCP connector (AID-005)", () => {
  it("connects an agent through AgentID and serves every tool on the domain layer", async () => {
    const agent = newAgent();
    const client = await registerClient(app, env, "Claude Code");
    const tokens = await connectAsAgent(client, agent);
    expect(tokens.scope.split(" ").sort()).toEqual(["ideas:read", "ideas:write"]);

    const listed = await rpcResult(await mcpRequest(app, env, tokens.access_token, "tools/list"));
    const names = ((listed["result"] as { tools: { name: string }[] }).tools ?? []).map(
      (tool) => tool.name,
    );
    expect(names.sort()).toEqual([
      "create_idea",
      "get_idea",
      "list_changes",
      "list_ideas",
      "update_idea",
    ]);
    // AID-006: the agent guide documents exactly the tools the server lists.
    expect(names.sort()).toEqual([...DOCUMENTED_MCP_TOOLS].sort());

    const created = await callTool(app, env, tokens.access_token, "create_idea", {
      title: "  Recipe swapper  ",
      tags: ["Food", "food"],
      links: [{ label: "Doc", url: "https://example.test/doc" }],
    });
    expect(created.isError).toBe(false);
    const idea = created.value as Idea;
    expect(idea.title).toBe("Recipe swapper");
    expect(idea.tags).toEqual(["food"]);
    expect(idea.last_change?.actor).toMatchObject({
      kind: "agent",
      sub: agent.sub,
      client: "claude-code",
    });

    const got = await callTool(app, env, tokens.access_token, "get_idea", { id: idea.id });
    expect((got.value as Idea).id).toBe(idea.id);

    const updated = await callTool(app, env, tokens.access_token, "update_idea", {
      id: idea.id,
      status: "planned",
      next_step: "Sketch the screens",
    });
    expect((updated.value as Idea).status).toBe("planned");

    const notBuilt = await callTool(app, env, tokens.access_token, "list_ideas", {
      not_built: true,
    });
    expect((notBuilt.value as { ideas: Idea[] }).ideas.map((row) => row.id)).toEqual([idea.id]);

    const changes = await callTool(app, env, tokens.access_token, "list_changes", { id: idea.id });
    const list = (changes.value as { changes: Change[] }).changes;
    expect(list.map((change) => change.summary)).toEqual([
      "Changed status to Planned and next step.",
      'Created "Recipe swapper".',
    ]);
    for (const change of list) {
      expect(change.actor).toMatchObject({ kind: "agent", sub: agent.sub, client: "claude-code" });
    }
  });

  it("returns the domain layer's errors as tool errors, and keeps owners apart", async () => {
    const client = await registerClient(app, env, "Claude Code");
    const one = await connectAsAgent(client, newAgent());
    const other = await connectAsAgent(client, newAgent());
    const bad = await callTool(app, env, one.access_token, "create_idea", { title: "   " });
    expect(bad.isError).toBe(true);
    expect(bad.value).toMatchObject({ error: { code: "invalid_field", field: "title" } });

    const mine = (await callTool(app, env, one.access_token, "create_idea", { title: "Mine" }))
      .value as Idea;
    const theirs = await callTool(app, env, other.access_token, "get_idea", { id: mine.id });
    expect(theirs.isError).toBe(true);
    expect(theirs.value).toMatchObject({ error: { code: "not_found" } });
    const listed = await callTool(app, env, other.access_token, "list_ideas", {});
    expect((listed.value as { ideas: Idea[] }).ideas).toEqual([]);
  });

  it("refuses writes on a read-only grant", async () => {
    const client = await registerClient(app, env, "Reader");
    const tokens = await connectAsAgent(client, newAgent(), "ideas:read");
    expect(tokens.scope).toBe("ideas:read");
    const refused = await callTool(app, env, tokens.access_token, "create_idea", { title: "No" });
    expect(refused.isError).toBe(true);
    expect(refused.value).toMatchObject({ error: { code: "forbidden" } });
    const read = await callTool(app, env, tokens.access_token, "list_ideas", {});
    expect(read.isError).toBe(false);
  });

  it("keeps two MCP clients on one inbox working, each Change naming its client (ADR-015)", async () => {
    const agent = newAgent();
    const claude = await connectAsAgent(await registerClient(app, env, "Claude Code"), agent);
    const codex = await connectAsAgent(await registerClient(app, env, "Codex"), agent);

    const idea = (await callTool(app, env, claude.access_token, "create_idea", { title: "Shared" }))
      .value as Idea;
    await callTool(app, env, codex.access_token, "update_idea", { id: idea.id, status: "done" });
    // Both still work after the other signed in.
    expect((await callTool(app, env, claude.access_token, "list_ideas", {})).isError).toBe(false);

    const changes = (
      (await callTool(app, env, codex.access_token, "list_changes", { id: idea.id })).value as {
        changes: Change[];
      }
    ).changes;
    expect(
      changes.map((change) => (change.actor.kind === "agent" ? change.actor.client : null)),
    ).toEqual(["codex", "claude-code"]);
    expect(
      new Set(changes.map((change) => (change.actor.kind === "agent" ? change.actor.sub : ""))),
    ).toEqual(new Set([agent.sub]));

    // The same history through the REST API the web view reads.
    const cookie = people.signIn({ email: agent.ownerEmail });
    const rest = (await (
      await asPerson(cookie, "GET", `/api/ideas/${idea.id}/changes`)
    ).json()) as {
      changes: Change[];
    };
    expect(
      rest.changes.map((change) => (change.actor.kind === "agent" ? change.actor.client : "")),
    ).toEqual(["codex", "claude-code"]);

    // The Agents page lists both connections next to the agent, by label.
    const page = (await (await asPerson(cookie, "GET", "/api/agents")).json()) as {
      agents: AgentSummary[];
    };
    const listed = page.agents.find((row) => row.sub === agent.sub);
    expect(listed?.grants.map((grant) => grant.client).sort()).toEqual(["claude-code", "codex"]);
    expect(listed?.grants.find((grant) => grant.client === "codex")?.oauth_client_name).toBe(
      "Codex",
    );
  });

  it("replaces only the same agent's older grant with the same label", async () => {
    const agent = newAgent();
    const claudeClient = await registerClient(app, env, "Claude Code");
    const first = await connectAsAgent(claudeClient, agent);
    const codex = await connectAsAgent(await registerClient(app, env, "Codex"), agent);
    // Claude Code connects again (a new registration, as after a reinstall): its old grant ends.
    const second = await connectAsAgent(await registerClient(app, env, "Claude Code"), agent);
    expect((await mcpRequest(app, env, first.access_token, "tools/list")).status).toBe(401);
    expect((await refresh(app, env, claudeClient, first.refresh_token)).status).toBe(400);
    expect((await mcpRequest(app, env, second.access_token, "tools/list")).status).toBe(200);
    expect((await mcpRequest(app, env, codex.access_token, "tools/list")).status).toBe(200);
  });

  it("refreshes a working grant and keeps its label", async () => {
    const agent = newAgent();
    const client = await registerClient(app, env, "Cursor");
    const tokens = await connectAsAgent(client, agent);
    const refreshed = await refresh(app, env, client, tokens.refresh_token);
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as Tokens;
    const idea = (await callTool(app, env, next.access_token, "create_idea", { title: "Again" }))
      .value as Idea;
    expect(idea.last_change?.actor).toMatchObject({ kind: "agent", client: "cursor" });
  });

  it("connects the person through Sign in as yourself, with the person as the actor", async () => {
    const owner = `person-${crypto.randomUUID()}@example.test`;
    const cookie = people.signIn({ email: owner });
    const client = await registerClient(app, env, "MCP Inspector");
    const tokens = await connectAsPerson(client, cookie);
    const idea = (await callTool(app, env, tokens.access_token, "create_idea", { title: "Mine" }))
      .value as Idea;
    expect(idea.last_change?.actor).toEqual({ kind: "person", email: owner });
    const [row] = (await db`select client from changes where idea_id = ${idea.id}`) as {
      client: string | null;
    }[];
    expect(row?.client).toBeNull();

    // An agent of the same owner sees the person's idea (one owner per verified email).
    const agentTokens = await connectAsAgent(
      await registerClient(app, env, "Claude Code"),
      newAgent(owner),
    );
    const seen = await callTool(app, env, agentTokens.access_token, "get_idea", { id: idea.id });
    expect((seen.value as Idea).title).toBe("Mine");

    // The person's own connection is listed for them, and they can revoke it.
    const page = (await (await asPerson(cookie, "GET", "/api/agents")).json()) as {
      person_grants: GrantSummary[];
    };
    expect(page.person_grants.map((grant) => grant.client)).toEqual(["mcp-inspector"]);
    const grantId = page.person_grants[0]?.id ?? "";
    expect((await asPerson(cookie, "POST", `/api/grants/${grantId}/revoke`)).status).toBe(200);
    expect((await mcpRequest(app, env, tokens.access_token, "tools/list")).status).toBe(401);
  });

  it("revokes one grant from the Agents page; the agent's other tools keep working", async () => {
    const agent = newAgent();
    const claudeClient = await registerClient(app, env, "Claude Code");
    const claude = await connectAsAgent(claudeClient, agent);
    const codex = await connectAsAgent(await registerClient(app, env, "Codex"), agent);
    const cookie = people.signIn({ email: agent.ownerEmail });
    const page = (await (await asPerson(cookie, "GET", "/api/agents")).json()) as {
      agents: AgentSummary[];
    };
    const grant = page.agents
      .find((row) => row.sub === agent.sub)
      ?.grants.find((row) => row.client === "claude-code");
    const revoked = await asPerson(cookie, "POST", `/api/grants/${grant?.id}/revoke`);
    expect(revoked.status).toBe(200);
    const after = (await revoked.json()) as { agents: AgentSummary[] };
    expect(
      after.agents.find((row) => row.sub === agent.sub)?.grants.map((row) => row.client),
    ).toEqual(["codex"]);

    const refused = await mcpRequest(app, env, claude.access_token, "tools/list");
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain("invalid_token");
    expect((await refresh(app, env, claudeClient, claude.refresh_token)).status).toBe(400);
    expect((await mcpRequest(app, env, codex.access_token, "tools/list")).status).toBe(200);

    // Another owner can't revoke it.
    const stranger = people.signIn({ email: `stranger-${crypto.randomUUID()}@example.test` });
    const other = page.agents
      .find((row) => row.sub === agent.sub)
      ?.grants.find((row) => row.client === "codex");
    expect((await asPerson(stranger, "POST", `/api/grants/${other?.id}/revoke`)).status).toBe(404);
  });

  it("answers 401 for every grant of a cut-off agent, refuses its refresh and its next sign-in", async () => {
    const agent = newAgent();
    const claudeClient = await registerClient(app, env, "Claude Code");
    const claude = await connectAsAgent(claudeClient, agent);
    const codex = await connectAsAgent(await registerClient(app, env, "Codex"), agent);
    const cookie = people.signIn({ email: agent.ownerEmail });
    expect((await asPerson(cookie, "POST", `/api/agents/${agent.sub}/cut-off`)).status).toBe(200);

    for (const tokens of [claude, codex]) {
      const response = await mcpRequest(app, env, tokens.access_token, "tools/list");
      expect(response.status).toBe(401);
      const challenge = response.headers.get("www-authenticate") ?? "";
      expect(challenge).toContain('error="invalid_token"');
      const body = (await response.json()) as { error: string; error_description: string };
      expect(body.error).toBe("invalid_token");
      expect(body.error_description).toContain("agent_cut_off");
    }
    const refreshed = await refresh(app, env, claudeClient, claude.refresh_token);
    expect(refreshed.status).toBe(400);
    expect(((await refreshed.json()) as { error: string }).error).toBe("invalid_grant");

    // Connecting again through AgentID is refused back to the client.
    const { pending, callback } = await agentIdCallback(claudeClient, agent);
    expect(callback.status).toBe(302);
    const location = new URL(callback.headers.get("location") ?? "");
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("error_description")).toContain("agent_cut_off");
    expect(location.searchParams.get("state")).toBe(pending.state);
    const [{ count } = { count: -1 }] = (await db`
      select count(*)::int as count from mcp_grants
       where agent_sub = ${agent.sub} and revoked_at is null
    `) as { count: number }[];
    expect(count).toBe(0);
  });

  it("refuses an agent whose owner email isn't shared (SPEC rule 1)", async () => {
    const client = await registerClient(app, env, "Claude Code");
    const { pending, jar, handle } = await openAuthorization(client);
    const started = await decide(app, env, jar, handle, "agentid");
    const atAgentId = fake.authorize(started.headers.get("location") ?? "");
    const code = fake.approve(atAgentId, { claims: { owner_email: undefined } });
    const callback = await app.request(
      `/auth/agentid/callback?${new URLSearchParams({ code, state: atAgentId.state })}`,
      { headers: { Cookie: jar.header() } },
      env,
    );
    const location = new URL(callback.headers.get("location") ?? "");
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("error_description")).toContain("owner_email_missing");
    expect(location.searchParams.get("state")).toBe(pending.state);
  });

  it("refuses an AgentID callback opened in another browser", async () => {
    const client = await registerClient(app, env, "Claude Code");
    const { jar, handle } = await openAuthorization(client);
    const started = await decide(app, env, jar, handle, "agentid");
    const atAgentId = fake.authorize(started.headers.get("location") ?? "");
    const code = fake.approve(atAgentId, { claims: {} });
    const callback = await app.request(
      `/auth/agentid/callback?${new URLSearchParams({ code, state: atAgentId.state })}`,
      {},
      env,
    );
    expect(callback.status).toBe(400);
    expect(await callback.text()).toContain("Sign-in failed");
  });

  it("still finishes agent logins on the shared callback", async () => {
    const started = (await (
      await app.request(
        "/api/agent-login",
        { method: "POST", headers: { "cf-connecting-ip": "198.51.100.77" } },
        env,
      )
    ).json()) as { login_url: string; poll_secret: string };
    const redirect = await app.request(started.login_url, {}, env);
    const atAgentId = fake.authorize(redirect.headers.get("location") ?? "");
    const agent = newAgent();
    const code = fake.approve(atAgentId, {
      claims: { sub: agent.sub, email: agent.email, owner_email: agent.ownerEmail },
    });
    const callback = await app.request(
      `/auth/agentid/callback?${new URLSearchParams({ code, state: atAgentId.state })}`,
      {},
      env,
    );
    expect(callback.status).toBe(200);
    expect(await callback.text()).toContain("Signed in to AIdeas");
  });

  it("puts the authorization page into a person's sign-in link", async () => {
    const next = "/authorize?client_id=abc&state=xyz";
    const response = await app.request(
      "/api/auth/sign-in/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify({ email: `link-${crypto.randomUUID()}@example.test`, next }),
      },
      env,
    );
    expect(response.status).toBe(200);
    const sent = people.proxied.at(-1);
    const body = (await sent?.request.json()) as Record<string, string>;
    expect(body["callbackURL"]).toBe(`${ORIGIN}${next}`);
    expect(body["newUserCallbackURL"]).toBe(`${ORIGIN}${next}`);
  });
});
