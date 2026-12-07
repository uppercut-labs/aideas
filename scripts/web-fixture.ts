/**
 * A local fixture for checking the web app's screens: serves the built app (dist/) with an
 * in-memory stand-in for the JSON API and synthetic data, so browser checks (better-ui's
 * checkers, Surface Sweep, page critics) can open signed-in screens without a real sign-in.
 * Simulated evidence only: nothing here runs in the Worker, and no request leaves the machine.
 *
 *   npm run build && node scripts/web-fixture.ts [--port 8790] [--signed-out] [--empty]
 *
 * --signed-out  GET /api/me answers 401 (the sign-in page stays put; signed-in pages bounce)
 * --empty       the person has no ideas and no agents
 * Prints its URL and process ID; stop it by that ID.
 */
import { readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8790" },
    "signed-out": { type: "boolean", default: false },
    empty: { type: "boolean", default: false },
  },
});
const port = Number(values.port);
const dist = join(import.meta.dirname, "..", "dist");
const ME = "person@example.test";

type Status = "idea" | "planned" | "in_progress" | "done" | "dropped";
const STATUS_WORDS: Record<Status, string> = {
  idea: "Idea",
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
  dropped: "Dropped",
};
interface Change {
  id: string;
  idea_id: string;
  at: string;
  actor:
    | { kind: "agent"; sub: string; email: string; name: string | null; client: string | null }
    | { kind: "person"; email: string };
  summary: string;
  diff: Record<string, { from: unknown; to: unknown }>;
}
interface Idea {
  id: string;
  title: string;
  pitch: string;
  status: Status;
  tags: string[];
  notes: string;
  next_step: string;
  links: { label: string; url: string }[];
  not_built: boolean;
  created_at: string;
  updated_at: string;
  last_change: Change | null;
}

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const key = (id: string, client: string, usedHours: number | null, expiresInDays: number) => ({
  id,
  client,
  created_at: ago(24 * 9),
  last_used_at: usedHours === null ? null : ago(usedHours),
  expires_at: ago(-24 * expiresInDays),
});
const grant = (id: string, client: string, name: string, usedHours: number | null) => ({
  id,
  client,
  oauth_client_name: name,
  created_at: ago(24 * 3),
  last_used_at: usedHours === null ? null : ago(usedHours),
  expires_at: ago(-24 * 87),
});
// One shared inbox for every tool (ADR-015), each tool with its own key or MCP connection, plus a
// cut-off agent, and one MCP connection the person made as themselves (AID-005).
const agents = values.empty
  ? []
  : [
      {
        sub: "agent-shared",
        email: "agents@example.test",
        name: "Shared agent inbox" as string | null,
        first_seen_at: ago(24 * 9),
        last_seen_at: ago(2),
        cut_off_at: null as string | null,
        key_expires_at: ago(-24 * 84) as string | null,
        keys: [
          key("10000000-0000-4000-8000-000000000001", "claude-code", 2, 80),
          key("10000000-0000-4000-8000-000000000002", "codex", 30, 84),
          key("10000000-0000-4000-8000-000000000003", "cursor", null, 89),
        ],
        grants: [grant("20000000-0000-4000-8000-000000000001", "claude-code", "Claude Code", 1)],
      },
      {
        sub: "agent-old",
        email: "old-helper@example.test",
        name: null as string | null,
        first_seen_at: ago(24 * 40),
        last_seen_at: ago(24 * 20),
        cut_off_at: ago(24 * 12) as string | null,
        key_expires_at: null as string | null,
        keys: [] as ReturnType<typeof key>[],
        grants: [] as ReturnType<typeof grant>[],
      },
    ];
let personGrants = values.empty
  ? []
  : [grant("20000000-0000-4000-8000-000000000002", "mcp-inspector", "MCP Inspector", 26)];
const byAgent = (sub: string, client: string) => {
  const agent = agents.find((row) => row.sub === sub);
  return {
    kind: "agent" as const,
    sub,
    email: agent?.email ?? "",
    name: agent?.name ?? null,
    client,
  };
};

