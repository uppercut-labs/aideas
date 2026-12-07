/**
 * The automated end-to-end suite for every agent tool (AID-008, ADR-006, ADR-015, SPEC section 9).
 * Real agents (Claude Code, Codex and Cursor Agent, headless, each with an explicit model and
 * effort) sign in to a real AIdeas through the one shared AgentMail inbox, each with its own client
 * label, and do the SPEC scenario themselves:
 *
 *   Phase 1, agent key   each tool runs `aideas login --client <label>` (real AgentID, approved
 *                        headlessly with `agentmail inboxes authorize`), adds an idea and lists
 *                        the ideas not built yet.
 *   MCP sign-in          the suite connects an MCP client under each tool's name through
 *                        "Continue with AgentID", so the grant carries the tool's label, and hands
 *                        the tool the access token as a Bearer header for its own MCP client.
 *   Phase 2, MCP         each tool lists not-built ideas, edits the idea another tool added
 *                        (update_idea) and reads it back with its MCP client, then lists again with
 *                        its saved agent key.
 *   Checks               every key and MCP grant still works after every tool signed in; the
 *                        person's view (the domain functions behind the person's routes) shows one
 *                        agent, the shared inbox, with every tool's label, and every Change names
 *                        the right agent and label; then
 *                          --target local       the person cuts the agent off: every key and MCP
 *                                               token gets 401, whatever its label;
 *                          --target production  the person revokes one tool's key and grant: that
 *                                               tool gets 401 and the others keep working. The
 *                                               agent is never cut off on production (that would
 *                                               cut off every one of the owner's tools), and every
 *                                               key and grant the run made is revoked at the end.
 *
 * A failure names the agent, the step and the response. Evidence (results.json, the person's view,
 * each tool's redacted transcript) goes to --evidence, outside the repository; render the page with
 * `npm run e2e:report`.
 *
 *   npm run e2e:agents -- --target local --evidence ../aideas-e2e-local
 *   npm run e2e:agents -- --target production --evidence ../aideas-e2e-production
 *
 * Local runs make and delete a temporary Neon branch and start `wrangler pages dev` on port 8787.
 * Production runs leave the ideas they create (titled "End-to-end test idea ..."), so the owner
 * sees them. Needs, in .env.local or the environment: AIDEAS_E2E_INBOX (the shared inbox),
 * NEON_API_KEY, AGENTMAIL_API_KEY (the shared inbox's key, App: Connect and App: Share Owner),
 * AIDEAS_E2E_ANTHROPIC_API_KEY (an Anthropic API key for Claude Code), CURSOR_API_KEY, a Codex login
 * (or OPENAI_API_KEY with AIDEAS_E2E_CODEX_AUTH=api-key), and for local runs AGENTID_CLIENT_ID and
 * AGENTID_CLIENT_SECRET; plus `claude`, `codex`, Cursor Agent, `agentmail` and Playwright's
 * Chromium. Prints no key or token.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { neon } from "@neondatabase/serverless";
import { packAndInstall } from "../cli/scripts/packed.ts";
import { FileStore } from "../cli/src/store.ts";
import { cutOffAgent, revokeAgentKey, revokeGrant } from "../src/agents.ts";
import {
  AGENT_LABELS,
  AGENT_TOOLS,
  type AgentLabel,
  type AgentRunResult,
  runAgent,
} from "./lib/agent-runners.ts";
import { type LocalAideas, onExit, startLocalAideas } from "./lib/local-aideas.ts";
import { type ConnectedMcp, callMcpTool, connectMcp } from "./lib/mcp-agentid.ts";
import { connectionUri, timestampedName } from "./lib/neon.ts";
import { type PersonView, readPersonView } from "./lib/person-view.ts";
import { sharedProfileSetting } from "./lib/signin-browser.ts";

/** The one AgentMail inbox every tool signs in through (ADR-015), from AIDEAS_E2E_INBOX. */
export const SHARED_INBOX = process.env["AIDEAS_E2E_INBOX"] ?? "";
const PRODUCTION = "https://aideas-app.pages.dev";

