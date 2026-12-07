/** Runs the CLI in-process against the fakes, capturing its output. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenBrowser } from "../src/browser.ts";
import { type Io, main } from "../src/main.ts";
import type { RunProgram, RunResult } from "../src/process.ts";
import type { Fake } from "./fake-aideas.ts";

export interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunCall {
  file: string;
  args: readonly string[];
  input: string | undefined;
  env: Record<string, string | undefined> | undefined;
}

/**
 * A stand-in for child processes: `agentmail --version` works, and `agentmail inboxes authorize`
 * approves the fake AgentID transaction named by the auth token it reads from stdin.
 */
export function fakeAgentMail(
  fake: Fake,
  calls: RunCall[] = [],
  overrides: Partial<Record<string, (call: RunCall) => RunResult>> = {},
): RunProgram {
  return async (file, args, options) => {
    const call: RunCall = { file, args, input: options.input, env: options.env };
    calls.push(call);
    const override = overrides[file];
    if (override !== undefined) {
      return override(call);
    }
    if (file === "agentmail" && args[0] === "--version") {
      return { code: 0, stdout: "agentmail 1.10.2\n", stderr: "" };
    }
    if (file === "agentmail" && args[0] === "inboxes" && args[1] === "authorize") {
      const body = JSON.parse(options.input ?? "{}") as { auth_token?: string };
      const approved = fake.approve(body.auth_token ?? "");
      return approved
        ? { code: 0, stdout: "", stderr: "" }
        : { code: 1, stderr: "AuthTokenNotFound", stdout: "" };
    }
    throw new Error(`Unexpected program in a test: ${file} ${args.join(" ")}`);
  };
}

/**
 * A stand-in for the headless browser, driven by fetch: it follows redirects with a cookie jar,
 * exposes the waiting page's meta tag, and, like AgentID's page script, continues the sign-in
 * once it is approved.
 */
export function fakeBrowser(): OpenBrowser {
  return async () => {
    let current = "about:blank";
    let html = "";
    const cookies = new Map<string, string>();
    const navigate = async (target: string) => {
      let url = new URL(target);
      for (let hop = 0; hop < 10; hop++) {
        const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
        const response = await fetch(url, {
          redirect: "manual",
          headers: cookie === "" ? {} : { Cookie: cookie },
        });
        for (const line of response.headers.getSetCookie()) {
          const [pair = ""] = line.split(";");
          const equals = pair.indexOf("=");
          cookies.set(pair.slice(0, equals), pair.slice(equals + 1));
        }
        const location = response.headers.get("Location");
        if (response.status >= 300 && response.status < 400 && location !== null) {
          await response.body?.cancel();
          url = new URL(location, url);
          continue;
        }
        current = url.href;
        html = await response.text();
        return;
      }
      throw new Error("Too many redirects.");
    };
    return {
      goto: navigate,
      url: () => current,
      sessionAction: async () =>
        /<meta name="agentid-session-action" content='([^']*)'>/.exec(html)?.[1] ?? null,
      waitForUrl: async (test, timeoutMs) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (test(new URL(current))) {
            return;
          }
          const waiting = new URL(current);
          if (waiting.pathname === "/v0/authorize/wait") {
            await navigate(new URL(`/v0/authorize/continue${waiting.search}`, waiting).href);
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error(`Timed out waiting at ${current}`);
      },
      close: async () => {},
    };
  };
}

export interface Harness {
  configDir: string;
  env: Record<string, string | undefined>;
  run: (args: string[], extra?: Partial<Io>) => Promise<CliRun>;
  cleanup: () => Promise<void>;
}

export async function harness(fake: Fake, env: Record<string, string | undefined> = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "aideas-cli-test-"));
  const baseEnv = {
    AIDEAS_BASE_URL: fake.origin,
    AIDEAS_CONFIG_DIR: configDir,
    AIDEAS_KEY_STORE: "file",
    ...env,
  };
  const h: Harness = {
    configDir,
    env: baseEnv,
    run: async (args, extra = {}) => {
      let stdout = "";
      let stderr = "";
      const io: Io = {
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
        env: baseEnv,
        platform: process.platform,
        fetch,
        run: fakeAgentMail(fake),
        openBrowser: fakeBrowser(),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 10))),
        ...(fake.agentIdOrigin === undefined ? {} : { agentIdOrigin: fake.agentIdOrigin }),
        ...extra,
      };
      const code = await main(args, io);
      return { code, stdout, stderr };
    },
    cleanup: () => rm(configDir, { recursive: true, force: true }),
  };
  return h;
}
