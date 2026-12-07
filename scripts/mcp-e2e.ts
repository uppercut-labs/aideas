/**
 * The MCP connector end to end with real AgentID, headless (AID-005 acceptance):
 *
 *   1. The official MCP TypeScript client (@modelcontextprotocol/client) connects to /mcp, gets
 *      401, discovers the protected resource and authorization server metadata, registers itself
 *      dynamically under --client-name, and starts an authorization with PKCE S256.
 *   2. A headless Chromium opens AIdeas' authorization page, checks it names the client, presses
 *      "Continue with AgentID", reads the auth_token from AgentID's waiting page (only on exactly
 *      https://auth.agentid.com) and approves it with `agentmail inboxes authorize` for the inbox.
 *   3. AIdeas' callback sends the browser to the client's loopback redirect URI, where this script
 *      catches the code; the client exchanges it and calls every tool.
 *
 * With two or more --client-name values it connects each through the same inbox (ADR-015): the
 * first creates an idea, each later one updates it, then the script checks every client still
 * works and that each Change names its client's label. The idea is left with status `dropped`
 * (agents can't delete; its ID is printed), so point it at a database you can throw away.
 *
 *   npm run e2e:mcp -- --base-url http://localhost:8787 --inbox my-agents@agentmail.to \
 *     --client-name "AIdeas MCP check one" --client-name "AIdeas MCP check two"
 *
 * Needs what e2e:agent-login needs: AGENTMAIL_API_KEY (App: Connect and App: Share Owner), the
 * `agentmail` CLI on PATH and Playwright's Chromium. The base URL must be one AgentID redirects
 * to (production or http://localhost:8787). Prints no key, token or secret.
 */
import { parseArgs } from "node:util";
import { type ConnectedMcp, callMcpTool, check, connectMcp } from "./lib/mcp-agentid.ts";

const { values } = parseArgs({
  options: {
    "base-url": { type: "string", default: "http://localhost:8787" },
    inbox: { type: "string" },
    "client-name": { type: "string", multiple: true, default: [] },
  },
});
const baseUrl = (values["base-url"] ?? "http://localhost:8787").replace(/\/$/, "");
const inbox = values.inbox ?? "";
const clientNames = values["client-name"] ?? [];
if (inbox === "" || clientNames.length === 0) {
  throw new Error("Pass --inbox <address> and at least one --client-name <name>.");
}
if (process.env["AGENTMAIL_API_KEY"] === undefined || process.env["AGENTMAIL_API_KEY"] === "") {
  throw new Error("AGENTMAIL_API_KEY is not set (environment or .env.local).");
}

const call = callMcpTool;

const connected: ConnectedMcp[] = [];
for (const clientName of clientNames) {
  connected.push(await connectMcp({ baseUrl, inbox, clientName }));
}

const [creator, ...editors] = connected;
if (creator === undefined) {
  throw new Error("No client connected.");
}
console.info("\nTools");
const idea = await call(creator, "create_idea", {
  title: `MCP check ${new Date().toISOString()}`,
  pitch: "Made by the AID-005 MCP check; safe to delete.",
  tags: ["aid-005-check"],
});
const id = String(idea["id"]);
check(id.length === 36, `${creator.label} created idea ${id}`);
const got = await call(creator, "get_idea", { id });
check(got["id"] === id, "get_idea reads it back");
const listed = (await call(creator, "list_ideas", { not_built: true })) as {
  ideas: { id: string }[];
};
check(
  listed.ideas.some((row) => row.id === id),
  "list_ideas with not_built includes it",
);
for (const editor of editors) {
  await call(editor, "update_idea", { id, next_step: `Checked by ${editor.label}` });
  console.info(`ok   ${editor.label} updated it`);
}
const last = connected.at(-1) ?? creator;
await call(last, "update_idea", { id, status: "dropped" });
console.info(`ok   ${last.label} set it to dropped (agents can't delete)`);

for (const each of connected) {
  const again = (await call(each, "list_ideas", {})) as { ideas: unknown[] };
  check(Array.isArray(again.ideas), `${each.label} still works after every client connected`);
}

const changes = (await call(creator, "list_changes", { id })) as {
  changes: { summary: string; actor: { kind: string; sub?: string; client?: string | null } }[];
};
for (const change of changes.changes) {
  console.info(`     ${change.actor.client ?? "(none)"}: ${change.summary}`);
}
const labels = changes.changes.map((change) => change.actor.client);
for (const each of connected) {
  check(labels.includes(each.label), `a Change names the client ${each.label}`);
}
const subjects = new Set(changes.changes.map((change) => change.actor.sub));
check(subjects.size === 1, "every Change was made by the same agent (one shared inbox)");

for (const each of connected) {
  await each.client.close();
}
console.info(`\nDone. Idea ${id} is left with status dropped.`);