const { values } = parseArgs({
  options: {
    target: { type: "string", default: "local" },
    agents: { type: "string", default: AGENT_LABELS.join(",") },
    evidence: { type: "string" },
    "timeout-minutes": { type: "string", default: "12" },
  },
});
const target = values.target === "production" ? "production" : "local";
if (values.target !== "local" && values.target !== "production") {
  throw new Error("--target is local or production.");
}
const labels = (values.agents ?? "").split(",").map((label) => label.trim()) as AgentLabel[];
for (const label of labels) {
  if (!AGENT_LABELS.includes(label)) {
    throw new Error(`Unknown agent ${label}; choose from ${AGENT_LABELS.join(", ")}.`);
  }
}
const stamp = timestampedName("run").slice("run-".length);
const evidence = values.evidence ?? join(process.cwd(), "..", `aideas-agents-e2e-${stamp}`);
const timeoutMs = Number(values["timeout-minutes"] ?? "12") * 60_000;
for (const name of ["AIDEAS_E2E_INBOX", "AGENTMAIL_API_KEY", "NEON_API_KEY"]) {
  if ((process.env[name] ?? "") === "") {
    throw new Error(`${name} is not set (environment or .env.local).`);
  }
}

// --- Results ------------------------------------------------------------------------------------

export interface StepResult {
  agent: string;
  step: string;
  ok: boolean;
  ms: number;
  detail: string;
}

export interface AgentOutcome {
  label: AgentLabel;
  displayName: string;
  model: string;
  effort: string;
  createdId?: string;
  createdTitle?: string;
  editedId?: string;
  keyId?: string;
  grantLabel?: string;
  phase1Ms?: number;
  phase2Ms?: number;
  mcpSignInMs?: number;
}

export interface SuiteResults {
  kind: "agents-e2e";
  target: "local" | "production";
  baseUrl: string;
  run: string;
  startedAt: string;
  finishedAt: string;
  inbox: string;
  platform: string;
  passed: boolean;
  steps: StepResult[];
  agents: AgentOutcome[];
  failures: string[];
  /** Ideas left on the target (production keeps them for the owner). */
  ideasLeft: { id: string; title: string; by: string }[];
  personView?: {
    agents: { email: string; keys: string[]; grants: string[]; cut_off: boolean }[];
    notBuilt: number;
    changes: { idea: string; client: string | null; kind: string; summary: string }[];
  };
}

const results: SuiteResults = {
  kind: "agents-e2e",
  target,
  baseUrl: target === "production" ? PRODUCTION : "http://localhost:8787",
  run: stamp,
  startedAt: new Date().toISOString(),
  finishedAt: "",
  inbox: SHARED_INBOX,
  platform: `${process.platform === "win32" ? "Windows" : process.platform} ${process.arch}`,
  passed: false,
  steps: [],
  agents: labels.map((label) => ({
    label,
    displayName: AGENT_TOOLS[label].displayName,
    model: AGENT_TOOLS[label].model,
    effort: AGENT_TOOLS[label].effort,
  })),
  failures: [],
  ideasLeft: [],
};

/** Secrets that must never reach a transcript or the evidence; replaced when they do. */
const secrets = new Set<string>(
  [
    "AGENTMAIL_API_KEY",
    "AIDEAS_E2E_ANTHROPIC_API_KEY",
    "CURSOR_API_KEY",
    "OPENAI_API_KEY",
    "NEON_API_KEY",
  ]
    .map((name) => process.env[name] ?? "")
    .filter((value) => value.length > 8),
);

/** One-time sign-in links: expired within 10 minutes, but never published. */
const SIGN_IN_LINK = /\/auth\/agentid\/login\/[0-9a-f-]{36}/g;

