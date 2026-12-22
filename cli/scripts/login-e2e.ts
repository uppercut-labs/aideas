/**
 * The AID-007 acceptance run against a real AIdeas and real AgentID: from a packed tarball,
 *
 *   aideas login --inbox <inbox> [--client <label>]   headless, approved with
 *                                                     `agentmail inboxes authorize`
 *   aideas list --not-built --json
 *
 * then `aideas logout`. With --write it also adds an idea and sets it to dropped, and prints
 * that idea's ID: agents can't delete ideas, so remove it afterwards (on the web, or in the
 * database for a check against production).
 *
 *   npm run e2e:cli-login -- --inbox my-agents@agentmail.to --client claude-code
 *   npm run e2e:cli-login -- --inbox my-agents@agentmail.to --client codex  *     --base-url http://localhost:8787
 *
 * Every agent signs in through the one shared inbox, each tool with its own client label
 * (ADR-015); the label is passed to every command as AIDEAS_CLIENT.
 *
 * With --expect-store (macos-keychain, windows-credential-manager or file) it fails unless the key
 * went to that store: on Apple silicon macOS, run it inside the logged-in GUI session
 * (cli/scripts/gui-session.sh), where the login keychain is unlocked, to prove the keychain path.
 *
 * Needs AGENTMAIL_API_KEY (App: Connect and App: Share Owner; from the environment or
 * .env.local) and the `agentmail` CLI on PATH. The key goes to this system's store (the file
 * store when the system store is unavailable, as on a locked keychain over SSH), under a
 * temporary config directory, and logout removes it. Prints no key or token.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { browserProfileRoot, type StoreName } from "../src/config.ts";
import { storeNamed } from "../src/store.ts";
import { check, packAndInstall, type Result, runAideas } from "./packed.ts";

const { values } = parseArgs({
  options: {
    "base-url": { type: "string", default: "https://aideas-app.pages.dev" },
    inbox: { type: "string" },
    client: { type: "string" },
    write: { type: "boolean", default: false },
    "expect-store": { type: "string" },
  },
});
const baseUrl = new URL(values["base-url"] ?? "https://aideas-app.pages.dev").origin;
const inbox = values.inbox;
if (inbox === undefined || inbox === "") {
  throw new Error("Pass --inbox <address>.");
}
if ((process.env["AGENTMAIL_API_KEY"] ?? "") === "") {
  throw new Error("AGENTMAIL_API_KEY is not set (environment or .env.local).");
}

const work = await mkdtemp(join(tmpdir(), "aideas-login-e2e-"));
const configDir = join(work, "config");
const env: Record<string, string | undefined> = {
  ...process.env,
  AIDEAS_BASE_URL: baseUrl,
  AIDEAS_CONFIG_DIR: configDir,
  AIDEAS_KEY_STORE: undefined,
  AIDEAS_AGENT_KEY: undefined,
  AIDEAS_CLIENT: values.client,
  // The computer's kept browser profile for the inbox, not one in this run's config directory,
  // so repeated runs reuse AgentID's enrollment (ADR-018).
  AIDEAS_BROWSER_PROFILE: browserProfileRoot(process.env, process.platform) ?? "off",
};
const slot = values.client === undefined ? baseUrl : `${baseUrl}/${values.client}`;
const outputs: string[] = [];
let bin = "";

async function aideas(args: string[]): Promise<Result> {
  const started = Date.now();
  const result = await runAideas(bin, args, env);
  outputs.push(result.stdout, result.stderr);
  console.info(`     aideas ${args.join(" ")}: exit ${result.code} in ${Date.now() - started} ms`);
  return result;
}

try {
  bin = (await packAndInstall(work)).bin;

  const login = await aideas(["login", "--inbox", inbox, "--json"]);
  check(
    login.code === 0,
    `aideas login --inbox ${inbox} completes headlessly${login.code === 0 ? "" : `: ${login.stderr.trim()}`}`,
  );
  for (const line of login.stderr.trim().split(/\r?\n/)) {
    console.info(`     aideas login: ${line}`);
  }
  // A remembered approval or AgentID's sign-in review must finish headlessly, never by falling
  // back to the one-time link (AID-008).
  check(
    !login.stderr.includes("Headless approval did not finish"),
    "the headless approval finished without falling back to the sign-in link",
  );
  const signedIn = JSON.parse(login.stdout) as {
    agent: { email: string };
    owner_email: string;
    client: string | null;
    key_id: string;
    key_expires_at: string | null;
    store: StoreName;
  };
  check(signedIn.agent.email === inbox, `it signed in as ${inbox}`);
  check(
    signedIn.client === (values.client ?? "unlabeled"),
    `its key is labelled ${signedIn.client}`,
  );
  console.info(
    `     key ${signedIn.key_id} saved in ${signedIn.store}, expires ${signedIn.key_expires_at}`,
  );
  if (values["expect-store"] !== undefined) {
    check(
      signedIn.store === values["expect-store"],
      `the key went to ${signedIn.store} (expected ${values["expect-store"]})`,
    );
  }

  const listed = await aideas(["list", "--not-built", "--json"]);
  check(
    listed.code === 0,
    `aideas list --not-built --json succeeds${listed.code === 0 ? "" : `: ${listed.stderr.trim()}`}`,
  );
  const ideas = (JSON.parse(listed.stdout) as { ideas: { status: string; not_built: boolean }[] })
    .ideas;
  check(
    ideas.every(
      (idea) => idea.not_built && ["idea", "planned", "in_progress"].includes(idea.status),
    ),
    `it lists ${ideas.length} ideas, all not built`,
  );

  if (values.write) {
    const title = `AID-007 CLI check ${new Date().toISOString()}`;
    const added = await aideas(["add", title, "--status", "planned", "--json"]);
    const idea = JSON.parse(added.stdout) as { id: string };
    check(added.code === 0, `aideas add created ${idea.id}`);
    const again = await aideas(["list", "--not-built", "--json"]);
    check(
      (JSON.parse(again.stdout) as { ideas: { id: string }[] }).ideas.some((i) => i.id === idea.id),
      "the new idea is listed as not built",
    );
    const set = await aideas(["set", idea.id, "--status", "dropped"]);
    check(set.code === 0, "aideas set --status dropped succeeds");
    console.info(`     created idea ${idea.id}; delete it when the check is done`);
  }

  const store = storeNamed(signedIn.store, env, configDir);
  const key = (await store.get(slot)) ?? "";
  check(key.startsWith("aid1."), `the key is in ${store.label}`);
  check(!outputs.some((output) => output.includes(key)), "no output contains the agent key");
} finally {
  if (bin !== "") {
    const out = await aideas(["logout"]);
    console.info(`     logout: ${out.stdout.trim()}`);
  }
  await rm(work, { recursive: true, force: true });
}
console.info("\nCLI login checks passed.");
