/**
 * The public copy of AIdeas (AID-009; RELEASING.md).
 *
 * The development repository stays private: it holds the planning documents and a history (and
 * pull requests) that include them. The public repository gets a fresh history made from this
 * export, so nothing private is ever reachable there. The export takes every file of a commit
 * except the private paths below, drops the npm scripts that run them, and fails when any file
 * it would publish contains something that must not go public: a secret, a home folder, a plan or
 * spending detail, or one of the owner's own terms (names, inboxes, machines, channels, private
 * repositories; kept in the private file PRIVATE_TERMS so this script doesn't publish them).
 *
 *   npm run export:public -- --out ../aideas-public                      # HEAD
 *   npm run export:public -- --out ../aideas-public --ref v1.0.0 --secrets-from <env file>
 *   npm run export:public -- --check                                     # check only, write nothing
 *
 * `--secrets-from` also fails when any value in that env file (12 characters or more) appears in
 * a published file; it prints the variable's name and the path, never the value. Exits 1 on any
 * finding.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

/** Paths that stay in the private repository, and why. A trailing slash means a folder. */
export const PRIVATE_PATHS: readonly { path: string; why: string }[] = [
  { path: "docs/PROJECT.md", why: "planning: the discovery notes" },
  { path: "docs/Ideas.md", why: "planning: ideas out of scope" },
  { path: "docs/LEFTOVERS.md", why: "planning: open items" },
  { path: "docs/PREREQUISITES.md", why: "planning: the scout and the owner's actions" },
  { path: "docs/OPERATIONS.md", why: "the owner's operating notes: accounts, inboxes, secrets" },
  { path: "docs/public-export-terms.json", why: "the owner's own terms this export looks for" },
  { path: "docs/LESSONS.md", why: "planning: source material for a course lesson" },
  { path: "docs/tickets/", why: "planning: the tickets" },
  { path: "docs/grill/", why: "planning: the discovery question page" },
  { path: "docs/kit-patches/", why: "a patch for another repository" },
  { path: "docs/e2e-results.html", why: "evidence from runs on the owner's accounts" },
  { path: "scripts/grok-leg.ts", why: "a handoff to the owner's own Grok agent" },
];

/** npm scripts that run a private path; the export removes them from package.json. */
export const PRIVATE_SCRIPTS: readonly string[] = ["e2e:grok"];

/** Environment values that are public identifiers, not secrets. */
export const PUBLIC_VALUES: readonly string[] = ["CLOUDFLARE_ACCOUNT_ID"];

/**
 * What must never be in a published file, in any repository: secrets in their known forms, a
 * home folder, and plan or spending details. The owner's own terms (names, inboxes, machines,
 * channels, private repositories) are in PRIVATE_TERMS, a private file, so this public script
 * doesn't publish them either.
 */
export const FORBIDDEN: readonly { name: string; pattern: RegExp }[] = [
  { name: "private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "GitHub token", pattern: /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/ },
  { name: "model provider key", pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/ },
  { name: "Slack token", pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { name: "AWS key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Neon API key", pattern: /\bnapi_[a-z0-9]{20,}/ },
  { name: "AgentID client secret", pattern: /\bacs_[A-Za-z0-9_-]{16,}/ },
  { name: "AgentMail key", pattern: /\bam_[A-Za-z0-9_]{20,}/ },
  { name: "AIdeas agent key", pattern: /\baid1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}\b/ },
  { name: "database URL with a password", pattern: /postgres(?:ql)?:\/\/[^:\s/]+:[^@\s]{6,}@/ },
  { name: "a home folder", pattern: /[A-Z]:[\\/]Users[\\/][A-Za-z]|\/Users\/[a-z]|\/home\/[a-z]/ },
  {
    name: "a plan or spending detail",
    // The brackets keep this line from matching itself.
    pattern:
      /free[- ]pla[n]|paid pla[n]|quota exceede[d]|credit balanc[e]|plan allow[s]|weekly limi[t]/i,
  },
];

/** The owner's own forbidden terms: a private file, `[{ "name", "pattern", "flags"? }]`. */
export const PRIVATE_TERMS = "docs/public-export-terms.json";

/** Reads PRIVATE_TERMS' patterns. */
export function privateTerms(json: string): { name: string; pattern: RegExp }[] {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed)) {
    throw new Error(`${PRIVATE_TERMS} must be a JSON array.`);
  }
  return parsed.map((entry: unknown) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("name" in entry) ||
      !("pattern" in entry) ||
      typeof entry.name !== "string" ||
      typeof entry.pattern !== "string"
    ) {
      throw new Error(`Each entry of ${PRIVATE_TERMS} needs a name and a pattern.`);
    }
    const flags = "flags" in entry && typeof entry.flags === "string" ? entry.flags : "";
    return { name: entry.name, pattern: new RegExp(entry.pattern, flags) };
  });
}