function idea(
  index: number,
  fields: Partial<Idea> & { title: string },
  actor: Change["actor"],
  hours: number,
): Idea {
  const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const status = fields.status ?? "idea";
  const change: Change = {
    id: `c-${index}`,
    idea_id: id,
    at: ago(hours),
    actor,
    summary:
      fields.status === undefined
        ? `Created "${fields.title}".`
        : `Changed status to ${STATUS_WORDS[status]}.`,
    diff: { status: { from: "idea", to: status } },
  };
  return {
    id,
    pitch: "",
    tags: [],
    notes: "",
    next_step: "",
    links: [],
    ...fields,
    status,
    not_built: ["idea", "planned", "in_progress"].includes(status),
    created_at: ago(hours + 48),
    updated_at: ago(hours),
    last_change: change,
  };
}

const ideas: Idea[] = values.empty
  ? []
  : [
      idea(
        1,
        {
          title: "Daily combo trials",
          pitch: "A daily fighting-game combo challenge with a leaderboard and replays.",
          status: "in_progress",
          tags: ["fgc", "web"],
          next_step: "Record the first week of trials",
          links: [
            { label: "Live", url: "https://example.test/combos" },
            { label: "Repo", url: "https://example.test/repo" },
          ],
          notes: "Start with three games. Keep each trial under a minute.",
        },
        byAgent("agent-shared", "claude-code"),
        2,
      ),
      idea(
        2,
        {
          title: "Plant cuttings shop",
          pitch: "Sell rooted cuttings to people nearby.",
          status: "planned",
          tags: ["shop"],
        },
        byAgent("agent-shared", "codex"),
        30,
      ),
      idea(
        3,
        {
          title:
            "A very long idea title that keeps going to see how the list and the idea page wrap text over several lines",
          pitch:
            "Long pitches happen too: this one is close to the limit to check clamping in the list and wrapping on the idea page, at phone and desktop widths alike, without overflow.",
          tags: ["longtag-one", "another-tag", "third", "fourth", "fifth", "sixth"],
        },
        { kind: "person", email: ME },
        60,
      ),
      idea(
        4,
        { title: "Weekend synth album", status: "done", tags: ["music"] },
        byAgent("agent-shared", "claude-code"),
        200,
      ),
      idea(
        5,
        { title: "Board game café", status: "dropped" },
        byAgent("agent-shared", "codex"),
        400,
      ),
    ];
const history = new Map<string, Change[]>(
  ideas.map((row) => [row.id, row.last_change ? [row.last_change] : []]),
);

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(body));
}
const error = (
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  field?: string,
) =>
  send(res, status, { error: field === undefined ? { code, message } : { code, message, field } });

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of req) text += String(chunk);
  const parsed: unknown = text === "" ? {} : JSON.parse(text);
  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

const TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
};

function file(res: ServerResponse, path: string): boolean {
  const full = normalize(join(dist, path));
  if (!full.startsWith(dist)) return false;
  try {
    if (!statSync(full).isFile()) return false;
  } catch {
    return false;
  }
  res.writeHead(200, { "Content-Type": TYPES[extname(full)] ?? "application/octet-stream" });
  res.end(readFileSync(full));
  return true;
}

