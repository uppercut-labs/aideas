/**
 * Renders the end-to-end results page (AID-008) from the suite's results.json files and optional
 * extra sections, as one static HTML file with no scripts and no outside requests:
 *
 *   npm run e2e:report -- --out docs/e2e-results.html \
 *     ../aideas-e2e-local/results.json ../aideas-e2e-production/results.json \
 *     --section docs/e2e-sections/macos-cli.json --section docs/e2e-sections/grok.json
 *
 * A section file is `{ "heading": "...", "status": "passed" | "failed" | "pending",
 * "paragraphs": ["..."], "table"?: { "head": [...], "rows": [[...]] }, "pre"?: "..." }`.
 * Headings name what each section is; there are no slogans and no eyebrows (CODING_STANDARDS.md).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { SuiteResults } from "./agents-e2e.ts";

interface Section {
  heading: string;
  status: "passed" | "failed" | "pending";
  paragraphs: string[];
  table?: { head: string[]; rows: string[][] };
  pre?: string;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string", default: "docs/e2e-results.html" },
    section: { type: "string", multiple: true, default: [] },
    title: { type: "string", default: "AIdeas agent end-to-end results" },
    "sections-first": { type: "boolean", default: false },
  },
});

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function seconds(ms: number | undefined): string {
  return ms === undefined ? "-" : `${Math.round(ms / 1000)} s`;
}

/** US Central time with AM/PM, the way the owner reads times. */
function central(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Chicago",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** Step details name times as ISO strings in UTC; the owner reads US Central. */
function centralTimes(text: string): string {
  return text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, (iso) => central(iso));
}

function badge(status: Section["status"]): string {
  const label = { passed: "Passed", failed: "Failed", pending: "Pending" }[status];
  return `<span class="badge ${status}">${label}</span>`;
}

