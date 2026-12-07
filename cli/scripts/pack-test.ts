/**
 * Tests the `aideas` command the way people get it (AID-007 acceptance: "from a packed
 * tarball"): `npm pack` in cli/, install the tarball into an empty folder, and run the installed
 * `aideas` against a local fake AIdeas (cli/test/fake-aideas.ts):
 *
 *   --version, login (prints the link; this script opens it), add, list --not-built --json,
 *   set --status, skill, logout
 *
 * The sign-in uses this system's real key store (Windows Credential Manager or the macOS
 * keychain, falling back to the file store) and logout removes it again. Every output is checked
 * for the agent key, which must never appear. Run with `npm run test:cli-pack`; `npm run check`
 * runs it too.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFake } from "../test/fake-aideas.ts";
import { check, cliDir, packAndInstall, type Result, runAideas } from "./packed.ts";

const work = await mkdtemp(join(tmpdir(), "aideas-pack-test-"));
const fake = await startFake({ agentId: false });
const outputs: string[] = [];
let bin = "";
const env: Record<string, string | undefined> = {
  ...process.env,
  AIDEAS_BASE_URL: fake.origin,
  AIDEAS_CONFIG_DIR: join(work, "config"),
  AIDEAS_KEY_STORE: undefined,
  AIDEAS_AGENT_KEY: undefined,
  AGENTMAIL_API_KEY: undefined,
  AGENTMAIL_INBOX_ID: undefined,
};

async function aideas(args: string[], onStdout?: (text: string) => void): Promise<Result> {
  const result = await runAideas(bin, args, env, onStdout);
  outputs.push(result.stdout, result.stderr);
  return result;
}

try {
  const installed = await packAndInstall(work);
  check(
    JSON.stringify(installed.files) ===
      JSON.stringify(["LICENSE", "README.md", "dist/aideas.js", "package.json"]),
    `the tarball holds only package.json, README.md, LICENSE and dist/aideas.js (${installed.files.join(", ")})`,
  );
  bin = installed.bin;
  const manifest = JSON.parse(await readFile(join(cliDir, "package.json"), "utf8")) as {
    version: string;
  };

  const version = await aideas(["--version"]);
  check(version.stdout.trim() === manifest.version, `aideas --version prints ${manifest.version}`);

  const login = await aideas(["login", "--json"], (text) => {
    // Stands in for the person who opens the printed link.
    const link = /^(http\S+)$/m.exec(text)?.[1];
    if (link !== undefined) {
      void fetch(link).then((response) => response.body?.cancel());
    }
  });
  check(login.code === 0, `aideas login completes${login.code === 0 ? "" : `: ${login.stderr}`}`);
  const signedIn = JSON.parse(login.stdout.slice(login.stdout.indexOf("{"))) as { store: string };
  console.info(`     the key went to: ${signedIn.store}`);

  const added = await aideas(["add", "Pack test idea", "--status", "planned", "--json"]);
  const idea = JSON.parse(added.stdout) as { id: string; status: string };
  check(added.code === 0 && idea.status === "planned", "aideas add creates a planned idea");

  const listed = await aideas(["list", "--not-built", "--json"]);
  const ideas = (JSON.parse(listed.stdout) as { ideas: { id: string }[] }).ideas;
  check(
    listed.code === 0 && ideas.length === 1 && ideas[0]?.id === idea.id,
    "aideas list --not-built --json lists it",
  );

  const set = await aideas(["set", idea.id, "--status", "done"]);
  check(
    set.code === 0 && set.stdout.includes("is now done"),
    "aideas set --status done changes it",
  );
  const after = await aideas(["list", "--not-built", "--json"]);
  check(
    (JSON.parse(after.stdout) as { ideas: unknown[] }).ideas.length === 0,
    "a done idea is no longer listed as not built",
  );

  const guide = await aideas(["skill"]);
  check(
    guide.code === 0 && guide.stdout.startsWith("# AIdeas agent guide"),
    "aideas skill prints /agent.md",
  );

  const usage = await aideas(["set", idea.id]);
  check(usage.code === 2, "a set with nothing to change exits 2");

  const key = fake.keys.at(-1) ?? "";
  check(key.startsWith("aid1."), "the fake handed out an agent key");
  check(!outputs.some((output) => output.includes(key)), "no output contains the agent key");
} finally {
  if (bin !== "") {
    const out = await aideas(["logout"]);
    console.info(`     logout: ${out.stdout.trim()}`);
  }
  await fake.close();
  await rm(work, { recursive: true, force: true });
}
console.info("\nPacked CLI checks passed.");
