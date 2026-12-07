/** The executable: runs `main` with the real terminal, environment and network. */
import { openPlaywright } from "./browser.ts";
import { main } from "./main.ts";
import { runProgram } from "./process.ts";

process.exitCode = await main(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  env: process.env,
  platform: process.platform,
  fetch,
  run: runProgram,
  openBrowser: openPlaywright,
});
