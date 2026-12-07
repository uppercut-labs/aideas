import type { Env } from "../src/env.ts";
import { createFakeKv } from "./fake-kv.ts";

/**
 * An Env for tests: ASSETS answers every request with a plain-text 404 and OAUTH_KV is an empty
 * in-memory namespace, unless overridden.
 */
export function testEnv(overrides: Partial<Env> = {}): Env {
  const assets = {
    fetch: async () => new Response("asset not found", { status: 404 }),
    connect: () => {
      throw new Error("ASSETS.connect is not used in tests.");
    },
  } as unknown as Fetcher;
  return {
    APP_ENV: "development",
    ASSETS: assets,
    OAUTH_KV: createFakeKv().namespace,
    ...overrides,
  };
}
