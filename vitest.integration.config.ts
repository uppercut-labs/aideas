import { join } from "node:path";
import { defineConfig } from "vitest/config";

// Integration tests: each run makes a temporary Neon branch (scripts/lib/neon.ts) and deletes
// it afterwards. Needs NEON_API_KEY (.env.local). Run: npm run test:integration
export default defineConfig({
  resolve: {
    // Workers-only module the OAuth library imports; see test/stubs/cloudflare-workers.ts.
    alias: {
      "cloudflare:workers": join(import.meta.dirname, "test", "stubs", "cloudflare-workers.ts"),
    },
  },
  test: {
    include: ["test/integration/**/*.test.ts"],
    environment: "node",
    // Transform the OAuth library so the cloudflare:workers alias above applies inside it.
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider"] } },
    restoreMocks: true,
    setupFiles: ["./test/setup.ts"],
    // Stamps the run and deletes any temporary Neon branch a test left behind (LEFTOVERS row 34).
    globalSetup: ["./test/integration-setup.ts"],
    testTimeout: 60_000,
    hookTimeout: 240_000,
  },
});
