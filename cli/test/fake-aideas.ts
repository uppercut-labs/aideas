/**
 * A local AIdeas and a local AgentID for testing the `aideas` command without the network.
 *
 * The AIdeas side answers the routes the CLI uses (agent login, poll, ideas, /agent.md) with the
 * production shapes from SPEC section 6. The AgentID side mimics the parts of
 * https://auth.agentid.com the headless login touches: authorize -> waiting page (with a
 * transaction cookie) -> continue -> AIdeas' callback once the sign-in is approved. With
 * `remembered`, AgentID remembers the browser's approval: its waiting page shows no auth token and
 * continues straight to the callback. With `review`, it asks to review the sign-in instead
 * (Sign in and Cancel, no auth token) until the browser posts its decision.
 *
 * With `agentId: false`, opening the sign-in link completes the login at once, as if a person
 * had signed in in a browser.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const STATUSES = ["idea", "planned", "in_progress", "done", "dropped"];
const NOT_BUILT = ["idea", "planned", "in_progress"];

export const FAKE_AGENT = {
  sub: "agent-sub-1",
  email: "test-agent@agentmail.to",
  name: "Test Agent",
  owner_email: "owner@example.com",
};

interface Login {
  id: string;
  /** The client label the login started with (ADR-015), "unlabeled" without one. */
  client: string;
  pollSecret: string;
  state: string;
  completed: boolean;
  collected: boolean;
  failure: { status: number; code: string; message: string } | undefined;
}

interface StoredIdea {
  id: string;
  title: string;
  pitch: string;
  status: string;
  tags: string[];
  notes: string;
  next_step: string;
  links: { label: string; url: string }[];
  created_at: string;
  updated_at: string;
}

export interface RequestRecord {
  server: "aideas" | "agentid";
  method: string;
  path: string;
  authorization: string | undefined;
  cookie: string | undefined;
  body: string;
}

export interface FakeOptions {
  /** Serve a fake AgentID and send sign-ins through it (default true). */
  agentId?: boolean;
  /** Make every sign-in fail with this code, as AIdeas would after a bad callback. */
  failWith?: "owner_email_missing" | "agent_cut_off";
  /** Answer GET /agent.md with 404, as before the agent guide exists. */
  noGuide?: boolean;
  /** AgentID remembers the browser's approval: no auth token, straight on to the callback. */
  remembered?: boolean;
  /** AgentID asks to review the sign-in, as `continueAs`, returning to `returnsTo`. */
  review?: { continueAs: string; returnsTo?: string };
}

export interface Fake {
  origin: string;
  agentIdOrigin: string | undefined;
  requests: RequestRecord[];
  ideas: Map<string, StoredIdea>;
  /** Every agent key handed out, newest last. */
  keys: string[];
  /** The client label of each key handed out. */
  keyClients: Map<string, string>;
  /** Approves a waiting AgentID sign-in, as `agentmail inboxes authorize` would. */
  approve: (jti: string) => boolean;
  close: () => Promise<void>;
}

