/**
 * Real AgentID agent login, end to end and headless (AID-002 acceptance):
 *
 *   1. POST /api/agent-login on a running AIdeas.
 *   2. A headless Chromium opens login_url; AIdeas redirects it to AgentID's waiting page.
 *   3. The auth_token is read from that page, only once its origin is exactly
 *      https://auth.agentid.com, and approved with `agentmail inboxes authorize` for the inbox.
 *   4. The browser continues to AIdeas' callback; the script polls, collects the key once,
 *      checks the second poll says `collected`, and calls GET /api/me with the key.
 *
 * With --client labels (ADR-015) it signs in through one shared inbox once per label, then checks
 * every label's key still works (a sign-in revokes only the same label's older keys), that they
 * are one agent, and that each Change names the label of the key that made it: the first key
 * creates an idea, the second edits it, and the idea is left with status `dropped` (agents can't
 * delete; its ID is printed). With two or more inboxes and no labels it checks they land on the
 * same owner. With --check-expiry it keeps one extra login open and checks its poll answers 404
 * once 10 minutes have passed.
 *
 *   npm run e2e:agent-login -- --base-url http://localhost:8787 \
 *     --inbox my-agents@agentmail.to --client claude-code --client codex
 *
 * Needs: AGENTMAIL_API_KEY (an AgentMail key with App: Connect and App: Share Owner, from the
 * environment or .env.local), the `agentmail` CLI on PATH, and Playwright's Chromium
 * (`npx playwright-core install chromium-headless-shell` once). The browser keeps one profile per
 * inbox (scripts/lib/signin-browser.ts), so repeated runs reuse AgentID's enrollment of it; set
 * AIDEAS_BROWSER_PROFILE=off for a throwaway one. The callback must be registered
 * at AgentID for the base URL: production and http://localhost:8787 are.
 * Prints no key, token or secret; owner emails are shown masked.
 */
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { openSignInPage } from "./lib/signin-browser.ts";

const AGENTID_ORIGIN = "https://auth.agentid.com";

const { values } = parseArgs({
  options: {
    "base-url": { type: "string", default: "http://localhost:8787" },
    inbox: { type: "string", multiple: true, default: [] },
    client: { type: "string", multiple: true, default: [] },
    "check-expiry": { type: "boolean", default: false },
  },
});
const baseUrl = (values["base-url"] ?? "http://localhost:8787").replace(/\/$/, "");
const inboxes = values.inbox ?? [];
const clients = values.client ?? [];
if (inboxes.length === 0) {
  throw new Error("Pass at least one --inbox <address>.");
}
if (clients.length > 0 && inboxes.length !== 1) {
  throw new Error("With --client, pass exactly one --inbox: the shared inbox every client uses.");
}
if (process.env["AGENTMAIL_API_KEY"] === undefined || process.env["AGENTMAIL_API_KEY"] === "") {
  throw new Error("AGENTMAIL_API_KEY is not set (environment or .env.local).");
}

interface Started {
  login_url: string;
  poll_secret: string;
  expires_in: number;
  client: string;
}

interface Complete {
  status: "complete";
  agent_key: string;
  agent: { sub: string; email: string; name: string | null; owner_email: string };
  client: string;
}

interface SignedIn {
  agent: Complete["agent"];
  client: string;
  /** Kept in memory for the checks below; never printed. */
  key: string;
}

function mask(email: string): string {
  const [user = "", domain = ""] = email.split("@");
  return `${user.slice(0, 1)}***@${domain}`;
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Check failed: ${message}`);
  }
  console.info(`ok   ${message}`);
}

async function startLogin(client?: string): Promise<Started> {
  const response = await fetch(
    `${baseUrl}/api/agent-login`,
    client === undefined
      ? { method: "POST" }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ client }),
        },
  );
  if (!response.ok) {
    throw new Error(`POST /api/agent-login answered ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as Started;
}

async function poll(pollSecret: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${baseUrl}/api/agent-login/poll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ poll_secret: pollSecret }),
  });
  return { status: response.status, body: await response.json() };
}

/** Approves the waiting sign-in for `inbox`; the token goes to the CLI on stdin, not argv. */
function authorize(inbox: string, authToken: string): void {
  const result = spawnSync(
    "agentmail",
    ["inboxes", "authorize", "--inbox-id", inbox, "--json", "-", "--format", "json", "--quiet"],
    {
      input: JSON.stringify({ auth_token: authToken, accept_disclosure: true }),
      encoding: "utf8",
      env: process.env,
    },
  );
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`agentmail inboxes authorize failed (${result.status}): ${result.stderr}`);
  }
}

