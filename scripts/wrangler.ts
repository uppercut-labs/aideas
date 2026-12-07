/**
 * Runs this project's Wrangler with the Uppercut Labs account selected, so commands don't
 * stop to ask which account to use when a login can see several.
 *
 *   node scripts/wrangler.ts <wrangler arguments>
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";

/** The Cloudflare account that owns Pages project `aideas-app`. Not a secret. */
export const CLOUDFLARE_ACCOUNT_ID = "f81d8a09a3b225b740c17f5a39f6cf80";

const root = join(import.meta.dirname, "..");
const wranglerBin = join(root, "node_modules", "wrangler", "bin", "wrangler.js");

export function runWrangler(args: string[]): number {
  const result = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      CLOUDFLARE_ACCOUNT_ID: process.env["CLOUDFLARE_ACCOUNT_ID"] ?? CLOUDFLARE_ACCOUNT_ID,
    },
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  return result.status ?? 1;
}

if (import.meta.main) {
  process.exitCode = runWrangler(process.argv.slice(2));
}