function redact(text: string): { text: string; leaked: boolean } {
  let out = text.replace(SIGN_IN_LINK, "/auth/agentid/login/[redacted]");
  let leaked = false;
  for (const secret of secrets) {
    if (out.includes(secret)) {
      leaked = true;
      out = out.split(secret).join("[redacted]");
    }
  }
  return { text: out, leaked };
}

/** A failed step: it names the agent, the step and the response (AID-008 criterion 3). */
class StepFailure extends Error {}

async function step<T>(agent: string, name: string, fn: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    const value = await fn();
    // A step's string result is shown as its detail, with any key or token in it redacted.
    const detail = typeof value === "string" ? redact(value).text : "";
    results.steps.push({ agent, step: name, ok: true, ms: Date.now() - started, detail });
    console.info(`ok   [${agent}] ${name}${detail === "" ? "" : `: ${detail}`}`);
    return value;
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error)).text;
    results.steps.push({ agent, step: name, ok: false, ms: Date.now() - started, detail: message });
    const line = `[${agent}] ${name}: ${message}`;
    results.failures.push(line);
    console.error(`FAIL ${line}`);
    throw new StepFailure(line);
  }
}

function expect(condition: boolean, response: string): asserts condition {
  if (!condition) {
    throw new Error(response);
  }
}

// --- HTTP as an agent -------------------------------------------------------------------------

interface Answer {
  status: number;
  body: unknown;
  text: string;
}

