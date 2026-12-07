/**
 * A local AIdeas on http://localhost:8787 (the port AgentID's local callback is registered for)
 * against an empty database on a temporary Neon branch, for `npm run e2e:agents`: builds dist/,
 * makes the branch, applies every migration, and starts `wrangler pages dev` with the Worker's local
 * secrets in its environment (CLOUDFLARE_INCLUDE_PROCESS_ENV), never in a file or on its command
 * line. `pages dev` ignores `--env-file` for a Pages project's bindings (checked with wrangler
 * 4.171.0), and `.dev.vars` would collide with a developer's own.
 *
 * `stop()` stops wrangler by its exact PID (and its children), deletes the wrangler state, and
 * deletes the branch. It runs on every path: a thrown error, Ctrl+C and
 * SIGTERM (`onExit`), and it may be called more than once.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { stopTree } from "./agent-runners.ts";
import { applyMigrations } from "./apply-migrations.ts";
import {
  type Branch,
  connectionUri,
  createBranch,
  createDatabase,
  deleteBranch,
  NEON_PROJECT_ID,
  timestampedName,
} from "./neon.ts";

const root = join(import.meta.dirname, "..", "..");
export const LOCAL_BASE_URL = "http://localhost:8787";
const DATABASE = "aideas_e2e";

export interface LocalAideas {
  baseUrl: string;
  /** The pooled connection string of the temporary database, for the person's view. */
  databaseUrl: string;
  branchName: string;
  wranglerPid: number | undefined;
  stop: () => Promise<void>;
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set (environment or .env.local).`);
  }
  return value;
}

/** The Neon Auth base URL of a branch, or undefined when the branch has no Neon Auth. */
async function neonAuthBaseUrl(branchName: string): Promise<string | undefined> {
  const headers = {
    Authorization: `Bearer ${required("NEON_API_KEY")}`,
    Accept: "application/json",
  };
  const api = `https://console.neon.tech/api/v2/projects/${NEON_PROJECT_ID}`;
  const branches = (await (await fetch(`${api}/branches`, { headers })).json()) as {
    branches: Branch[];
  };
  const branch = branches.branches.find((each) => each.name === branchName);
  if (branch === undefined) {
    return undefined;
  }
  const response = await fetch(`${api}/branches/${branch.id}/auth`, { headers });
  if (!response.ok) {
    return undefined;
  }
  const body = (await response.json()) as { base_url?: string };
  return body.base_url;
}

async function portIsFree(): Promise<boolean> {
  try {
    await fetch(`${LOCAL_BASE_URL}/health`, { signal: AbortSignal.timeout(2000) });
    return false;
  } catch {
    // Nothing answered: the port is free.
    return true;
  }
}

/** Starts the local AIdeas; on failure everything it made is removed before the error is thrown. */
export async function startLocalAideas(scratch: string): Promise<LocalAideas> {
  if (!(await portIsFree())) {
    throw new Error(`Something already answers on ${LOCAL_BASE_URL}; stop it first.`);
  }
  const build = spawnSync(process.execPath, [join(root, "scripts", "build.ts")], {
    cwd: root,
    stdio: "inherit",
  });
  if (build.status !== 0) {
    throw new Error(`The build failed (exit ${build.status}).`);
  }
  mkdirSync(scratch, { recursive: true });
  const state = join(scratch, "wrangler-state");
  let branch: Branch | undefined;
  let wranglerPid: number | undefined;
  let stopped = false;
  const stop = async () => {
    if (stopped) {
      return;
    }
    stopped = true;
    stopTree(wranglerPid);
    rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    if (branch !== undefined) {
      await deleteBranch(branch);
      console.info(`     deleted the temporary Neon branch ${branch.name}`);
    }
  };
  try {
    branch = await createBranch(timestampedName("e2e-agents"));
    console.info(`     made the temporary Neon branch ${branch.name}`);
    await createDatabase(branch, DATABASE);
    await applyMigrations(await connectionUri(branch.name, { pooled: false, database: DATABASE }));
    const databaseUrl = await connectionUri(branch.name, { pooled: true, database: DATABASE });
    const neonAuth = await neonAuthBaseUrl("preview");
    // The Worker's secrets for this server only. Variables that hold this machine's own keys are
    // left out, because wrangler would bind everything in its environment.
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(process.env)) {
      if (value !== undefined && !/KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL/i.test(name)) {
        env[name] = value;
      }
    }
    Object.assign(env, {
      CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      DATABASE_URL: databaseUrl,
      AGENTID_CLIENT_ID: required("AGENTID_CLIENT_ID"),
      AGENTID_CLIENT_SECRET: required("AGENTID_CLIENT_SECRET"),
      SEALING_KEY: randomBytes(32).toString("base64url"),
      ...(neonAuth === undefined ? {} : { NEON_AUTH_BASE_URL: neonAuth }),
    });
    const wrangler = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
    const child = spawn(
      process.execPath,
      [wrangler, "pages", "dev", "--port", "8787", "--persist-to", state],
      {
        cwd: root,
        env: env as NodeJS.ProcessEnv,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    wranglerPid = child.pid;
    let log = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      log += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      log += chunk;
    });
    console.info(`     wrangler pages dev started (pid ${wranglerPid})`);
    for (let attempt = 0; ; attempt++) {
      if (child.exitCode !== null) {
        throw new Error(`wrangler pages dev exited (${child.exitCode}):\n${log.slice(-2000)}`);
      }
      try {
        const health = await fetch(`${LOCAL_BASE_URL}/health`, {
          signal: AbortSignal.timeout(2000),
        });
        if (health.ok) {
          break;
        }
      } catch {
        // Not listening yet; try again below.
      }
      if (attempt > 90) {
        throw new Error(`The local AIdeas did not answer /health in 90 s:\n${log.slice(-2000)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    // A request that writes to the database proves the secrets reached the Worker.
    const login = await fetch(`${LOCAL_BASE_URL}/api/agent-login`, { method: "POST" });
    if (login.status !== 200) {
      throw new Error(
        `POST /api/agent-login on the local AIdeas answered ${login.status}: ${(await login.text()).slice(0, 300)}`,
      );
    }
    return {
      baseUrl: LOCAL_BASE_URL,
      databaseUrl,
      branchName: branch.name,
      wranglerPid,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/**
 * Runs `cleanup` once when the process is interrupted (Ctrl+C, SIGTERM, a terminal closing), then
 * exits with the conventional code. Thrown errors are the caller's `finally`'s job.
 */
export function onExit(cleanup: () => Promise<void>): void {
  let running = false;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      if (running) {
        return;
      }
      running = true;
      console.error(`\n${signal}: cleaning up before exit...`);
      void cleanup()
        .catch((error: unknown) => console.error(`Cleanup failed: ${String(error)}`))
        .finally(() => process.exit(130));
    });
  }
}
