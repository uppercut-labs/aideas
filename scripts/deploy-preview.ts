/**
 * Uploads the current build as a preview deployment of the git branch you're on, without
 * waiting for Cloudflare's Git build. Pushing the branch does the same thing automatically.
 * Refuses `main`: production deploys come only from Cloudflare's Git build of main.
 *
 *   npm run deploy:preview
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { runWrangler } from "./wrangler.ts";

const root = join(import.meta.dirname, "..");
const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root })
  .toString()
  .trim();
if (branch === "main" || branch === "HEAD") {
  throw new Error(`Refusing to deploy from "${branch}". Switch to a feature branch.`);
}

execFileSync(process.execPath, [join(root, "scripts", "build.ts")], {
  cwd: root,
  stdio: "inherit",
});
process.exitCode = runWrangler([
  "pages",
  "deploy",
  "dist",
  "--project-name",
  "aideas-app",
  "--branch",
  branch,
  "--commit-dirty=true",
]);