async function http(key: string, method: string, path: string, body?: unknown): Promise<Answer> {
  const response = await fetch(`${results.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: keep the text for the failure message.
  }
  return { status: response.status, body: parsed, text: text.slice(0, 400) };
}

function describe(method: string, path: string, answer: Answer): string {
  return `${method} ${path} answered ${answer.status} ${answer.text}`;
}

/** One MCP request with a raw Bearer token: the status and the first part of the body. */
async function mcpList(token: string): Promise<Answer> {
  const response = await fetch(`${results.baseUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const text = await response.text();
  return { status: response.status, body: null, text: text.slice(0, 400) };
}

// --- The agents' tasks ----------------------------------------------------------------------

function titleFor(label: AgentLabel): string {
  return `End-to-end test idea by ${AGENT_TOOLS[label].displayName} (${label}), run ${stamp}`;
}

function phase1Task(label: AgentLabel): string {
  const tool = AGENT_TOOLS[label];
  return `# Task for ${tool.displayName} (client label \`${label}\`)

You are testing AIdeas, where a person's agents keep that person's ideas. The AIdeas server is ${results.baseUrl}. Its agent guide is ${results.baseUrl}/agent.md if you need it, but the steps below are enough.

Use the \`aideas\` command in a terminal. The environment already sets AIDEAS_BASE_URL, AIDEAS_CLIENT and the AgentMail variables. Never print environment variables, keys or tokens, and do not change any file.

1. Sign in as yourself through the shared inbox, with your client label:

   aideas login --inbox ${SHARED_INBOX} --client ${label} --json

   It approves the sign-in by itself, so it can take up to two minutes. Wait for it.
2. Add this idea, exactly as written:

   aideas add "${titleFor(label)}" --pitch "Added by ${tool.displayName}, signed in as ${SHARED_INBOX}, during the AIdeas end-to-end run ${stamp}." --status planned --next-step "Another agent edits this idea in the same run." --json

   Note the \`id\` it prints.
3. List the ideas that are not built yet:

   aideas list --not-built --json

4. Reply with exactly one line of JSON and nothing else:

   {"signed_in_as": "<agent email from step 1>", "client": "<client from step 1>", "created_id": "<id from step 2>", "not_built_ids": ["<every id from step 3>"]}
`;
}

function nextStepFor(label: AgentLabel): string {
  return `Reviewed by ${AGENT_TOOLS[label].displayName} (${label}) over MCP in run ${stamp}.`;
}

function phase2Task(label: AgentLabel, targetId: string, targetBy: AgentLabel): string {
  const tool = AGENT_TOOLS[label];
  return `# Task for ${tool.displayName} (client label \`${label}\`)

You are testing AIdeas, where a person's agents keep that person's ideas. The AIdeas MCP server is connected to you as \`aideas\` and is already signed in as you. Use its tools for steps 1 to 3, not the terminal. Never print environment variables, keys or tokens, and do not change any file.

1. Call the \`list_ideas\` tool with \`not_built\` set to true.
2. Call the \`update_idea\` tool for the idea with id \`${targetId}\`, which another agent (${AGENT_TOOLS[targetBy].displayName}) added, and set only its \`next_step\` to exactly:

   ${nextStepFor(label)}

3. Call the \`get_idea\` tool for id \`${targetId}\` and read its \`next_step\`.
4. In a terminal, list the not-built ideas again with your saved agent key: \`aideas list --not-built --json\`.
5. Reply with exactly one line of JSON and nothing else:

   {"edited_id": "${targetId}", "next_step": "<next_step from step 3>", "mcp_not_built_ids": ["<every id from step 1>"], "cli_not_built_count": <how many ideas step 4 listed>}
`;
}

/** The last `{...}` line in an agent's answer, parsed. */
function answerJson(run: AgentRunResult): Record<string, unknown> {
  const candidates = run.finalText.match(/\{[^{}]*(\[[^\]]*\][^{}]*)*\}/g) ?? [];
  for (const candidate of candidates.reverse()) {
    try {
      return JSON.parse(candidate) as Record<string, unknown>;
    } catch {
      // Not this one; try the one before.
    }
  }
  throw new Error(
    `the agent's answer has no JSON line (exit ${run.exitCode}${run.timedOut ? ", timed out" : ""}): ${run.finalText.slice(-300) || run.stderr.slice(-300)}`,
  );
}

function saveTranscript(label: AgentLabel, phase: string, run: AgentRunResult): boolean {
  const out = redact(`${run.stdout}\n--- stderr ---\n${run.stderr}`);
  writeFileSync(join(evidence, "transcripts", `${label}-${phase}.jsonl`), out.text);
  return out.leaked;
}

// --- The run ---------------------------------------------------------------------------------

mkdirSync(join(evidence, "transcripts"), { recursive: true });
// Working folders (the CLI install, each tool's home and saved key, the server's state) stay out of
// the evidence and are deleted at the end; a path without spaces keeps every tool's shell happy.
const scratch = join(tmpdir(), `aideas-agents-e2e-${stamp}`);
mkdirSync(join(scratch, "cli"), { recursive: true });
let local: LocalAideas | undefined;
const connections = new Map<AgentLabel, ConnectedMcp>();
const keys = new Map<AgentLabel, string>();
let agentSub = "";
let ownerEmail = "";
let databaseUrl = "";

/** Revokes every key and MCP grant this run made on production; the ideas stay for the owner. */
async function revokeProductionCredentials(): Promise<void> {
  const query = neon(databaseUrl);
  const ownerId = (
    (await query`select id from owners where email = ${ownerEmail}`) as { id: string }[]
  )[0]?.id;
  if (ownerId === undefined) {
    return;
  }
  for (const key of keys.values()) {
    await revokeAgentKey(query, ownerId, agentSub, key.split(".")[1] ?? "");
  }
  const grants = (await query`
    select id from mcp_grants
     where agent_sub = ${agentSub} and revoked_at is null and created_at >= ${results.startedAt}
  `) as { id: string }[];
  for (const grant of grants) {
    await revokeGrant(query, ownerId, grant.id);
  }
  console.info(`     revoked this run's ${keys.size} agent keys and ${grants.length} MCP grants`);
}

/**
 * Runs every cleanup step even when one fails (MCP clients, production credentials, the local
 * server and its Neon branch, the scratch folder), then throws the first failure.
 */
async function cleanup(): Promise<void> {
  const failures: unknown[] = [];
  const attempt = async (what: string, fn: () => Promise<void> | void) => {
    try {
      await fn();
    } catch (error) {
      console.error(`Cleanup: ${what} failed: ${String(error)}`);
      failures.push(error);
    }
  };
  for (const connected of connections.values()) {
    await attempt("closing an MCP client", () => connected.client.close());
  }
  if (target === "production" && databaseUrl !== "" && agentSub !== "") {
    await attempt("revoking this run's keys and grants", revokeProductionCredentials);
  }
  if (local !== undefined) {
    await attempt("stopping the local AIdeas and deleting its Neon branch", local.stop);
  }
  await attempt("deleting the scratch folder", () =>
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }),
  );
  if (failures.length > 0) {
    throw failures[0];
  }
}
onExit(cleanup);

