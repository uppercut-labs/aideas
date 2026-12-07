/**
 * Fails when the agent guide and the live endpoints drift (AID-006): every route /agent.md
 * documents must answer on the deployment, /agent.md must be Markdown and /llms.txt must link it.
 * Sends no credentials and changes nothing (scripts/lib/agent-guide-check.ts).
 *
 *   npm run check:agent-guide                                  # production
 *   npm run check:agent-guide -- --base-url https://<branch>.aideas-app.pages.dev
 *   npm run check:agent-guide -- --base-url http://localhost:8787
 */
import { parseArgs } from "node:util";
import { checkAgentGuide } from "./lib/agent-guide-check.ts";

const { values } = parseArgs({
  options: { "base-url": { type: "string", default: "https://aideas-app.pages.dev" } },
});
const baseUrl = (values["base-url"] ?? "https://aideas-app.pages.dev").replace(/\/+$/, "");

const check = await checkAgentGuide((url, init) => fetch(url, init), baseUrl);
for (const result of check.results) {
  const mark = result.problem === undefined ? "ok  " : "FAIL";
  console.info(`${mark} ${result.status} ${result.route.method} ${result.route.path}`);
}
if (check.problems.length > 0) {
  console.error(`\nThe agent guide at ${baseUrl}/agent.md and the site disagree:`);
  for (const problem of check.problems) {
    console.error(`- ${problem}`);
  }
  process.exit(1);
}
console.info(
  `\nAll ${check.routes.length} routes in ${baseUrl}/agent.md answer, and /llms.txt links the guide.`,
);
