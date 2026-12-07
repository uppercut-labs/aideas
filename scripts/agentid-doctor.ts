/**
 * `agentid doctor` on AIdeas (AID-009 release check).
 *
 * AgentID's CLI checks a project's AgentID setup read-only: the callbacks, the client
 * credentials, the binding between them and the relying party, and AgentID's own discovery,
 * PKCE S256, ES256 signing and JWKS. AIdeas is a generic OIDC relying party (src/oidc.ts), so the
 * doctor runs in its manual mode (`--name` and every registered `--redirect-uri`), and it reads
 * credentials only from a `.env.local` that `agentid init` wrote. AIdeas keeps them elsewhere
 * (Pages secrets and `.dev.vars`), so this script writes that file into a temporary folder,
 * readable by its owner only, runs the doctor there, prints its checks and deletes the folder.
 * The project binding is the value `agentid init` writes for a manual OIDC project: a SHA-256 of
 * the console origin, the sorted callbacks and the token endpoint auth method.
 *
 *   npm run agentid:doctor
 *
 * Needs AGENTID_CLIENT_ID and AGENTID_CLIENT_SECRET in the environment or .env.local. Prints no
 * secret. Exits 1 when a check fails.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The AgentID CLI version this check was written against. */
export const AGENTID_CLI = "@agentmail/agentid-cli@0.9.0";
export const CONSOLE_ORIGIN = "https://console.agentid.com";
/** Every callback registered for AIdeas at AgentID (AGENTS.md, ADR-016). */
export const REDIRECT_URIS = [
  "https://aideas-app.pages.dev/auth/agentid/callback",
  "http://localhost:8787/auth/agentid/callback",
];

/** The project binding `agentid init` writes for a manual OIDC relying party. */
export function projectBinding(redirectUris: readonly string[]): string {
  const identity = {
    type: "oidc",
    consoleOrigin: CONSOLE_ORIGIN,
    redirectUris: [...redirectUris].sort(),
    tokenEndpointAuthMethod: "client_secret_basic",
  };
  return `v1:${createHash("sha256").update(JSON.stringify(identity)).digest("base64url")}`;
}

interface Check {
  id: string;
  name: string;
  status: "pass" | "warning" | "fail";
  message: string;
}

if (import.meta.main) {
  const clientId = process.env["AGENTID_CLIENT_ID"] ?? "";
  const clientSecret = process.env["AGENTID_CLIENT_SECRET"] ?? "";
  if (clientId === "" || clientSecret === "") {
    throw new Error("Set AGENTID_CLIENT_ID and AGENTID_CLIENT_SECRET (environment or .env.local).");
  }
  const folder = mkdtempSync(join(tmpdir(), "aideas-agentid-doctor-"));
  try {
    writeFileSync(
      join(folder, ".env.local"),
      `AGENTID_CLIENT_ID=${clientId}\nAGENTID_CLIENT_SECRET=${clientSecret}\nAGENTID_PROJECT_BINDING=${projectBinding(REDIRECT_URIS)}\n`,
      { mode: 0o600 },
    );
    const args = [
      "-y",
      AGENTID_CLI,
      "doctor",
      "--name",
      "AIdeas",
      ...REDIRECT_URIS.flatMap((uri) => ["--redirect-uri", uri]),
      "--json",
    ];
    // The doctor reads the credentials from the file, not from this process's environment.
    const env = { ...process.env, AGENTID_CLIENT_ID: undefined, AGENTID_CLIENT_SECRET: undefined };
    // npx through the npm running this script (npm run sets npm_execpath), with no shell.
    const npm = process.env["npm_execpath"];
    if (npm === undefined || npm === "") {
      throw new Error("Run this with npm run agentid:doctor.");
    }
    const result = spawnSync(process.execPath, [join(dirname(npm), "npx-cli.js"), ...args], {
      cwd: folder,
      encoding: "utf8",
      env,
      timeout: 180_000,
    });
    const report = JSON.parse(result.stdout) as {
      healthy: boolean;
      checks: Check[];
      error?: { message: string };
    };
    if (report.error !== undefined) {
      throw new Error(`agentid doctor failed: ${report.error.message}`);
    }
    for (const check of report.checks) {
      console.info(`${check.status.padEnd(7)}  ${check.name}: ${check.message}`);
    }
    console.info(report.healthy ? "\nagentid doctor: healthy" : "\nagentid doctor: a check failed");
    process.exitCode = report.healthy ? 0 : 1;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
