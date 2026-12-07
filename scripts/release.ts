/**
 * Release checks for AIdeas and the `aideas` command (RELEASING.md).
 *
 *   npm run release -- preflight   # before going public: versions, license, package, export, name
 *   npm run release -- verify      # after: npm, npx, the public repository and production
 *
 * Neither step publishes, pushes or changes anything; RELEASING.md has the commands that do,
 * run only with the owner's approval. `preflight` exits 1 on a failed check; a warning (such
 * as production still serving the previous version before the merge) doesn't fail it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isPublic } from "./public-export.ts";

export const PACKAGE = "@uppercut-labs/aideas";
export const PUBLIC_REPOSITORY = "uppercut-labs/aideas";
export const PRODUCTION = "https://aideas-app.pages.dev";

const root = join(import.meta.dirname, "..");

type Status = "pass" | "warn" | "fail";
const results: { status: Status; message: string }[] = [];

function report(status: Status, message: string): void {
  results.push({ status, message });
  console.info(`${status.padEnd(4)}  ${message}`);
}

function expectThat(condition: boolean, message: string, otherwise: Status = "fail"): void {
  report(condition ? "pass" : otherwise, message);
}

function manifest(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(join(root, path), "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} is not a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

/** Runs npm (the one running this script, so it works the same on every system). */
function npm(args: string[], cwd = root): { code: number; stdout: string; stderr: string } {
  const cli = process.env["npm_execpath"];
  if (cli === undefined || cli === "") {
    throw new Error("Run this with npm run release -- <step>.");
  }
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

async function productionVersion(): Promise<string | undefined> {
  const response = await fetch(`${PRODUCTION}/health`, { cache: "no-store" });
  const body: unknown = await response.json();
  return typeof body === "object" && body !== null && "version" in body
    ? String(body.version)
    : undefined;
}

async function preflight(): Promise<void> {
  const app = manifest("package.json");
  const web = manifest("web/package.json");
  const cli = manifest("cli/package.json");
  const version = String(app["version"]);
  expectThat(/^[1-9]\d*\.\d+\.\d+$/.test(version), `the release version is ${version}`);
  expectThat(
    web["version"] === version && cli["version"] === version,
    `the web app and the CLI are ${version} too`,
  );
  const source = readFileSync(join(root, "src", "version.ts"), "utf8");
  expectThat(source.includes(`"${version}"`), `src/version.ts reports ${version} on /health`);
  expectThat(
    readFileSync(join(root, "CHANGELOG.md"), "utf8").includes(`\n## ${version}\n`),
    `CHANGELOG.md has a ${version} entry`,
  );
  const license = readFileSync(join(root, "LICENSE"), "utf8");
  expectThat(
    license.startsWith("MIT License") &&
      readFileSync(join(root, "cli", "LICENSE"), "utf8") === license,
    "LICENSE (MIT) is at the root and in cli/",
  );
  expectThat(
    app["license"] === "MIT" && cli["license"] === "MIT",
    "package.json and cli/package.json say MIT",
  );
  expectThat(cli["name"] === PACKAGE, `the CLI package is ${PACKAGE}`);
  const bin = cli["bin"];
  expectThat(
    typeof bin === "object" && bin !== null && "aideas" in bin,
    "the CLI installs the aideas command",
  );
  const publishConfig = cli["publishConfig"];
  expectThat(
    typeof publishConfig === "object" &&
      publishConfig !== null &&
      "access" in publishConfig &&
      publishConfig.access === "public",
    "the scoped package publishes as public",
  );
  const repository = cli["repository"];
  expectThat(
    typeof repository === "object" &&
      repository !== null &&
      "url" in repository &&
      repository.url === `git+https://github.com/${PUBLIC_REPOSITORY}.git`,
    `the CLI's repository is the public copy, ${PUBLIC_REPOSITORY}`,
  );
  report(
    cli["private"] === true ? "warn" : "pass",
    cli["private"] === true
      ? 'cli/package.json is still "private": true; RELEASING.md "Going public" step 1 removes it once publishing is approved'
      : "cli/package.json is publishable",
  );

  const view = npm(["view", PACKAGE, "versions", "--json"]);
  if (view.code !== 0 && /E404|404/.test(view.stderr + view.stdout)) {
    report("pass", `${PACKAGE} is not on npm yet, so the name is free`);
  } else if (view.code === 0) {
    const versions: unknown = JSON.parse(view.stdout);
    const list = Array.isArray(versions) ? versions.map(String) : [String(versions)];
    expectThat(!list.includes(version), `${PACKAGE} has ${list.join(", ")}; ${version} is new`);
  } else {
    report("fail", `npm view ${PACKAGE} failed: ${view.stderr.trim().split("\n")[0]}`);
  }

  const pack = npm(["pack", "--dry-run", "--json"], join(root, "cli"));
  if (pack.code === 0) {
    // prepack builds first and prints a line before the JSON: an array of packages, or (npm 12)
    // an object keyed by package name.
    const json = pack.stdout.slice(pack.stdout.search(/^[[{]/m));
    const parsed: unknown = JSON.parse(json);
    const first: unknown =
      Array.isArray(parsed) || typeof parsed !== "object" || parsed === null
        ? (parsed as unknown[] | undefined)?.[0]
        : Object.values(parsed)[0];
    const files =
      typeof first === "object" && first !== null && "files" in first && Array.isArray(first.files)
        ? (first.files as { path: string }[]).map((file) => file.path).sort()
        : [];
    expectThat(
      JSON.stringify(files) ===
        JSON.stringify(["LICENSE", "README.md", "dist/aideas.js", "package.json"]),
      `the tarball holds ${files.join(", ")}`,
    );
  } else {
    report("fail", `npm pack --dry-run failed: ${pack.stderr.trim().split("\n")[0]}`);
  }

  const exported = spawnSync(
    process.execPath,
    [join(root, "scripts", "public-export.ts"), "--check"],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  expectThat(
    exported.status === 0,
    `the public copy of HEAD has no findings${exported.status === 0 ? "" : `:\n${exported.stderr}`}`,
  );

  const live = await productionVersion();
  expectThat(
    live === version,
    `production /health reports ${live} (${version} once this is merged)`,
    "warn",
  );
}

async function verify(): Promise<void> {
  const version = String(manifest("package.json")["version"]);
  const view = npm(["view", `${PACKAGE}@${version}`, "version"]);
  expectThat(view.code === 0 && view.stdout.trim() === version, `npm has ${PACKAGE}@${version}`);

  const folder = mkdtempSync(join(tmpdir(), "aideas-release-verify-"));
  try {
    const npx = join(dirname(process.env["npm_execpath"] ?? ""), "npx-cli.js");
    const run = spawnSync(process.execPath, [npx, "-y", `${PACKAGE}@${version}`, "--version"], {
      cwd: folder,
      encoding: "utf8",
      env: { ...process.env, AIDEAS_CONFIG_DIR: join(folder, "config") },
      timeout: 300_000,
    });
    expectThat(
      run.status === 0 && run.stdout.trim() === version,
      `npx ${PACKAGE} --version prints ${run.stdout.trim() || run.stderr.trim().split("\n")[0]}`,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }

  const repo = await fetch(`https://api.github.com/repos/${PUBLIC_REPOSITORY}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "aideas-release-check" },
  });
  const repoBody = (await repo.json()) as { private?: boolean; default_branch?: string };
  expectThat(
    repo.status === 200 && repoBody.private === false,
    `https://github.com/${PUBLIC_REPOSITORY} is public (anonymous request: ${repo.status})`,
  );
  if (repo.status === 200) {
    const tree = await fetch(
      `https://api.github.com/repos/${PUBLIC_REPOSITORY}/git/trees/${repoBody.default_branch ?? "main"}?recursive=1`,
      { headers: { Accept: "application/vnd.github+json", "User-Agent": "aideas-release-check" } },
    );
    const treeBody = (await tree.json()) as { tree?: { path: string; type: string }[] };
    const leaked = (treeBody.tree ?? [])
      .filter((entry) => entry.type === "blob" && !isPublic(entry.path))
      .map((entry) => entry.path);
    expectThat(
      tree.status === 200 && leaked.length === 0,
      `the public repository holds no private file${leaked.length === 0 ? "" : `: ${leaked.join(", ")}`}`,
    );
    const commits = await fetch(
      `https://api.github.com/repos/${PUBLIC_REPOSITORY}/commits?per_page=100`,
      { headers: { Accept: "application/vnd.github+json", "User-Agent": "aideas-release-check" } },
    );
    const commitList = (await commits.json()) as unknown[];
    report(
      "pass",
      `the public repository has ${Array.isArray(commitList) ? commitList.length : "?"} commits (a fresh history)`,
    );
  }

  const live = await productionVersion();
  expectThat(live === version, `production /health reports ${live}`);
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  console.info(`\nChecked from ${head}.`);
}

if (import.meta.main) {
  const step = process.argv[2];
  if (step === "preflight") {
    await preflight();
  } else if (step === "verify") {
    await verify();
  } else {
    throw new Error("Usage: npm run release -- preflight | verify");
  }
  const failed = results.filter((result) => result.status === "fail").length;
  const warned = results.filter((result) => result.status === "warn").length;
  console.info(`\n${results.length} checks: ${failed} failed, ${warned} warnings.`);
  process.exitCode = failed > 0 ? 1 : 0;
}
