/**
 * AID-003 integration: the ideas REST API (SPEC rules 6 to 10, section 6) through the real app
 * against a temporary Neon branch. Agents get their keys through the real agent login, with the
 * local stand-in for AgentID (test/fake-agentid.ts).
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
import { base64url } from "../../src/crypto.ts";
import type { Env } from "../../src/env.ts";
import type { ErrorBody } from "../../src/errors.ts";
import type { Change, Idea } from "../../src/ideas.ts";
import { CLIENT_ID, CLIENT_SECRET, createFakeAgentId, type FakeAgentId } from "../fake-agentid.ts";
import { testEnv } from "../helpers.ts";

let branch: Awaited<ReturnType<typeof createBranch>> | undefined;
let env: Env;
let db: NeonQueryFunction<false, false>;
let fake: FakeAgentId;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  branch = await createBranch(temporaryBranchName("test-ideas-api"));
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

interface Agent {
  key: string;
  sub: string;
  email: string;
  name: string;
}

/** Signs an agent in through the agent login and collects its key (SPEC rule 3). */
async function signInAgent(ownerEmail: string, name = "Agent One"): Promise<Agent> {
  const id = crypto.randomUUID();
  const claims = { sub: `sub-${id}`, email: `agent-${id}@example.test`, name };
  const started = (await (
    await app.request(
      "/api/agent-login",
      { method: "POST", headers: { "cf-connecting-ip": `198.51.100.1-${id}` } },
      env,
    )
  ).json()) as { login_url: string; poll_secret: string };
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

async function call(agent: Agent, method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${agent.key}` };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return app.request(path, init, env);
}

async function create(agent: Agent, body: unknown): Promise<Idea> {
  const response = await call(agent, "POST", "/api/ideas", body);
  expect(response.status).toBe(201);
  return (await response.json()) as Idea;
}

async function patch(agent: Agent, id: string, body: unknown): Promise<Idea> {
  const response = await call(agent, "PATCH", `/api/ideas/${id}`, body);
  expect(response.status).toBe(200);
  return (await response.json()) as Idea;
}

async function list(agent: Agent, query = ""): Promise<Idea[]> {
  const response = await call(agent, "GET", `/api/ideas${query}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { ideas: Idea[] }).ideas;
}

async function changes(agent: Agent, id: string): Promise<Change[]> {
  const response = await call(agent, "GET", `/api/ideas/${id}/changes`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { changes: Change[] }).changes;
}

async function errorOf(response: Response): Promise<string> {
  const body = (await response.json()) as ErrorBody;
  return `${response.status} ${body.error.code}${body.error.field === undefined ? "" : ` ${body.error.field}`}`;
}

