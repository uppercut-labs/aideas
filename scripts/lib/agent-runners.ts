/**
 * The agent tools the end-to-end suite drives (ADR-006, SPEC section 9), each headless, with an
 * explicit model and effort, in a clean environment of its own (no inherited variables, a home
 * folder of its own so none of the computer's own settings, hooks, plugins or MCP servers load),
 * and with the AIdeas MCP connector configured as a Bearer-token server.
 *
 *   claude-code  Claude Code print mode, `claude-haiku-5-5`, effort medium, `--bare`, API key
 *   codex        `codex exec`, model and reasoning effort set, signed in with this computer's
 *                Codex login (copied into the run's own CODEX_HOME and written back if Codex
 *                refreshed it), or the API key with AIDEAS_E2E_CODEX_AUTH=api-key
 *   cursor       Cursor Agent CLI print mode, a model whose name carries its effort, API key
 *
 * Each run reads its task from TASK.md in its working folder, so the prompt on the command line is
 * one plain sentence on every platform. The full event stream is kept as the run's transcript.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type AgentLabel = "claude-code" | "codex" | "cursor";

export const AGENT_LABELS: readonly AgentLabel[] = ["claude-code", "codex", "cursor"];

export interface AgentTool {
  label: AgentLabel;
  /** How the tool is named on the results page. */
  displayName: string;
  /** The name its MCP client registers with AIdeas; AIdeas makes the client label from it. */
  mcpClientName: string;
  model: string;
  effort: string;
}

/** Models and efforts are explicit (every AI call names both). */
export const AGENT_TOOLS: Record<AgentLabel, AgentTool> = {
  "claude-code": {
    label: "claude-code",
    displayName: "Claude Code",
    mcpClientName: "Claude Code",
    model: "claude-haiku-5-5",
    effort: "medium",
  },
  codex: {
    label: "codex",
    displayName: "Codex",
    mcpClientName: "Codex",
    model: process.env["AIDEAS_E2E_CODEX_MODEL"] ?? "gpt-5.6-luna",
    effort: "low",
  },
  cursor: {
    label: "cursor",
    displayName: "Cursor Agent",
    mcpClientName: "Cursor",
    model: process.env["AIDEAS_E2E_CURSOR_MODEL"] ?? "grok-4.7-low",
    effort: "low (in the model name)",
  },
};

const windows = process.platform === "win32";

export interface AgentRunContext {
  /** The run's own folder: work/ (its working folder), home/ and tmp/ are made inside it. */
  folder: string;
  /** Folders put first on PATH: Node, the `aideas` shims, the `agentmail` CLI. */
  path: string[];
  /** Variables the task needs (AIDEAS_*, AGENTMAIL_*, AIDEAS_MCP_TOKEN), besides the tool's own. */
  env: Record<string, string>;
  /** The AIdeas MCP endpoint, `<base>/mcp`. */
  mcpUrl: string;
  /** The task, written to TASK.md. */
  task: string;
  timeoutMs: number;
}

export interface AgentRunResult {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** stdout: the tool's event stream (JSON lines), kept as the transcript. */
  stdout: string;
  stderr: string;
  /** The tool's final answer, when it could be read from the stream. */
  finalText: string;
}

