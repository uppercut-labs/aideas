/**
 * Builds dist/ for Cloudflare Pages: the static files in public/, the Worker bundled to
 * dist/_worker.js (Pages advanced mode), and the people's web app from web/ into dist/app.
 * Cloudflare's Git build runs this.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type BuildOptions, build } from "esbuild";

const root = join(import.meta.dirname, "..");
const dist = join(root, "dist");

/** Shared with scripts/dev.ts so the dev server runs the same bundle. */
export const workerBuild: BuildOptions = {
  entryPoints: [join(root, "src", "worker.ts")],
  outfile: join(dist, "_worker.js"),
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2024",
  conditions: ["workerd", "worker", "browser"],
  mainFields: ["module", "main"],
  external: ["node:*", "cloudflare:*"],
  logLevel: "warning",
};

export function copyPublic(): void {
  const publicDir = join(root, "public");
  if (existsSync(publicDir)) {
    cpSync(publicDir, dist, { recursive: true });
  }
}

const web = join(root, "web");

/**
 * web/ is its own npm package (its own lockfile), so the Worker's dependencies stay small. Its
 * packages are installed on the first build, as on Cloudflare's Git build.
 */
export function installWebApp(): void {
  if (existsSync(join(web, "node_modules", ".package-lock.json"))) {
    return;
  }
  const npm = process.env["npm_execpath"];
  if (npm === undefined || npm === "") {
    throw new Error(
      "web/node_modules is missing. Run `npm ci` in web/, or build with `npm run build`.",
    );
  }
  execFileSync(process.execPath, [npm, "ci"], { cwd: web, stdio: "inherit" });
}

/** The arguments that run web/'s Vite with the current Node, e.g. ["build", "--watch"]. */
export function viteArgs(...args: string[]): string[] {
  return [join(web, "node_modules", "vite", "bin", "vite.js"), ...args];
}

if (import.meta.main) {
  rmSync(dist, { recursive: true, force: true });
  copyPublic();
  await build(workerBuild);
  installWebApp();
  execFileSync(process.execPath, viteArgs("build", "--logLevel", "warn"), {
    cwd: web,
    stdio: "inherit",
  });
  console.info("Built dist/ (public files, _worker.js and the web app in app/).");
}
