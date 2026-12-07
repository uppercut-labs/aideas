/**
 * Builds the `aideas` command into cli/dist/aideas.js: one ESM file (the read-body kit is
 * bundled in; playwright-core stays a dependency), a shebang, and the package version baked in.
 * `npm pack` in cli/ runs this first (prepack).
 */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

const cli = join(import.meta.dirname, "..");
const dist = join(cli, "dist");

export function cliVersion(): string {
  const manifest: unknown = JSON.parse(readFileSync(join(cli, "package.json"), "utf8"));
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("version" in manifest) ||
    typeof manifest.version !== "string"
  ) {
    throw new Error("cli/package.json has no version.");
  }
  return manifest.version;
}

export async function buildCli(): Promise<string> {
  rmSync(dist, { recursive: true, force: true });
  const outfile = join(dist, "aideas.js");
  await build({
    entryPoints: [join(cli, "src", "bin.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    // Drives the headless browser for headless sign-in; installed as a dependency, not bundled.
    external: ["playwright-core"],
    banner: { js: "#!/usr/bin/env node" },
    define: { AIDEAS_CLI_VERSION: JSON.stringify(cliVersion()) },
    legalComments: "none",
    logLevel: "warning",
  });
  return outfile;
}

if (import.meta.main) {
  const outfile = await buildCli();
  console.info(`Built ${outfile} (aideas ${cliVersion()}).`);
}
