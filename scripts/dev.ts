/**
 * Local development: rebuilds dist/ on every change (the Worker and the web app in web/) and
 * serves it with `wrangler pages dev` on http://localhost:8787 (the port AgentID's local callback
 * uses). Local secrets come from .dev.vars (see .dev.vars.example). Stop with Ctrl+C.
 */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { context } from "esbuild";
import { copyPublic, installWebApp, viteArgs, workerBuild } from "./build.ts";

const root = join(import.meta.dirname, "..");
rmSync(join(root, "dist"), { recursive: true, force: true });
copyPublic();

const builder = await context(workerBuild);
await builder.rebuild();
await builder.watch();

installWebApp();
const webBuilder = spawn(process.execPath, viteArgs("build", "--watch", "--logLevel", "warn"), {
  cwd: join(root, "web"),
  stdio: "inherit",
});

const wranglerBin = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const server = spawn(process.execPath, [wranglerBin, "pages", "dev", "--port", "8787"], {
  cwd: root,
  stdio: "inherit",
});
console.info(
  `Dev server: http://localhost:8787 (dev script pid ${process.pid}, wrangler pid ${server.pid}, web build pid ${webBuilder.pid}). Watching src/ and web/ and rebuilding on change.`,
);

async function stop(): Promise<void> {
  await builder.dispose();
  for (const child of [server, webBuilder]) {
    if (child.exitCode === null) {
      child.kill();
    }
  }
}

process.on("SIGINT", () => void stop().then(() => process.exit(0)));
server.on("exit", (code) => void stop().then(() => process.exit(code ?? 0)));