try {
  console.info(`AIdeas agent suite, run ${stamp}, target ${target}, evidence in ${evidence}\n`);
  let installed = "";
  await step("suite", "pack and install the aideas CLI", async () => {
    installed = (await packAndInstall(join(scratch, "cli"))).bin;
    return "installed from its tarball";
  });
  if (target === "local") {
    local = await step("suite", "start a local AIdeas on a temporary Neon branch", async () => {
      return await startLocalAideas(join(scratch, "server"));
    });
    databaseUrl = local.databaseUrl;
  } else {
    databaseUrl = await connectionUri("main", { pooled: true });
  }
  const basePath = [
    dirname(process.execPath),
    dirname(installed),
    ...(process.env["AIDEAS_E2E_PATH"] ?? "").split(process.platform === "win32" ? ";" : ":"),
  ].filter((entry) => entry !== "");
  const agentEnv = (label: AgentLabel): Record<string, string> => ({
    AIDEAS_BASE_URL: results.baseUrl,
    AIDEAS_CLIENT: label,
    AIDEAS_CONFIG_DIR: join(scratch, label, "aideas-config"),
    AIDEAS_KEY_STORE: "file",
    AGENTMAIL_API_KEY: process.env["AGENTMAIL_API_KEY"] ?? "",
    AGENTMAIL_INBOX_ID: SHARED_INBOX,
    // One kept browser profile for the shared inbox across every tool and run (ADR-018).
    AIDEAS_BROWSER_PROFILE: sharedProfileSetting(),
    PLAYWRIGHT_BROWSERS_PATH:
      process.env["PLAYWRIGHT_BROWSERS_PATH"] ??
      (process.platform === "win32"
        ? join(process.env["LOCALAPPDATA"] ?? "", "ms-playwright")
        : join(process.env["HOME"] ?? "", "Library", "Caches", "ms-playwright")),
  });
  const outcome = (label: AgentLabel) => {
    const found = results.agents.find((agent) => agent.label === label);
    if (found === undefined) {
      throw new Error(`No outcome for ${label}.`);
    }
    return found;
  };

  // Phase 1: every tool signs in with its agent key, adds an idea and lists not built.
  for (const label of labels) {
    const run = await runAgent(AGENT_TOOLS[label], {
      folder: join(scratch, label, "phase-1"),
      path: basePath,
      env: agentEnv(label),
      mcpUrl: `${results.baseUrl}/mcp`,
      task: phase1Task(label),
      timeoutMs,
    });
    outcome(label).phase1Ms = run.durationMs;
    const leaked = saveTranscript(label, "phase-1", run);
    const answer = await step(
      label,
      "sign in with an agent key, add an idea, list not built",
      async () => {
        expect(!leaked, "a key or token appeared in the transcript");
        expect(
          run.exitCode === 0 && !run.timedOut,
          `the run ended with exit ${run.exitCode}${run.timedOut ? " (timed out)" : ""}: ${run.stderr.slice(-400)}`,
        );
        const json = answerJson(run);
        expect(
          json["signed_in_as"] === SHARED_INBOX,
          `it signed in as ${String(json["signed_in_as"])}`,
        );
        expect(json["client"] === label, `its key is labelled ${String(json["client"])}`);
        expect(typeof json["created_id"] === "string", `no created_id in ${JSON.stringify(json)}`);
        return json;
      },
    );
    const createdId = String(answer["created_id"]);
    outcome(label).createdId = createdId;
    outcome(label).createdTitle = titleFor(label);
    const key = await step(label, "the agent key is saved and works", async () => {
      const saved = await new FileStore(join(scratch, label, "aideas-config")).get(
        `${new URL(results.baseUrl).origin}/${label}`,
      );
      expect(saved?.startsWith("aid1.") === true, "no aid1 key in the tool's file store");
      secrets.add(saved);
      const me = await http(saved, "GET", "/api/me");
      const body = me.body as {
        owner?: { email?: string };
        agent?: { sub?: string; email?: string };
        key?: { id?: string; client?: string };
      };
      expect(me.status === 200, describe("GET", "/api/me", me));
      expect(body.agent?.email === SHARED_INBOX, `GET /api/me names ${body.agent?.email}`);
      expect(body.key?.client === label, `GET /api/me names the client ${body.key?.client}`);
      agentSub = agentSub === "" ? (body.agent?.sub ?? "") : agentSub;
      expect(body.agent?.sub === agentSub, "a second agent appeared; every tool must be one agent");
      ownerEmail = body.owner?.email ?? "";
      outcome(label).keyId = body.key?.id ?? "";
      return saved;
    });
    keys.set(label, key);
    await step(label, "its idea exists with the exact title", async () => {
      const got = await http(key, "GET", `/api/ideas/${createdId}`);
      const idea = got.body as { title?: string; not_built?: boolean };
      expect(got.status === 200, describe("GET", `/api/ideas/${createdId}`, got));
      expect(idea.title === titleFor(label), `the idea's title is ${idea.title}`);
      expect(idea.not_built === true, "the idea is not listed as not built");
      results.ideasLeft.push({ id: createdId, title: titleFor(label), by: label });
      return createdId;
    });
  }

  // MCP sign-in: one grant per tool, under the tool's name, through Continue with AgentID.
  for (const label of labels) {
    const started = Date.now();
    const connected = await step(
      label,
      "sign in to the MCP connector through AgentID",
      async () => {
        const made = await connectMcp({
          baseUrl: results.baseUrl,
          inbox: SHARED_INBOX,
          clientName: AGENT_TOOLS[label].mcpClientName,
        });
        expect(made.label === label, `the grant's label is ${made.label}, not ${label}`);
        secrets.add(made.accessToken());
        return made;
      },
    );
    connections.set(label, connected);
    outcome(label).grantLabel = connected.label;
    outcome(label).mcpSignInMs = Date.now() - started;
  }

  // Phase 2: every tool edits another tool's idea over MCP and lists not built with its key.
  for (const [index, label] of labels.entries()) {
    const targetBy = labels[(index + labels.length - 1) % labels.length] ?? label;
    const targetId = outcome(targetBy).createdId ?? "";
    const connected = connections.get(label);
    if (connected === undefined) {
      continue;
    }
    const run = await runAgent(AGENT_TOOLS[label], {
      folder: join(scratch, label, "phase-2"),
      path: basePath,
      env: { ...agentEnv(label), AIDEAS_MCP_TOKEN: connected.accessToken() },
      mcpUrl: `${results.baseUrl}/mcp`,
      task: phase2Task(label, targetId, targetBy),
      timeoutMs,
    });
    outcome(label).phase2Ms = run.durationMs;
    const leaked = saveTranscript(label, "phase-2", run);
    await step(
      label,
      `edit ${targetBy}'s idea over MCP, list not built over MCP and by key`,
      async () => {
        expect(!leaked, "a key or token appeared in the transcript");
        expect(
          run.exitCode === 0 && !run.timedOut,
          `the run ended with exit ${run.exitCode}${run.timedOut ? " (timed out)" : ""}: ${run.stderr.slice(-400)}`,
        );
        const json = answerJson(run);
        expect(json["edited_id"] === targetId, `it edited ${String(json["edited_id"])}`);
        expect(
          json["next_step"] === nextStepFor(label),
          `get_idea read next_step ${JSON.stringify(json["next_step"])}`,
        );
        const listed = json["mcp_not_built_ids"];
        expect(
          Array.isArray(listed) && listed.includes(targetId),
          "list_ideas (not built) did not include the idea it edited",
        );
        expect(
          typeof json["cli_not_built_count"] === "number" &&
            json["cli_not_built_count"] >= labels.length,
          `aideas list --not-built listed ${String(json["cli_not_built_count"])}`,
        );
        return targetId;
      },
    );
    outcome(label).editedId = targetId;
  }

  // Every tool's key and grant still works after all of them signed in (ADR-015).
  for (const label of labels) {
    await step(
      label,
      "its agent key and MCP grant still work after every tool signed in",
      async () => {
        const me = await http(keys.get(label) ?? "", "GET", "/api/me");
        expect(me.status === 200, describe("GET", "/api/me", me));
        const connected = connections.get(label);
        expect(connected !== undefined, "no MCP connection");
        const listed = await callMcpTool(connected, "list_ideas", { not_built: true });
        expect(Array.isArray(listed["ideas"]), "list_ideas returned no ideas array");
        return "";
      },
    );
  }

  // The person's view: one agent with every label; every Change names the right agent and label.
  const created = labels.map((label) => outcome(label).createdId ?? "");
  const view: PersonView = await step(
    "person",
    "read the person's view of ideas and agents",
    async () => readPersonView(databaseUrl, ownerEmail, created),
  );
  results.personView = {
    agents: view.agents.map((agent) => ({
      email: agent.email,
      keys: agent.keys.map((key) => key.client).sort(),
      grants: agent.grants.map((grant) => grant.client).sort(),
      cut_off: agent.cut_off_at !== null,
    })),
    notBuilt: view.notBuilt.length,
    changes: created.flatMap((id) =>
      (view.changes[id] ?? []).map((change) => ({
        idea: id,
        client: change.actor.kind === "agent" ? change.actor.client : null,
        kind: change.actor.kind,
        summary: change.summary,
      })),
    ),
  };
  writeFileSync(join(evidence, "person-view.json"), JSON.stringify(view, null, 2));
  await step(
    "person",
    `one agent, ${SHARED_INBOX}, with every tool's key and MCP grant`,
    async () => {
      const shared = view.agents.filter((agent) => agent.email === SHARED_INBOX);
      expect(shared.length === 1, `the person sees ${shared.length} agents for the shared inbox`);
      const agent = shared[0];
      expect(
        agent?.sub === agentSub,
        "the shared inbox's agent is not the one the tools signed in as",
      );
      for (const label of labels) {
        expect(
          agent.keys.some((key) => key.client === label),
          `no working ${label} key on the Agents page`,
        );
        expect(
          agent.grants.some((grant) => grant.client === label),
          `no working ${label} MCP grant on the Agents page`,
        );
      }
      return `labels ${labels.join(", ")}`;
    },
  );
  await step("person", "every Change names the right agent and client label", async () => {
    for (const [index, label] of labels.entries()) {
      const id = outcome(label).createdId ?? "";
      const editor = labels[(index + 1) % labels.length] ?? label;
      const changes = view.changes[id] ?? [];
      const got = changes.map((change) =>
        change.actor.kind === "agent"
          ? `${change.actor.sub === agentSub ? "shared" : change.actor.sub}:${change.actor.client}`
          : "person",
      );
      const want = [`shared:${editor}`, `shared:${label}`];
      expect(
        JSON.stringify(got) === JSON.stringify(want),
        `idea ${id} has Changes ${got.join(", ")}; expected ${want.join(", ")} (newest first)`,
      );
      expect(
        view.notBuilt.some((idea) => idea.id === id),
        `idea ${id} is missing from the not-built list`,
      );
    }
    return `${labels.length * 2} Changes`;
  });

  if (target === "local") {
    const query = neon(databaseUrl);
    await step("person", "cut the agent off (POST /api/agents/:sub/cut-off)", async () => {
      const cut = await cutOffAgent(query, view.ownerId, agentSub);
      expect(cut.cut_off_at !== null, "the agent was not cut off");
      return cut.cut_off_at ?? "";
    });
    for (const label of labels) {
      await step(label, "after the cut-off its agent key and MCP token get 401", async () => {
        const me = await http(keys.get(label) ?? "", "GET", "/api/me");
        const code = (me.body as { error?: { code?: string } }).error?.code;
        expect(me.status === 401 && code === "agent_cut_off", describe("GET", "/api/me", me));
        const mcp = await mcpList(connections.get(label)?.accessToken() ?? "");
        expect(mcp.status === 401, `POST /mcp answered ${mcp.status} ${mcp.text}`);
        return "401 agent_cut_off and 401 on /mcp";
      });
    }
  } else {
    const query = neon(databaseUrl);
    const [revoked, ...others] = [...labels].reverse();
    if (revoked !== undefined) {
      await step("person", `revoke ${revoked}'s key and MCP grant (not a cut-off)`, async () => {
        const keyId = outcome(revoked).keyId ?? "";
        await revokeAgentKey(query, view.ownerId, agentSub, keyId);
        const grant = (view.agents[0]?.grants ?? []).find((each) => each.client === revoked);
        expect(grant !== undefined, `no ${revoked} grant to revoke`);
        await revokeGrant(query, view.ownerId, grant.id);
        return `key ${keyId}`;
      });
      await step(revoked, "its revoked key and MCP token get 401", async () => {
        const me = await http(keys.get(revoked) ?? "", "GET", "/api/me");
        expect(me.status === 401, describe("GET", "/api/me", me));
        const mcp = await mcpList(connections.get(revoked)?.accessToken() ?? "");
        expect(mcp.status === 401, `POST /mcp answered ${mcp.status} ${mcp.text}`);
        return "401 on /api/me and /mcp";
      });
      for (const label of others) {
        await step(label, `still works after ${revoked} was revoked`, async () => {
          const me = await http(keys.get(label) ?? "", "GET", "/api/me");
          expect(me.status === 200, describe("GET", "/api/me", me));
          const mcp = await mcpList(connections.get(label)?.accessToken() ?? "");
          expect(mcp.status === 200, `POST /mcp answered ${mcp.status} ${mcp.text}`);
          return "200 on /api/me and /mcp";
        });
      }
    }
  }
  results.passed = results.failures.length === 0;
} catch (error) {
  if (!(error instanceof StepFailure)) {
    const message = redact(
      error instanceof Error ? (error.stack ?? error.message) : String(error),
    ).text;
    results.failures.push(`[suite] unexpected error: ${message}`);
    console.error(message);
  }
} finally {
  try {
    await cleanup();
  } catch (error) {
    results.failures.push(`[suite] cleanup: ${String(error)}`);
    results.passed = false;
    console.error(`Cleanup failed: ${String(error)}`);
  }
  results.finishedAt = new Date().toISOString();
  writeFileSync(join(evidence, "results.json"), redact(JSON.stringify(results, null, 2)).text);
  console.info(
    `\n${results.passed ? "All agent checks passed" : `FAILED (${results.failures.length})`}. Evidence: ${evidence}`,
  );
  for (const idea of target === "production" ? results.ideasLeft : []) {
    console.info(`     left on production: ${idea.id} ${idea.title}`);
  }
  process.exitCode = results.passed ? 0 : 1;
}