function token(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function send(response: ServerResponse, status: number, body: unknown, headers = {}): void {
  response.writeHead(status, { "Content-Type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

function error(response: ServerResponse, status: number, code: string, message: string): void {
  send(response, status, { error: { code, message } });
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.closeAllConnections();
    server.close((err) => (err === undefined ? resolve() : reject(err)));
  });
}

export async function startFake(options: FakeOptions = {}): Promise<Fake> {
  const useAgentId = options.agentId ?? true;
  const logins = new Map<string, Login>();
  const ideas = new Map<string, StoredIdea>();
  const keys: string[] = [];
  const keyClients = new Map<string, string>();
  const requests: RequestRecord[] = [];
  // AgentID side: jti -> { state, approved, cookie }
  const transactions = new Map<string, { state: string; approved: boolean; cookie: string }>();
  const authorized = (jti: string, transaction: { cookie: string }, cookie: string | undefined) =>
    cookie === `__Host-agentid_tx_${jti}=${transaction.cookie}`;
  let origin = "";
  let agentIdOrigin: string | undefined;

  const complete = (login: Login) => {
    login.completed = true;
    if (options.failWith === "owner_email_missing") {
      login.failure = {
        status: 403,
        code: "owner_email_missing",
        message: "Grant App: Share Owner on the AgentMail key.",
      };
    } else if (options.failWith === "agent_cut_off") {
      login.failure = { status: 401, code: "agent_cut_off", message: "This agent was cut off." };
    }
  };

  const ideaBody = (idea: StoredIdea) => ({
    ...idea,
    not_built: NOT_BUILT.includes(idea.status),
    last_change: null,
  });

  const aideas = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", origin);
    const body = await readBody(request);
    const authorization = request.headers.authorization;
    requests.push({
      server: "aideas",
      method: request.method ?? "",
      path: url.pathname + url.search,
      authorization,
      cookie: request.headers.cookie,
      body,
    });
    const route = `${request.method} ${url.pathname}`;

    if (route === "POST /api/agent-login") {
      let client = "unlabeled";
      if (body !== "") {
        const parsed = JSON.parse(body) as { client?: unknown };
        if (typeof parsed.client === "string") {
          client = parsed.client;
        }
      }
      const login: Login = {
        id: randomUUID(),
        client,
        pollSecret: token(32),
        state: token(32),
        completed: false,
        collected: false,
        failure: undefined,
      };
      logins.set(login.id, login);
      send(response, 200, {
        login_url: `${origin}/auth/agentid/login/${login.id}`,
        poll_secret: login.pollSecret,
        expires_in: 600,
        client,
      });
      return;
    }
    const loginMatch = /^\/auth\/agentid\/login\/([0-9a-f-]+)$/.exec(url.pathname);
    if (request.method === "GET" && loginMatch?.[1] !== undefined) {
      const login = logins.get(loginMatch[1]);
      if (login === undefined || login.completed) {
        response.writeHead(404, { "Content-Type": "text/html" });
        response.end("<main>Sign-in link expired</main>");
        return;
      }
      if (agentIdOrigin === undefined) {
        complete(login);
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end("<main>Signed in to AIdeas</main>");
        return;
      }
      response.writeHead(302, { Location: `${agentIdOrigin}/v0/authorize?state=${login.state}` });
      response.end();
      return;
    }
    if (route === "GET /auth/agentid/callback") {
      const login = [...logins.values()].find(
        (item) => item.state === url.searchParams.get("state"),
      );
      if (login === undefined || login.completed || url.searchParams.get("code") === null) {
        response.writeHead(400, { "Content-Type": "text/html" });
        response.end("<main>Sign-in failed</main>");
        return;
      }
      complete(login);
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<main>Signed in to AIdeas</main>");
      return;
    }
    if (route === "POST /api/agent-login/poll") {
      let pollSecret: unknown;
      try {
        pollSecret = (JSON.parse(body) as { poll_secret?: unknown }).poll_secret;
      } catch {
        error(response, 400, "invalid_field", "Send JSON.");
        return;
      }
      const login = [...logins.values()].find((item) => item.pollSecret === pollSecret);
      if (login === undefined) {
        error(response, 404, "not_found", "This agent login is unknown or has expired.");
        return;
      }
      if (login.failure !== undefined) {
        error(response, login.failure.status, login.failure.code, login.failure.message);
        return;
      }
      if (!login.completed) {
        send(response, 200, { status: "pending" });
        return;
      }
      if (login.collected) {
        send(response, 200, { status: "collected" });
        return;
      }
      login.collected = true;
      const key = `aid1.${randomUUID()}.${token(32)}`;
      keys.push(key);
      keyClients.set(key, login.client);
      send(response, 200, {
        status: "complete",
        agent_key: key,
        agent: FAKE_AGENT,
        client: login.client,
        key_expires_at: "2027-03-06T00:00:00.000Z",
      });
      return;
    }
    if (route === "GET /agent.md") {
      if (options.noGuide === true) {
        response.writeHead(404, { "Content-Type": "text/plain" });
        response.end("Not found");
        return;
      }
      response.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
      response.end("# AIdeas agent guide\n\nSign in with `aideas login`.\n");
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      // Every other API route needs the newest key of its client label (a new sign-in revokes
      // older keys with the same label, SPEC rule 4 and ADR-015).
      const presented = authorization?.replace(/^Bearer /, "");
      const client = presented === undefined ? undefined : keyClients.get(presented);
      const newest = keys.findLast((key) => keyClients.get(key) === client);
      if (presented === undefined || client === undefined || presented !== newest) {
        error(response, 401, "unauthorized", "The agent key is invalid or revoked.");
        return;
      }
      const parse = (): Record<string, unknown> => JSON.parse(body) as Record<string, unknown>;
      if (route === "GET /api/ideas") {
        const notBuilt = url.searchParams.get("not_built") === "true";
        const status = url.searchParams.get("status");
        const tag = url.searchParams.get("tag");
        const q = url.searchParams.get("q")?.toLowerCase();
        const found = [...ideas.values()].filter(
          (idea) =>
            (!notBuilt || NOT_BUILT.includes(idea.status)) &&
            (status === null || idea.status === status) &&
            (tag === null || idea.tags.includes(tag)) &&
            (q === undefined || idea.title.toLowerCase().includes(q)),
        );
        send(response, 200, { ideas: found.map(ideaBody) });
        return;
      }
      if (route === "POST /api/ideas") {
        const fields = parse();
        if (typeof fields["title"] !== "string" || fields["title"].trim() === "") {
          send(response, 400, {
            error: { code: "invalid_field", message: "title is required.", field: "title" },
          });
          return;
        }
        const now = new Date().toISOString();
        const idea: StoredIdea = {
          id: randomUUID(),
          title: fields["title"],
          pitch: typeof fields["pitch"] === "string" ? fields["pitch"] : "",
          status: typeof fields["status"] === "string" ? fields["status"] : "idea",
          tags: Array.isArray(fields["tags"]) ? (fields["tags"] as string[]) : [],
          notes: typeof fields["notes"] === "string" ? fields["notes"] : "",
          next_step: typeof fields["next_step"] === "string" ? fields["next_step"] : "",
          links: Array.isArray(fields["links"])
            ? (fields["links"] as { label: string; url: string }[])
            : [],
          created_at: now,
          updated_at: now,
        };
        ideas.set(idea.id, idea);
        send(response, 201, ideaBody(idea), { Location: `/api/ideas/${idea.id}` });
        return;
      }
      const ideaMatch = /^\/api\/ideas\/([^/]+)$/.exec(url.pathname);
      if (request.method === "PATCH" && ideaMatch?.[1] !== undefined) {
        const idea = ideas.get(decodeURIComponent(ideaMatch[1]));
        if (idea === undefined) {
          error(response, 404, "not_found", "No idea with that id.");
          return;
        }
        const fields = parse();
        if (fields["status"] !== undefined && !STATUSES.includes(String(fields["status"]))) {
          error(response, 400, "invalid_field", "Unknown status.");
          return;
        }
        for (const field of ["title", "pitch", "status", "notes", "next_step"] as const) {
          const value = fields[field];
          if (typeof value === "string") {
            idea[field] = value;
          }
        }
        idea.updated_at = new Date().toISOString();
        send(response, 200, ideaBody(idea));
        return;
      }
      error(response, 404, "not_found", "No such endpoint.");
      return;
    }
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("Not found");
  });

  const agentId = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", agentIdOrigin);
    requests.push({
      server: "agentid",
      method: request.method ?? "",
      path: url.pathname + url.search,
      authorization: request.headers.authorization,
      cookie: request.headers.cookie,
      body: await readBody(request),
    });
    const jti = url.searchParams.get("jti") ?? "";
    const transaction = transactions.get(jti);
    if (url.pathname === "/v0/authorize") {
      const id = token(16);
      const cookie = token(24);
      transactions.set(id, {
        state: url.searchParams.get("state") ?? "",
        approved: options.remembered === true,
        cookie,
      });
      response.writeHead(303, {
        Location: `/v0/authorize/wait?jti=${id}`,
        "Set-Cookie": `__Host-agentid_tx_${id}=${cookie}; Max-Age=300; Path=/; Secure; HttpOnly; SameSite=Lax`,
      });
      response.end();
      return;
    }
    if (url.pathname === "/v0/authorize/wait" && transaction !== undefined) {
      response.writeHead(200, { "Content-Type": "text/html" });
      if (transaction.approved) {
        // Remembered, or reviewed: the page script continues with nothing to show.
        response.end("<h1>Signing you in</h1>");
        return;
      }
      if (options.review !== undefined) {
        const returnsTo = options.review.returnsTo ?? `${origin}/auth/agentid/callback`;
        response.end(
          [
            "<h1>Sign in to AIdeas</h1>",
            "<p>Browser authenticated. Sign-in review is required.</p>",
            `<p>Continue as</p><p>${options.review.continueAs}</p>`,
            "<p>The information this application requests changed since your last sign-in.</p>",
            "<button>Sign in</button><button>Cancel</button>",
            `<p>Returns to ${returnsTo}</p>`,
          ].join("\n"),
        );
        return;
      }
      // AgentID publishes the sign-in action for agents in a meta tag on the waiting page.
      const action = JSON.stringify({ type: "agentid_session_required", auth_token: jti });
      response.end(
        `<meta name="agentid-session-action" content='${action}'><h1>Signing you in</h1>`,
      );
      return;
    }
    if (
      url.pathname === "/v0/authorize/decision" &&
      request.method === "POST" &&
      transaction !== undefined &&
      options.review !== undefined
    ) {
      // The review's Sign in button.
      transaction.approved = authorized(jti, transaction, request.headers.cookie);
      response.writeHead(transaction.approved ? 200 : 400, { "Content-Type": "text/html" });
      response.end();
      return;
    }
    if (url.pathname === "/v0/authorize/continue" && transaction !== undefined) {
      if (!authorized(jti, transaction, request.headers.cookie)) {
        response.writeHead(400, { "Content-Type": "text/html" });
        response.end("<h1>Missing transaction cookie</h1>");
        return;
      }
      response.writeHead(transaction.approved ? 302 : 303, {
        Location: transaction.approved
          ? `${origin}/auth/agentid/callback?code=${token(16)}&state=${transaction.state}&iss=${encodeURIComponent(agentIdOrigin ?? "")}`
          : `/v0/authorize/wait?jti=${jti}`,
      });
      response.end();
      return;
    }
    response.writeHead(404, { "Content-Type": "text/html" });
    response.end("<h1>Not found</h1>");
  });

  origin = await listen(aideas);
  if (useAgentId) {
    agentIdOrigin = await listen(agentId);
  }
  return {
    origin,
    agentIdOrigin,
    requests,
    ideas,
    keys,
    keyClients,
    approve: (jti) => {
      const transaction = transactions.get(jti);
      if (transaction === undefined) {
        return false;
      }
      transaction.approved = true;
      return true;
    },
    close: async () => {
      await close(aideas);
      if (useAgentId) {
        await close(agentId);
      }
    },
  };
}