async function signIn(inbox: string, client?: string): Promise<SignedIn> {
  console.info(`\n${inbox}${client === undefined ? "" : ` as client ${client}`}`);
  const started = await startLogin(client);
  check(started.expires_in === 600, "the login lasts 600 seconds");
  check(
    started.client === (client ?? "unlabeled"),
    `the login carries the client label ${started.client}`,
  );
  const pending = await poll(started.poll_secret);
  check(
    JSON.stringify(pending.body) === JSON.stringify({ status: "pending" }),
    "the poll says pending before sign-in",
  );

  const browser = await openSignInPage(inbox);
  try {
    const { page } = browser;
    const callback = (url: URL) => url.href.startsWith(`${baseUrl}/auth/agentid/callback`);
    await page.goto(started.login_url);
    await page.waitForURL((url) => url.origin === AGENTID_ORIGIN || callback(url), {
      timeout: 30_000,
    });
    if (callback(new URL(page.url()))) {
      // The kept profile (ADR-018): AgentID remembered this browser's approval.
      console.info("ok   AgentID remembered this browser's approval; no new enrollment");
    } else {
      // The waiting page renders the token after it loads; read it only from AgentID's origin.
      let match: RegExpExecArray | null = null;
      for (let attempt = 0; attempt < 60 && match === null; attempt++) {
        if (new URL(page.url()).origin === AGENTID_ORIGIN) {
          match = /"auth_token":"([A-Za-z0-9_-]+)"/.exec(await page.content());
        }
        if (match === null) {
          await page.waitForTimeout(500);
        }
      }
      const where = new URL(page.url());
      check(
        where.origin === AGENTID_ORIGIN && match?.[1] !== undefined,
        `AIdeas sent the browser to AgentID's waiting page, which shows an auth token (at ${where.origin}${where.pathname})`,
      );
      authorize(inbox, match[1]);
      console.info("ok   agentmail inboxes authorize approved the sign-in");
      await page.waitForURL(`${baseUrl}/auth/agentid/callback**`, { timeout: 120_000 });
    }
    await page.waitForLoadState("domcontentloaded");
    const text = (await page.locator("main").textContent()) ?? "";
    check(text.includes("Signed in to AIdeas"), "the callback page says the agent is signed in");
  } finally {
    await browser.close();
  }

  const complete = await poll(started.poll_secret);
  const body = complete.body as Complete;
  check(
    complete.status === 200 && body.status === "complete",
    "the first poll after sign-in is complete",
  );
  check(
    /^aid1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(body.agent_key),
    "it carries an aid1 agent key",
  );
  check(body.client === started.client, `the key is labelled ${body.client}`);
  const again = await poll(started.poll_secret);
  check(
    JSON.stringify(again.body) === JSON.stringify({ status: "collected" }),
    "the second poll says collected",
  );

  const me = await fetch(`${baseUrl}/api/me`, {
    headers: { Authorization: `Bearer ${body.agent_key}` },
  });
  const meBody = (await me.json()) as {
    owner: { email: string };
    agent: { email: string };
    key: { client: string };
  };
  check(me.status === 200, "GET /api/me accepts the key");
  check(meBody.agent.email === inbox, `GET /api/me names the agent ${inbox}`);
  check(meBody.key.client === body.client, `GET /api/me names the client ${body.client}`);
  check(
    meBody.owner.email === body.agent.owner_email && meBody.owner.email.includes("@"),
    `GET /api/me returns the owner email (${mask(meBody.owner.email)})`,
  );
  return { agent: body.agent, client: body.client, key: body.agent_key };
}

async function api(key: string, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** ADR-015: every client's key works after all of them signed in, and Changes name the client. */
async function checkSharedInbox(signedIn: SignedIn[]): Promise<void> {
  console.info("\nShared inbox");
  check(
    new Set(signedIn.map((row) => row.agent.sub)).size === 1,
    `all ${signedIn.length} clients are one agent (${signedIn[0]?.agent.email})`,
  );
  for (const row of signedIn) {
    const me = await api(row.key, "GET", "/api/me");
    const body = (await me.json()) as { key?: { client?: string } };
    check(
      me.status === 200 && body.key?.client === row.client,
      `the ${row.client} key still works after every client signed in`,
    );
  }
  const [first, second] = signedIn;
  if (first === undefined || second === undefined) {
    return;
  }
  const created = await api(first.key, "POST", "/api/ideas", {
    title: `Shared inbox check ${new Date().toISOString()}`,
    notes: "Made by scripts/agent-login-e2e.ts (ADR-015). Safe to delete.",
  });
  const idea = (await created.json()) as { id: string };
  check(created.status === 201, `${first.client} created idea ${idea.id}`);
  const patched = await api(second.key, "PATCH", `/api/ideas/${idea.id}`, { status: "dropped" });
  check(patched.status === 200, `${second.client} set it to dropped`);
  const history = await api(first.key, "GET", `/api/ideas/${idea.id}/changes`);
  const { changes } = (await history.json()) as {
    changes: { actor: { kind: string; sub?: string; client?: string | null } }[];
  };
  const labels = changes.map((change) => change.actor.client ?? null);
  check(
    JSON.stringify(labels) === JSON.stringify([second.client, first.client]),
    `the idea's Changes name their clients, newest first: ${labels.join(", ")}`,
  );
  check(
    changes.every(
      (change) => change.actor.kind === "agent" && change.actor.sub === first.agent.sub,
    ),
    "both Changes name the same agent",
  );
}

const expiring = values["check-expiry"] ? await startLogin() : undefined;
const expiringAt = Date.now() + 601_000;

const signedIn: SignedIn[] = [];
if (clients.length > 0) {
  for (const client of clients) {
    signedIn.push(await signIn(inboxes[0] ?? "", client));
  }
  await checkSharedInbox(signedIn);
} else {
  for (const inbox of inboxes) {
    signedIn.push(await signIn(inbox));
  }
}
const agents = signedIn.map((row) => row.agent);
if (clients.length === 0 && agents.length > 1) {
  const owners = new Set(agents.map((agent) => agent.owner_email));
  check(owners.size === 1, `all ${agents.length} inboxes land on the same owner`);
  check(
    new Set(agents.map((agent) => agent.sub)).size === agents.length,
    "each inbox is its own agent",
  );
}

if (expiring !== undefined) {
  const wait = expiringAt - Date.now();
  if (wait > 0) {
    console.info(`\nWaiting ${Math.ceil(wait / 1000)} s for the extra login to expire...`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const expired = await poll(expiring.poll_secret);
  check(expired.status === 404, "a login older than 10 minutes answers 404");
}
console.info("\nAll checks passed.");