function table(head: string[], rows: string[][]): string {
  return `<table><thead><tr>${head.map((cell) => `<th>${escapeHtml(cell)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;
}

function suiteSection(results: SuiteResults): string {
  const where =
    results.target === "production"
      ? `production, ${results.baseUrl}`
      : `a local AIdeas (${results.baseUrl}) on a temporary Neon branch, deleted afterwards`;
  const parts: string[] = [];
  parts.push(
    `<h2>${results.target === "production" ? "Production run" : "Local run"} ${badge(results.passed ? "passed" : "failed")}</h2>`,
  );
  parts.push(
    `<p>Run ${escapeHtml(results.run)} against ${escapeHtml(where)}, from ${escapeHtml(central(results.startedAt))} to ${escapeHtml(central(results.finishedAt))} (US Central), on ${escapeHtml(results.platform)}. Every tool signed in through the shared inbox <code>${escapeHtml(results.inbox)}</code> with its own client label.</p>`,
  );
  parts.push("<h3>Agents</h3>");
  parts.push(
    table(
      [
        "Tool",
        "Label",
        "Model",
        "Effort",
        "Key sign-in, add, list",
        "MCP sign-in",
        "MCP edit, lists",
        "Idea it added",
        "Idea it edited",
      ],
      results.agents.map((agent) => [
        agent.displayName,
        agent.label,
        agent.model,
        agent.effort,
        seconds(agent.phase1Ms),
        seconds(agent.mcpSignInMs),
        seconds(agent.phase2Ms),
        agent.createdId ?? "-",
        agent.editedId ?? "-",
      ]),
    ),
  );
  parts.push("<h3>Checks</h3>");
  parts.push(
    table(
      ["Result", "Who", "Step", "Time", "Detail"],
      results.steps.map((step) => [
        step.ok ? "ok" : "FAILED",
        step.agent,
        step.step,
        seconds(step.ms),
        centralTimes(step.detail.length > 160 ? `${step.detail.slice(0, 160)}...` : step.detail),
      ]),
    ),
  );
  if (results.failures.length > 0) {
    parts.push("<h3>Failures</h3>");
    parts.push(`<pre>${escapeHtml(results.failures.join("\n"))}</pre>`);
  }
  if (results.personView !== undefined) {
    parts.push("<h3>The person's view</h3>");
    parts.push(
      `<p>Read through the functions behind the person's routes (GET /api/agents, GET /api/ideas, GET /api/ideas/:id/changes). Not-built ideas: ${results.personView.notBuilt}.</p>`,
    );
    parts.push(
      table(
        ["Agent", "Working keys by label", "MCP grants by label", "Cut off"],
        results.personView.agents.map((agent) => [
          agent.email,
          agent.keys.join(", ") || "-",
          agent.grants.join(", ") || "-",
          agent.cut_off ? "yes" : "no",
        ]),
      ),
    );
    parts.push(
      table(
        ["Idea", "Actor", "Client label", "Change"],
        results.personView.changes.map((change) => [
          change.idea,
          change.kind,
          change.client ?? "-",
          change.summary,
        ]),
      ),
    );
  }
  if (results.target === "production" && results.ideasLeft.length > 0) {
    parts.push("<h3>Ideas left on production</h3>");
    parts.push(
      `<p>Kept so the owner can sign in at ${escapeHtml(results.baseUrl)} and see the agents' ideas. Every key and MCP grant the run made was revoked at the end.</p>`,
    );
    parts.push(
      table(
        ["ID", "Title", "Added by"],
        results.ideasLeft.map((idea) => [idea.id, idea.title, idea.by]),
      ),
    );
  }
  return `<section>${parts.join("\n")}</section>`;
}

function extraSection(section: Section): string {
  return `<section><h2>${escapeHtml(section.heading)} ${badge(section.status)}</h2>${section.paragraphs
    .map((text) => `<p>${escapeHtml(text)}</p>`)
    .join(
      "",
    )}${section.table === undefined ? "" : table(section.table.head, section.table.rows)}${section.pre === undefined ? "" : `<pre>${escapeHtml(section.pre)}</pre>`}</section>`;
}

const suites = positionals.map((path) => JSON.parse(readFileSync(path, "utf8")) as SuiteResults);
const sections = (values.section ?? []).map(
  (path) => JSON.parse(readFileSync(path, "utf8")) as Section,
);
const title = values.title ?? "AIdeas agent end-to-end results";
const summary = table(
  ["Run", "Result", "Agents", "Started (US Central)"],
  [
    ...suites.map((suite) => [
      `${suite.target} ${suite.run}`,
      suite.passed ? "Passed" : "Failed",
      suite.agents.map((agent) => agent.label).join(", "),
      central(suite.startedAt),
    ]),
    ...sections.map((section) => [
      section.heading,
      { passed: "Passed", failed: "Failed", pending: "Pending" }[section.status],
      "-",
      "-",
    ]),
  ],
);

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: light dark; --fg: #1d1d1f; --bg: #fff; --muted: #5f6368; --line: #d9d9de; --ok: #136c2e; --bad: #b3261e; --wait: #8a5a00; }
@media (prefers-color-scheme: dark) { :root { --fg: #ececf0; --bg: #141416; --muted: #a2a2aa; --line: #34343a; --ok: #6fd08c; --bad: #ff8a80; --wait: #f0c060; } }
body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); margin: 0; }
main { max-width: 1100px; margin: 0 auto; padding: 24px 16px 64px; }
h1 { font-size: 28px; margin: 0 0 8px; }
h2 { font-size: 21px; margin: 40px 0 8px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
h3 { font-size: 16px; margin: 24px 0 8px; }
p { margin: 8px 0; max-width: 75ch; }
table { border-collapse: collapse; width: 100%; margin: 8px 0 16px; display: block; overflow-x: auto; }
th, td { text-align: left; vertical-align: top; padding: 6px 10px; border-bottom: 1px solid var(--line); font-size: 13px; }
th { color: var(--muted); font-weight: 600; }
td { overflow-wrap: anywhere; }
code, pre { font-family: ui-monospace, "Cascadia Code", Menlo, monospace; font-size: 13px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; border: 1px solid var(--line); border-radius: 8px; padding: 12px; }
.badge { font-size: 13px; font-weight: 600; border-radius: 999px; padding: 2px 10px; border: 1px solid currentColor; }
.passed { color: var(--ok); } .failed { color: var(--bad); } .pending { color: var(--wait); }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>Results of the AIdeas agent suite (ticket AID-008): real agent tools signing in to AIdeas through the shared AgentMail inbox with their own client labels, adding ideas, editing each other's ideas over MCP, and listing the ideas not built yet, followed by the person's view and the cut-off checks. Generated ${escapeHtml(central(new Date().toISOString()))} US Central. Transcripts and the full API state are kept with the evidence, outside the repository.</p>
${summary}
${(
  values["sections-first"]
    ? [...sections.map(extraSection), ...suites.map(suiteSection)]
    : [...suites.map(suiteSection), ...sections.map(extraSection)]
).join("\n")}
</main>
</body>
</html>
`;
writeFileSync(values.out ?? "docs/e2e-results.html", html);
console.info(`Wrote ${values.out}`);
