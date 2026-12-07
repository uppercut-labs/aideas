import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Workers-only module the OAuth library imports; see test/stubs/cloudflare-workers.ts.
    alias: {
      "cloudflare:workers": join(import.meta.dirname, "test", "stubs", "cloudflare-workers.ts"),
    },
  },
  test: {
    include: ["test/**/*.test.ts", "cli/test/**/*.test.ts"],
    // Database-backed; run with `npm run test:integration` (vitest.integration.config.ts).
    exclude: ["test/integration/**"],
    environment: "node",
    // Transform the OAuth library so the cloudflare:workers alias above applies inside it.
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
    restoreMocks: true,
    setupFiles: ["./test/setup.ts"],
  },
});
