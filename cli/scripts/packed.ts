/**
 * Packs cli/ with `npm pack`, installs the tarball into an empty folder, and runs the installed
 * `aideas` the way a shell would (the .cmd shim on Windows). Shared by pack-test.ts and
 * login-e2e.ts.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";

export const cliDir = join(import.meta.dirname, "..");
const windows = process.platform === "win32";

export interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

export function check(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Check failed: ${message}`);
  }
  console.info(`ok   ${message}`);
}

function collect(child: ChildProcess, onStdout?: (text: string) => void): Promise<Result> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      onStdout?.(chunk);
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** Runs npm with this Node: through npm_execpath under `npm run`, else the npm on PATH. */
function npm(args: string[], cwd: string): Promise<Result> {
  const execPath = process.env["npm_execpath"];
  const child = execPath?.endsWith(".js")
    ? spawn(process.execPath, [execPath, ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] })
    : spawn(windows ? "npm.cmd" : "npm", args, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        shell: windows,
      });
  return collect(child);
}

export interface Installed {
  /** The installed `aideas` executable (aideas.cmd on Windows). */
  bin: string;
  /** Paths inside the tarball, sorted. */
  files: string[];
}

/** `npm pack` (whose prepack builds the CLI), then `npm install` of the tarball (cache first). */
export async function packAndInstall(work: string): Promise<Installed> {
  const packed = await npm(["pack", "--pack-destination", work, "--json"], cliDir);
  check(packed.code === 0, `npm pack succeeded${packed.code === 0 ? "" : `: ${packed.stderr}`}`);
  // prepack's build line comes first on stdout. npm 12 prints an object keyed by package name;
  // older npm printed an array.
  const printed: unknown = JSON.parse(packed.stdout.slice(packed.stdout.search(/^[[{]/m)));
  const info = (Array.isArray(printed) ? printed[0] : Object.values(printed ?? {})[0]) as
    | { filename: string; files: { path: string }[] }
    | undefined;
  if (info === undefined) {
    throw new Error("npm pack printed no package.");
  }
  const install = join(work, "install");
  const installed = await npm(
    [
      "install",
      "--prefix",
      install,
      "--no-audit",
      "--no-fund",
      "--prefer-offline",
      join(work, info.filename),
    ],
    work,
  );
  check(
    installed.code === 0,
    `the tarball installs${installed.code === 0 ? "" : `: ${installed.stderr}`}`,
  );
  return {
    bin: join(install, "node_modules", ".bin", windows ? "aideas.cmd" : "aideas"),
    files: info.files.map((file) => file.path).sort(),
  };
}

/** Runs the installed `aideas` with exactly `env`. */
export function runAideas(
  bin: string,
  args: string[],
  env: Record<string, string | undefined>,
  onStdout?: (text: string) => void,
): Promise<Result> {
  // The repository's generated Worker types add required keys to NodeJS.ProcessEnv.
  const childEnv = env as NodeJS.ProcessEnv;
  const child = windows
    ? spawn(`"${bin}" ${args.map((arg) => `"${arg}"`).join(" ")}`, {
        env: childEnv,
        shell: true,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      })
    : spawn(bin, args, { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  return collect(child, onStdout);
}