async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const path = url.pathname;
  const method = req.method ?? "GET";
  if (path.startsWith("/api/auth/")) {
    send(res, 200, path.endsWith("get-session") ? null : { status: true });
    return;
  }
  if (values["signed-out"]) {
    error(res, 401, "unauthorized", "Sign in to AIdeas on the web.");
    return;
  }
  if (path === "/api/me") {
    send(res, 200, { owner: { email: ME }, person: { email: ME } });
    return;
  }
  if (path === "/api/agents") {
    send(res, 200, { agents, person_grants: personGrants });
    return;
  }
  const revokeGrant = /^\/api\/grants\/([^/]+)\/revoke$/.exec(path);
  if (revokeGrant !== null && method === "POST") {
    const id = decodeURIComponent(revokeGrant[1] ?? "");
    const owner = agents.find((row) => row.grants.some((item) => item.id === id));
    if (owner === undefined && !personGrants.some((item) => item.id === id)) {
      return error(res, 404, "not_found", "No MCP grant with that ID.");
    }
    if (owner !== undefined) {
      owner.grants = owner.grants.filter((item) => item.id !== id);
    }
    personGrants = personGrants.filter((item) => item.id !== id);
    send(res, 200, { agents, person_grants: personGrants });
    return;
  }
  const cut = /^\/api\/agents\/([^/]+)\/cut-off$/.exec(path);
  if (cut !== null && method === "POST") {
    const agent = agents.find((row) => row.sub === decodeURIComponent(cut[1] ?? ""));
    if (agent === undefined) return error(res, 404, "not_found", "No agent with that ID.");
    agent.cut_off_at ??= new Date().toISOString();
    agent.key_expires_at = null;
    agent.keys = [];
    agent.grants = [];
    send(res, 200, { agent });
    return;
  }
  const revoke = /^\/api\/agents\/([^/]+)\/keys\/([^/]+)\/revoke$/.exec(path);
  if (revoke !== null && method === "POST") {
    const agent = agents.find((row) => row.sub === decodeURIComponent(revoke[1] ?? ""));
    const id = decodeURIComponent(revoke[2] ?? "");
    if (agent === undefined || !agent.keys.some((row) => row.id === id)) {
      return error(res, 404, "not_found", "No key with that ID for that agent.");
    }
    agent.keys = agent.keys.filter((row) => row.id !== id);
    agent.key_expires_at =
      agent.keys
        .map((row) => row.expires_at)
        .sort()
        .at(-1) ?? null;
    send(res, 200, { agent });
    return;
  }
  if (path === "/api/ideas") {
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const status = url.searchParams.get("status");
    const tag = url.searchParams.get("tag");
    const notBuilt = url.searchParams.get("not_built") === "true";
    send(res, 200, {
      ideas: ideas.filter(
        (row) =>
          (q === "" ||
            `${row.title} ${row.pitch} ${row.notes} ${row.tags.join(" ")}`
              .toLowerCase()
              .includes(q)) &&
          (status === null || row.status === status) &&
          (tag === null || row.tags.includes(tag)) &&
          (!notBuilt || row.not_built),
      ),
    });
    return;
  }
  const match = /^\/api\/ideas\/([^/]+)(\/changes)?$/.exec(path);
  const found = match === null ? undefined : ideas.find((row) => row.id === match[1]);
  if (match === null || found === undefined)
    return error(res, 404, "not_found", "No idea with that ID.");
  if (match[2] !== undefined) return send(res, 200, { changes: history.get(found.id) ?? [] });
  if (method === "GET") return send(res, 200, found);
  if (method === "DELETE") {
    ideas.splice(ideas.indexOf(found), 1);
    const now = new Date();
    return send(res, 200, {
      id: found.id,
      deleted_at: now.toISOString(),
      removed_after: new Date(now.getTime() + 30 * 86_400_000).toISOString(),
    });
  }
  if (method === "PATCH") {
    const input = await body(req);
    if (typeof input["title"] === "string" && input["title"].trim() === "") {
      return error(
        res,
        400,
        "invalid_field",
        "title must be 1 to 120 characters; it is 0.",
        "title",
      );
    }
    const diff: Change["diff"] = {};
    for (const [key, value] of Object.entries(input)) {
      const before = (found as unknown as Record<string, unknown>)[key];
      if (JSON.stringify(before) !== JSON.stringify(value)) diff[key] = { from: before, to: value };
    }
    if (Object.keys(diff).length > 0) {
      Object.assign(found, input, { updated_at: new Date().toISOString() });
      found.not_built = ["idea", "planned", "in_progress"].includes(found.status);
      const change: Change = {
        id: crypto.randomUUID(),
        idea_id: found.id,
        at: new Date().toISOString(),
        actor: { kind: "person", email: ME },
        summary: `Changed ${Object.keys(diff).join(", ")}.`,
        diff,
      };
      found.last_change = change;
      history.set(found.id, [change, ...(history.get(found.id) ?? [])]);
    }
    return send(res, 200, found);
  }
  error(res, 405, "not_found", "No such endpoint.");
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  if (url.pathname.startsWith("/api/")) {
    api(req, res, url).catch((failure: unknown) =>
      error(res, 500, "internal_error", String(failure)),
    );
    return;
  }
  if (
    url.pathname === "/" ||
    url.pathname === "/sign-in" ||
    /^\/(ideas|agents)(\/|$)/.test(url.pathname)
  ) {
    file(res, "app/index.html");
    return;
  }
  if (!file(res, url.pathname)) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  }
});
server.listen(port, "127.0.0.1", () => {
  console.info(
    `Web fixture: http://localhost:${port}/ideas (pid ${process.pid}). Synthetic data only.`,
  );
});
