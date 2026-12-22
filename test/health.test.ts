import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { VERSION } from "../src/version.ts";
import { testEnv } from "./helpers.ts";

describe("GET /health", () => {
  it("returns 200 with ok and the version (AID-001 acceptance)", async () => {
    const response = await createApp().request("/health", {}, testEnv());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await response.json()).toEqual({ ok: true, version: VERSION });
    expect(VERSION).toBe("1.0.1");
  });

  it("is never cached", async () => {
    const response = await createApp().request("/health", {}, testEnv());
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("carries the security headers", async () => {
    const response = await createApp().request("/health", {}, testEnv());
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("strict-transport-security")).toMatch(/^max-age=31536000/);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
  });
});