export interface Finding {
  path: string;
  line: number;
  what: string;
}

/** Whether a path of the repository goes public. */
export function isPublic(path: string): boolean {
  return !PRIVATE_PATHS.some((entry) =>
    entry.path.endsWith("/") ? path.startsWith(entry.path) : path === entry.path,
  );
}

/** Every forbidden thing in one file's text, with its line. */
export function findForbidden(
  path: string,
  text: string,
  terms: readonly { name: string; pattern: RegExp }[] = [],
): Finding[] {
  const findings: Finding[] = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    for (const { name, pattern } of [...FORBIDDEN, ...terms]) {
      if (pattern.test(line)) {
        findings.push({ path, line: index + 1, what: name });
      }
    }
  }
  return findings;
}

/** Every value from `values` (by name) that appears in the text; names only. */
export function findValues(path: string, text: string, values: Map<string, string>): Finding[] {
  const findings: Finding[] = [];
  for (const [name, value] of values) {
    const at = text.indexOf(value);
    if (at !== -1) {
      const line = text.slice(0, at).split("\n").length;
      findings.push({ path, line, what: `the value of ${name}` });
    }
  }
  return findings;
}

/** The secret values of an env file: 12 characters or more, except public identifiers. */
export function secretValues(envText: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const raw of envText.split(/\r?\n/)) {
    const line = raw.trim();
    const equals = line.indexOf("=");
    if (line === "" || line.startsWith("#") || equals < 1) {
      continue;
    }
    const name = line.slice(0, equals).replace(/^export\s+/, "");
    const value = line
      .slice(equals + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
    if (value.length >= 12 && !PUBLIC_VALUES.includes(name)) {
      values.set(name, value);
    }
  }
  return values;
}

/** package.json without the scripts that run private paths. */
export function publicManifest(text: string): string {
  const manifest: unknown = JSON.parse(text);
  if (typeof manifest !== "object" || manifest === null || !("scripts" in manifest)) {
    return text;
  }
  const scripts = manifest.scripts;
  if (typeof scripts === "object" && scripts !== null) {
    for (const name of PRIVATE_SCRIPTS) {
      Reflect.deleteProperty(scripts, name);
    }
  }
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function git(args: string[], cwd: string): Buffer {
  return execFileSync("git", args, { cwd, maxBuffer: 256 * 1024 * 1024 });
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      ref: { type: "string", default: "HEAD" },
      "secrets-from": { type: "string" },
      check: { type: "boolean", default: false },
    },
  });
  const root = resolve(import.meta.dirname, "..");
  const ref = values.ref ?? "HEAD";
  const out = values.out === undefined ? undefined : resolve(values.out);
  if (out === undefined && values.check !== true) {
    throw new Error("Pass --out <folder> (a new or empty folder), or --check.");
  }
  if (out !== undefined && existsSync(out) && readdirSync(out).length > 0) {
    throw new Error(`${out} is not empty.`);
  }
  const secrets =
    values["secrets-from"] === undefined
      ? new Map<string, string>()
      : secretValues(readFileSync(values["secrets-from"], "utf8"));

  // The owner's terms come from the commit being exported; without them nothing may go public.
  const terms = privateTerms(git(["cat-file", "blob", `${ref}:${PRIVATE_TERMS}`], root).toString());
  const paths = git(["ls-tree", "-r", "-z", "--name-only", ref], root)
    .toString("utf8")
    .split("\0")
    .filter((path) => path !== "");
  const published = paths.filter(isPublic);
  const findings: Finding[] = [];
  for (const path of published) {
    let content = git(["cat-file", "blob", `${ref}:${path}`], root);
    if (path === "package.json") {
      content = Buffer.from(publicManifest(content.toString("utf8")));
    }
    if (!content.includes(0)) {
      const text = content.toString("utf8");
      findings.push(...findForbidden(path, text, terms), ...findValues(path, text, secrets));
    }
    if (out !== undefined) {
      mkdirSync(dirname(join(out, path)), { recursive: true });
      writeFileSync(join(out, path), content);
    }
  }
  const commit = git(["rev-parse", ref], root).toString("utf8").trim();
  console.info(
    `${published.length} of ${paths.length} files from ${commit} are public; ${paths.length - published.length} stay private.`,
  );
  if (secrets.size > 0) {
    console.info(`Checked against ${secrets.size} values from the env file.`);
  }
  for (const finding of findings) {
    console.error(`${finding.path}:${finding.line}: ${finding.what}`);
  }
  if (findings.length > 0) {
    console.error(
      `\n${findings.length} findings: nothing here may go public until they are fixed.`,
    );
    process.exitCode = 1;
  } else if (out !== undefined) {
    console.info(`Exported to ${out}.`);
  } else {
    console.info("No findings.");
  }
}