const PROMPT =
  "Read the file TASK.md in the current folder and carry out every step it lists, in order. Do not ask questions; finish the task, then reply as TASK.md says.";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set (environment or .env.local).`);
  }
  return value;
}

/** The variables every Windows or POSIX program needs, and nothing of this session's. */
function baseEnv(home: string, tmp: string, path: string[]): Record<string, string> {
  const env: Record<string, string> = {
    HOME: home,
    TMP: tmp,
    TEMP: tmp,
    TMPDIR: tmp,
    PATH: path.join(windows ? ";" : ":"),
    NO_COLOR: "1",
  };
  if (windows) {
    const systemRoot = process.env["SystemRoot"] ?? "C:\\Windows";
    Object.assign(env, {
      USERPROFILE: home,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
      SystemRoot: systemRoot,
      SystemDrive: process.env["SystemDrive"] ?? "C:",
      WINDIR: systemRoot,
      ComSpec: join(systemRoot, "System32", "cmd.exe"),
      PATHEXT: ".COM;.EXE;.BAT;.CMD;.PS1",
      PROCESSOR_ARCHITECTURE: process.env["PROCESSOR_ARCHITECTURE"] ?? "AMD64",
      NUMBER_OF_PROCESSORS: process.env["NUMBER_OF_PROCESSORS"] ?? "4",
    });
    env["PATH"] = [
      ...path,
      join(systemRoot, "System32"),
      systemRoot,
      join(systemRoot, "System32", "WindowsPowerShell", "v1.0"),
    ].join(";");
    mkdirSync(join(home, "AppData", "Roaming"), { recursive: true });
    mkdirSync(join(home, "AppData", "Local"), { recursive: true });
  } else {
    env["PATH"] = [...path, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  }
  return env;
}

interface Command {
  file: string;
  args: string[];
  env: Record<string, string>;
  stdin?: string;
  /** Runs after the tool exits, whatever happened. */
  after?: () => void;
  /** Argument lists run with the same program and environment before the task, in order. */
  prepare?: string[][];
}

function claudeCommand(tool: AgentTool, work: string, home: string, ctx: AgentRunContext): Command {
  const config = join(home, "aideas-mcp.json");
  writeFileSync(
    config,
    JSON.stringify({
      mcpServers: {
        aideas: {
          type: "http",
          url: ctx.mcpUrl,
          // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code expands ${VAR} itself, from the run's environment.
          headers: { Authorization: "Bearer ${AIDEAS_MCP_TOKEN}" },
        },
      },
    }),
  );
  const env: Record<string, string> = {
    ANTHROPIC_API_KEY: required("AIDEAS_E2E_ANTHROPIC_API_KEY"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  if (windows) {
    env["CLAUDE_CODE_GIT_BASH_PATH"] =
      process.env["CLAUDE_CODE_GIT_BASH_PATH"] ?? "C:\\Program Files\\Git\\bin\\bash.exe";
  }
  return {
    file: process.env["AIDEAS_E2E_CLAUDE"] ?? "claude",
    args: [
      "-p",
      PROMPT,
      "--model",
      tool.model,
      "--effort",
      tool.effort,
      "--bare",
      "--output-format",
      "stream-json",
      "--verbose",
      "--mcp-config",
      config,
      "--strict-mcp-config",
      "--allowedTools",
      "Bash,Read,mcp__aideas",
      "--max-turns",
      "40",
      "--add-dir",
      work,
    ],
    env,
  };
}

function codexCommand(tool: AgentTool, work: string, home: string, ctx: AgentRunContext): Command {
  const codexHome = join(home, ".codex");
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(
    join(codexHome, "config.toml"),
    [
      `model = ${JSON.stringify(tool.model)}`,
      `model_reasoning_effort = ${JSON.stringify(tool.effort)}`,
      `approval_policy = "never"`,
      `sandbox_mode = "danger-full-access"`,
      "",
      "[mcp_servers.aideas]",
      `url = ${JSON.stringify(ctx.mcpUrl)}`,
      `bearer_token_env_var = "AIDEAS_MCP_TOKEN"`,
      "",
    ].join("\n"),
  );
  const env: Record<string, string> = { CODEX_HOME: codexHome };
  let after: (() => void) | undefined;
  if (process.env["AIDEAS_E2E_CODEX_AUTH"] === "api-key") {
    env["CODEX_API_KEY"] = required("OPENAI_API_KEY");
  } else {
    // The run's own CODEX_HOME keeps the computer's Codex settings, plugins and MCP servers out;
    // the login is copied in, and copied back if Codex refreshed it, so the computer's own login
    // stays current (a refresh replaces the refresh token).
    const source = join(process.env["CODEX_HOME"] ?? join(homedir(), ".codex"), "auth.json");
    if (!existsSync(source)) {
      throw new Error(
        `No Codex login at ${source}: run codex login, or set AIDEAS_E2E_CODEX_AUTH=api-key.`,
      );
    }
    const copy = join(codexHome, "auth.json");
    copyFileSync(source, copy);
    const before = readFileSync(copy, "utf8");
    after = () => {
      const now = existsSync(copy) ? readFileSync(copy, "utf8") : before;
      if (now !== before) {
        copyFileSync(copy, source);
        console.info(
          "     Codex refreshed its login during the run; the new login was copied back.",
        );
      }
    };
  }
  return {
    ...(after === undefined ? {} : { after }),
    file: process.env["AIDEAS_E2E_CODEX"] ?? "codex",
    args: [
      "exec",
      "--json",
      "--model",
      tool.model,
      "-c",
      `model_reasoning_effort="${tool.effort}"`,
      "--skip-git-repo-check",
      "--sandbox",
      "danger-full-access",
      "--cd",
      work,
      "-",
    ],
    env,
    stdin: PROMPT,
  };
}

function cursorCommand(
  tool: AgentTool,
  work: string,
  _home: string,
  ctx: AgentRunContext,
): Command {
  mkdirSync(join(work, ".cursor"), { recursive: true });
  writeFileSync(
    join(work, ".cursor", "mcp.json"),
    JSON.stringify({
      mcpServers: {
        aideas: {
          url: ctx.mcpUrl,
          // biome-ignore lint/suspicious/noTemplateCurlyInString: Cursor expands ${env:VAR} itself, from the run's environment.
          headers: { Authorization: "Bearer ${env:AIDEAS_MCP_TOKEN}" },
        },
      },
    }),
  );
  const args = [
    "-p",
    "--model",
    tool.model,
    "--output-format",
    "stream-json",
    "--force",
    "--trust",
    "--sandbox",
    "disabled",
    "--workspace",
    work,
    PROMPT,
  ];
  // Cursor Agent never starts under a home folder of its own (checked 2026-12-07 with 2026.12.04:
  // it waits forever), so it keeps the computer's profile folders. Only the project's `aideas`
  // server is approved (`mcp enable`), not --approve-mcps, so the profile's own MCP servers stay off.
  const env: Record<string, string> = { CURSOR_API_KEY: required("CURSOR_API_KEY") };
  for (const name of ["USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA"]) {
    const value = process.env[name];
    if (value !== undefined) {
      env[name] = value;
    }
  }
  env["HOME"] = env["HOME"] ?? homedir();
  const prepare = [["mcp", "enable", "aideas"]];
  // Cursor keeps per-workspace state (approvals, transcripts) under ~/.cursor/projects/<the
  // workspace path as a slug>; the run's own folder is removed afterwards.
  const projects = join(env["USERPROFILE"] ?? env["HOME"] ?? homedir(), ".cursor", "projects");
  const after = () => {
    rmSync(join(projects, work.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")), {
      recursive: true,
      force: true,
    });
  };
  if (windows) {
    // The .cmd launcher only starts the newest version's node.exe and index.js; calling them
    // directly keeps the arguments out of cmd.exe's and PowerShell's quoting.
    const root =
      process.env["AIDEAS_E2E_CURSOR_ROOT"] ??
      join(process.env["LOCALAPPDATA"] ?? "", "cursor-agent", "versions");
    const version = latestCursorVersion(root);
    return {
      file: join(root, version, "node.exe"),
      args: [join(root, version, "index.js"), ...args],
      env,
      prepare: prepare.map((each) => [join(root, version, "index.js"), ...each]),
      after,
    };
  }
  return { file: process.env["AIDEAS_E2E_CURSOR"] ?? "cursor-agent", args, env, prepare, after };
}

/** The newest `YYYY.MM.DD-commit` folder of a Cursor Agent install, as its launcher picks it. */
function latestCursorVersion(root: string): string {
  const versions = readdirSync(root).filter((name) =>
    /^\d{4}\.\d{1,2}\.\d{1,2}(-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/.test(name),
  );
  const key = (name: string) =>
    name
      .split("-")[0]
      ?.split(".")
      .map((part) => part.padStart(2, "0"))
      .join("") ?? "";
  const newest = versions.sort((a, b) => key(b).localeCompare(key(a)))[0];
  if (newest === undefined) {
    throw new Error(`No Cursor Agent version in ${root}.`);
  }
  return newest;
}

/** The final answer from a tool's JSON event stream, best effort. */
export function finalTextOf(label: AgentLabel, stdout: string): string {
  let text = "";
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith("{")) {
      continue;
    }
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // A line that only looks like JSON (a tool's own log line) is not an event; skip it.
      continue;
    }
    if (label === "claude-code" || label === "cursor") {
      if (event["type"] === "result" && typeof event["result"] === "string") {
        text = event["result"];
      }
    } else {
      const item = event["item"] as { type?: string; text?: string } | undefined;
      if (event["type"] === "item.completed" && item?.type === "agent_message") {
        text = item.text ?? text;
      }
    }
  }
  return text;
}

/** Runs one tool on one task and returns its transcript; never throws for a failed run. */
export async function runAgent(tool: AgentTool, ctx: AgentRunContext): Promise<AgentRunResult> {
  const work = join(ctx.folder, "work");
  const home = join(ctx.folder, "home");
  const tmp = join(ctx.folder, "tmp");
  for (const folder of [work, home, tmp]) {
    mkdirSync(folder, { recursive: true });
  }
  writeFileSync(join(work, "TASK.md"), ctx.task);
  const build = { "claude-code": claudeCommand, codex: codexCommand, cursor: cursorCommand }[
    tool.label
  ];
  const command = build(tool, work, home, ctx);
  const env = { ...baseEnv(home, tmp, ctx.path), ...ctx.env, ...command.env };
  const started = Date.now();
  let prepared = "";
  for (const args of command.prepare ?? []) {
    const result = spawnSync(command.file, args, {
      cwd: work,
      env: env as NodeJS.ProcessEnv,
      encoding: "utf8",
      windowsHide: true,
      timeout: 60_000,
    });
    prepared += `$ ${args.slice(-3).join(" ")}\n${result.stdout}${result.stderr}\n`;
  }
  return await new Promise<AgentRunResult>((resolve) => {
    const child = spawn(command.file, command.args, {
      cwd: work,
      env: env as NodeJS.ProcessEnv,
      stdio: [command.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    if (command.stdin !== undefined) {
      child.stdin?.end(command.stdin);
    }
    const timer = setTimeout(() => {
      timedOut = true;
      stopTree(child.pid);
    }, ctx.timeoutMs);
    const finish = (exitCode: number | null, error?: Error) => {
      clearTimeout(timer);
      command.after?.();
      resolve({
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
        stdout,
        stderr: `${prepared}${error === undefined ? stderr : `${stderr}\n${error.message}`}`,
        finalText: finalTextOf(tool.label, stdout),
      });
    };
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code));
  });
}

/** Stops a process this suite started, and its children, by its exact PID. */
export function stopTree(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  if (windows) {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // Not a process group leader (spawned without `detached`): stop the process itself.
    process.kill(pid, "SIGTERM");
  }
}