describe("create", () => {
  it("stores the idea with defaults, answers 201 with a Location, and records the Change", async () => {
    const agent = await signInAgent(newOwner());
    const response = await call(agent, "POST", "/api/ideas", {
      title: "  Plant shop  ",
      pitch: "Sell cuttings online",
    });
    expect(response.status).toBe(201);
    const idea = (await response.json()) as Idea;
    expect(response.headers.get("location")).toBe(`/api/ideas/${idea.id}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(idea).toMatchObject({
      title: "Plant shop",
      pitch: "Sell cuttings online",
      status: "idea",
      not_built: true,
      tags: [],
      links: [],
      notes: "",
      next_step: "",
    });
    expect(idea.last_change).toMatchObject({
      summary: 'Created "Plant shop".',
      actor: { kind: "agent", sub: agent.sub, email: agent.email, name: agent.name },
      diff: {
        title: { from: null, to: "Plant shop" },
        pitch: { from: null, to: "Sell cuttings online" },
      },
    });
    expect((await call(agent, "GET", `/api/ideas/${idea.id}`)).status).toBe(200);
  });

  it("writes the Change in the same transaction as the edit", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, { title: "Same transaction" });
    await patch(agent, idea.id, { pitch: "now with a pitch" });
    const rows = await db`
      select i.updated_at = max(c.at) as same, count(c.id)::int as n
        from ideas i join changes c on c.idea_id = i.id
       where i.id = ${idea.id} group by i.updated_at`;
    expect(rows[0]).toEqual({ same: true, n: 2 });
  });
});

describe("update", () => {
  it("changes only the fields sent and records what changed, before and after", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, { title: "Combo trainer", tags: ["fgc"] });
    const updated = await patch(agent, idea.id, {
      title: "Combo trainer app",
      next_step: "Sketch the menu",
    });
    expect(updated).toMatchObject({
      title: "Combo trainer app",
      tags: ["fgc"],
      next_step: "Sketch the menu",
    });
    expect(updated.last_change?.summary).toBe("Changed title and next step.");
    expect(updated.last_change?.diff).toEqual({
      title: { from: "Combo trainer", to: "Combo trainer app" },
      next_step: { from: "", to: "Sketch the menu" },
    });
    const history = await changes(agent, idea.id);
    expect(history.map((change) => change.summary)).toEqual([
      "Changed title and next step.",
      'Created "Combo trainer".',
    ]);
  });

  it("writes no Change when nothing changes", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, { title: "Quiet", pitch: "same" });
    const again = await patch(agent, idea.id, { pitch: "same" });
    expect(again.updated_at).toBe(idea.updated_at);
    expect(await changes(agent, idea.id)).toHaveLength(1);
  });

  it("keeps both of two concurrent edits and records each against the version it changed", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, { title: "Race" });
    await Promise.all([
      patch(agent, idea.id, { pitch: "from the first" }),
      patch(agent, idea.id, { notes: "from the second" }),
    ]);
    const final = (await (await call(agent, "GET", `/api/ideas/${idea.id}`)).json()) as Idea;
    expect(final).toMatchObject({ pitch: "from the first", notes: "from the second" });
    const history = await changes(agent, idea.id);
    expect(history).toHaveLength(3);
    expect(history.flatMap((change) => Object.keys(change.diff)).sort()).toEqual([
      "notes",
      "pitch",
      "title",
    ]);
  });
});

describe("status and deleting (SPEC rule 7)", () => {
  it("moves an idea to dropped, which leaves the not-built list", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, { title: "Drop me", status: "planned" });
    const dropped = await patch(agent, idea.id, { status: "dropped" });
    expect(dropped.status).toBe("dropped");
    expect(dropped.not_built).toBe(false);
    expect(dropped.last_change?.summary).toBe("Changed status to Dropped.");
    expect(dropped.last_change?.diff).toEqual({ status: { from: "planned", to: "dropped" } });
    expect((await list(agent, "?not_built=true")).map((item) => item.id)).not.toContain(idea.id);
    expect((await list(agent, "?status=dropped")).map((item) => item.id)).toEqual([idea.id]);
  });

  it("refuses to let an agent delete, and keeps the idea", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, { title: "Keep me" });
    const response = await call(agent, "DELETE", `/api/ideas/${idea.id}`);
    expect(await errorOf(response)).toBe("403 forbidden");
    expect((await call(agent, "GET", `/api/ideas/${idea.id}`)).status).toBe(200);
  });

  it("hides an idea a person deleted", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, { title: "Deleted on the web" });
    await db`update ideas set deleted_at = now() where id = ${idea.id}`;
    expect(await errorOf(await call(agent, "GET", `/api/ideas/${idea.id}`))).toBe("404 not_found");
    expect(await list(agent)).toEqual([]);
  });
});

describe("links", () => {
  it("keeps links in order, and a PATCH replaces the whole list", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, {
      title: "Shop",
      links: [
        { label: "Live", url: "https://shop.example.com" },
        { label: "Repo", url: "http://git.example.com/shop" },
      ],
    });
    expect(idea.links).toEqual([
      { label: "Live", url: "https://shop.example.com" },
      { label: "Repo", url: "http://git.example.com/shop" },
    ]);
    const updated = await patch(agent, idea.id, {
      links: [{ label: "Doc", url: "https://docs.example.com" }, idea.links[0]],
    });
    expect(updated.links).toEqual([
      { label: "Doc", url: "https://docs.example.com" },
      { label: "Live", url: "https://shop.example.com" },
    ]);
    expect(updated.last_change?.summary).toBe("Changed links.");
    const stored = await db`select label, position from links where idea_id = ${idea.id}
                             order by position`;
    expect(stored).toEqual([
      { label: "Doc", position: 0 },
      { label: "Live", position: 1 },
    ]);
    const cleared = await patch(agent, idea.id, { links: [] });
    expect(cleared.links).toEqual([]);
  });

  it("leaves the links alone when a PATCH doesn't send them", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, {
      title: "Video",
      links: [{ label: "Watch", url: "https://video.example.com" }],
    });
    const updated = await patch(agent, idea.id, { status: "in_progress" });
    expect(updated.links).toEqual(idea.links);
  });
});

describe("tags and filters", () => {
  it("stores tags lowercased and trimmed and filters by tag, status, q and not_built", async () => {
    const agent = await signInAgent(newOwner());
    const music = await create(agent, { title: "Album", tags: [" Music ", "RELEASE"] });
    const shop = await create(agent, {
      title: "Plant shop",
      pitch: "50% off cuttings",
      status: "done",
      tags: ["shop"],
    });
    const trainer = await create(agent, {
      title: "Trainer",
      status: "in_progress",
      next_step: "Record the combo",
    });
    expect(music.tags).toEqual(["music", "release"]);

    const ids = (ideas: Idea[]) => ideas.map((idea) => idea.id).sort();
    expect(ids(await list(agent))).toEqual(ids([music, shop, trainer]));
    expect(ids(await list(agent, "?tag=MUSIC"))).toEqual([music.id]);
    expect(ids(await list(agent, "?status=done"))).toEqual([shop.id]);
    expect(ids(await list(agent, "?not_built=true"))).toEqual(ids([music, trainer]));
    expect(ids(await list(agent, "?q=combo"))).toEqual([trainer.id]);
    expect(ids(await list(agent, "?q=50%25"))).toEqual([shop.id]);
    expect(ids(await list(agent, "?q=5_%25"))).toEqual([]);
    expect(ids(await list(agent, "?q=release&not_built=true"))).toEqual([music.id]);

    const listed = (await list(agent, "?status=in_progress"))[0];
    expect(listed?.next_step).toBe("Record the combo");
    expect(listed?.last_change?.summary).toBe('Created "Trainer".');
    expect(await errorOf(await call(agent, "GET", "/api/ideas?status=live"))).toBe(
      "400 invalid_field status",
    );
  });
});

describe("owner scoping (SPEC rule 8)", () => {
  it("answers 404 for another owner's idea, on every route, and never lists it", async () => {
    const mine = await signInAgent(newOwner());
    const theirs = await signInAgent(newOwner());
    const idea = await create(theirs, { title: "Not yours" });
    for (const [method, path, body] of [
      ["GET", `/api/ideas/${idea.id}`, undefined],
      ["PATCH", `/api/ideas/${idea.id}`, { status: "dropped" }],
      ["GET", `/api/ideas/${idea.id}/changes`, undefined],
    ] as const) {
      expect(await errorOf(await call(mine, method, path, body)), `${method} ${path}`).toBe(
        "404 not_found",
      );
    }
    expect(await list(mine)).toEqual([]);
    const untouched = (await (await call(theirs, "GET", `/api/ideas/${idea.id}`)).json()) as Idea;
    expect(untouched.status).toBe("idea");
  });

  it("answers 404 for an ID that isn't one", async () => {
    const agent = await signInAgent(newOwner());
    expect(await errorOf(await call(agent, "GET", "/api/ideas/not-an-id"))).toBe("404 not_found");
  });
});

describe("two agents of one owner (SPEC success criterion 2)", () => {
  it("see each other's edits, and each Change names the agent that made it", async () => {
    const owner = newOwner();
    const claude = await signInAgent(owner, "Claude Code");
    const codex = await signInAgent(owner, "Codex");
    const idea = await create(claude, { title: "Shared idea" });

    const seen = await list(codex);
    expect(seen.map((item) => item.id)).toEqual([idea.id]);
    await patch(codex, idea.id, { status: "planned", next_step: "Codex was here" });

    const reread = (await (await call(claude, "GET", `/api/ideas/${idea.id}`)).json()) as Idea;
    expect(reread).toMatchObject({ status: "planned", next_step: "Codex was here" });
    expect(reread.last_change?.actor).toEqual({
      kind: "agent",
      sub: codex.sub,
      email: codex.email,
      name: "Codex",
      client: "unlabeled",
    });

    const history = await changes(claude, idea.id);
    expect(history.map((change) => [change.summary, change.actor])).toEqual([
      [
        "Changed status to Planned and next step.",
        { kind: "agent", sub: codex.sub, email: codex.email, name: "Codex", client: "unlabeled" },
      ],
      [
        'Created "Shared idea".',
        {
          kind: "agent",
          sub: claude.sub,
          email: claude.email,
          name: "Claude Code",
          client: "unlabeled",
        },
      ],
    ]);
  });
});

describe("validation (SPEC rule 6): invalid_field for each limit", () => {
  const link = { label: "Doc", url: "https://example.com" };
  const cases: [string, unknown, string][] = [
    ["a missing title", { pitch: "no title" }, "title"],
    ["an empty title", { title: " " }, "title"],
    ["a 121-character title", { title: "t".repeat(121) }, "title"],
    ["a 281-character pitch", { title: "ok", pitch: "p".repeat(281) }, "pitch"],
    [
      "notes and next step over 20,000 together",
      { title: "ok", notes: "n".repeat(15_000), next_step: "s".repeat(5_001) },
      "notes",
    ],
    [
      "21 tags",
      { title: "ok", tags: Array.from({ length: 21 }, (_, index) => `t${index}`) },
      "tags",
    ],
    ["a 33-character tag", { title: "ok", tags: ["x".repeat(33)] }, "tags[0]"],
    ["21 links", { title: "ok", links: Array(21).fill(link) }, "links"],
    ["an empty link label", { title: "ok", links: [{ ...link, label: "" }] }, "links[0].label"],
    [
      "a 41-character link label",
      { title: "ok", links: [{ ...link, label: "l".repeat(41) }] },
      "links[0].label",
    ],
    [
      "a link that isn't http(s)",
      { title: "ok", links: [{ ...link, url: "ftp://example.com" }] },
      "links[0].url",
    ],
    ["an unknown status", { title: "ok", status: "live" }, "status"],
    ["an unknown field", { title: "ok", owner_id: "someone" }, "owner_id"],
  ];

  it.each(cases)("refuses %s on create and stores nothing", async (_name, body, field) => {
    const agent = await signInAgent(newOwner());
    expect(await errorOf(await call(agent, "POST", "/api/ideas", body))).toBe(
      `400 invalid_field ${field}`,
    );
    expect(await list(agent)).toEqual([]);
  });

  it("applies the same limits on update, counting fields already stored", async () => {
    const agent = await signInAgent(newOwner());
    const idea = await create(agent, { title: "Long notes", notes: "n".repeat(19_000) });
    expect(
      await errorOf(
        await call(agent, "PATCH", `/api/ideas/${idea.id}`, { next_step: "s".repeat(1_001) }),
      ),
    ).toBe("400 invalid_field next_step");
    expect(
      await errorOf(
        await call(agent, "PATCH", `/api/ideas/${idea.id}`, { title: "t".repeat(121) }),
      ),
    ).toBe("400 invalid_field title");
    expect(await errorOf(await call(agent, "PATCH", `/api/ideas/${idea.id}`, {}))).toBe(
      "400 invalid_field body",
    );
    expect(await changes(agent, idea.id)).toHaveLength(1);
  });

  it("refuses a body over the size limit, and one that isn't JSON", async () => {
    const agent = await signInAgent(newOwner());
    const huge = JSON.stringify({ title: "big", notes: "n".repeat(300_000) });
    expect(await errorOf(await call(agent, "POST", "/api/ideas", huge))).toBe(
      "413 invalid_field body",
    );
    expect(await errorOf(await call(agent, "POST", "/api/ideas", "{not json"))).toBe(
      "400 invalid_field body",
    );
  });
});

describe("scopes (SPEC rule 4)", () => {
  it("lets a read-only key read but not write", async () => {
    const agent = await signInAgent(newOwner());
    await db`update agent_keys set scopes = array['ideas:read']
              where id = ${agent.key.split(".")[1] ?? ""}`;
    expect((await call(agent, "GET", "/api/ideas")).status).toBe(200);
    expect(await errorOf(await call(agent, "POST", "/api/ideas", { title: "no" }))).toBe(
      "403 forbidden",
    );
  });
});

describe("rate limit (SPEC rule 9)", () => {
  it("allows 120 requests per key per minute, then 429 with Retry-After", async () => {
    const agent = await signInAgent(newOwner());
    const other = await signInAgent(newOwner());
    for (let batch = 0; batch < 6; batch++) {
      const statuses = await Promise.all(
        Array.from({ length: 20 }, async () => (await call(agent, "GET", "/api/ideas")).status),
      );
      expect(statuses.every((status) => status === 200)).toBe(true);
    }
    const limited = await call(agent, "GET", "/api/ideas");
    expect(await errorOf(limited.clone())).toBe("429 rate_limited");
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(await errorOf(await call(agent, "POST", "/api/ideas", { title: "late" }))).toBe(
      "429 rate_limited",
    );
    expect((await call(other, "GET", "/api/ideas")).status).toBe(200);
  });
});
