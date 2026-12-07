/** Runs a program with its input on stdin (never in argv) and collects its output. */
import { spawn } from "node:child_process";

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type RunProgram = (
  file: string,
  args: readonly string[],
  options: { input?: string; env?: Record<string, string | undefined>; timeoutMs?: number },
) => Promise<RunResult>;

/** Raised when the program can't be started at all (for example, it is not installed). */
export class ProgramMissingError extends Error {}

export const runProgram: RunProgram = (file, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, [...args], {
      // The repository's generated Worker types add required keys to NodeJS.ProcessEnv; a child's
      // environment is any string map.
      env: (options.env ?? process.env) as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      timeout: options.timeoutMs ?? 60_000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "ENOENT"
          ? new ProgramMissingError(`${file} is not installed or not on PATH.`)
          : error,
      );
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    // A program that exits without reading stdin closes the pipe; that is not our error.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? "");
  });
