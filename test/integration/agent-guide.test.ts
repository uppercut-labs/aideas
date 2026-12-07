/**
 * AID-006 integration: the drift check against the real app on a temporary Neon branch. Every
 * route the agent guide documents must answer (scripts/lib/agent-guide-check.ts), and the probes
 * must leave nothing behind: no agent login, owner or idea is stored. The same check runs against a
 * deployment with `npm run check:agent-guide`.
 */
import { type NeonQueryFunction, neon } from "@neondatabase/serverless";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkAgentGuide } from "../../scripts/lib/agent-guide-check.ts";
import { applyMigrations } from "../../scripts/lib/apply-migrations.ts";
import {
  connectionUri,
  createBranch,
  createDatabase,
  deleteBranch,
  temporaryBranchName,
} from "../../scripts/lib/neon.ts";
import { createApp } from "../../src/app.ts";
import { base64url } from "../../src/crypto.ts";
import type { Env } from "../../src/env.ts";
import { CLIENT_ID, CLIENT_SECRET, createFakeAgentId } from "../fake-agentid.ts";
import { createFakePersonAuth } from "../fake-person-auth.ts";
import { testEnv } from "../helpers.ts";

const ORIGIN = "http://localhost:8787";

let branch: Awaited<ReturnType<typeof createBranch>> | undefined;
let env: Env;
let db: NeonQueryFunction<false, false>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  branch = await createBranch(temporaryBranchName("test-agent-guide"));
  const database = "aideas_test";
  await createDatabase(branch, database);
  const directUri = await connectionUri(branch.name, { pooled: false, database });
  const pooledUri = await connectionUri(branch.name, { pooled: true, database });
  await applyMigrations(directUri);
  db = neon(pooledUri);
  env = testEnv({
    DATABASE_URL: pooledUri,
    AGENTID_CLIENT_ID: CLIENT_ID,
    AGENTID_CLIENT_SECRET: CLIENT_SECRET,
    SEALING_KEY: base64url(crypto.getRandomValues(new Uint8Array(32))),
    NEON_AUTH_BASE_URL: "https://ep-test.neonauth.example.test/neondb/auth",
  });
  const fake = await createFakeAgentId();
  app = createApp({ fetch: fake.fetch, personAuth: createFakePersonAuth() });
});

afterAll(async () => {
  if (branch !== undefined) {
    await deleteBranch(branch);
  }
});

describe("the agent guide's drift check (AID-006)", () => {
  it("finds every documented route answering, and stores nothing", async () => {
    const check = await checkAgentGuide(
      async (url, init) => app.request(url, init ?? {}, env),
      ORIGIN,
    );
    expect(check.problems).toEqual([]);
    const documented = check.routes.map((route) => `${route.method} ${route.path}`);
    for (const route of [
      "POST /api/agent-login",
      "POST /api/agent-login/poll",
      "GET /api/me",
      "GET /api/ideas",
      "POST /api/ideas",
      "GET /api/ideas/:id",
      "PATCH /api/ideas/:id",
      "GET /api/ideas/:id/changes",
      "DELETE /api/ideas/:id",
      "GET /api/agents",
      "POST /api/agents/:sub/cut-off",
      "POST /api/agents/:sub/keys/:id/revoke",
      "POST /api/grants/:id/revoke",
      "POST /mcp",
      "GET /.well-known/oauth-protected-resource/mcp",
      "GET /.well-known/oauth-authorization-server",
      "POST /oauth/register",
      "GET /authorize",
      "POST /oauth/token",
      "GET /agent.md",
      "GET /llms.txt",
      "GET /index.md",
    ]) {
      expect(documented).toContain(route);
    }
    const statuses = Object.fromEntries(
      check.results.map((result) => [`${result.route.method} ${result.route.path}`, result.status]),
    );
    expect(statuses["POST /api/agent-login"]).toBe(400);
    expect(statuses["GET /api/ideas"]).toBe(401);
    expect(statuses["POST /mcp"]).toBe(401);
    expect(statuses["GET /agent.md"]).toBe(200);

    const counts = (await db`
      select (select count(*)::int from agent_logins) as logins,
             (select count(*)::int from owners) as owners,
             (select count(*)::int from ideas) as ideas
    `) as { logins: number; owners: number; ideas: number }[];
    expect(counts[0]).toEqual({ logins: 0, owners: 0, ideas: 0 });
  });
});
