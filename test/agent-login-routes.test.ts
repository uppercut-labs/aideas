import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { ErrorBody } from "../src/errors.ts";
import { testEnv } from "./helpers.ts";

// Route behaviour that needs no database. The database-backed flow is in
// test/integration/agent-sign-in.test.ts.

async function errorOf(response: Response): Promise<string> {
  return `${response.status} ${((await response.json()) as ErrorBody).error.code}`;
}

describe("agent login routes without a database", () => {
  it("answer 500 internal_error when AgentID isn't configured", async () => {
    const response = await createApp().request("/api/agent-login", { method: "POST" }, testEnv());
    expect(await errorOf(response)).toBe("500 internal_error");
  });

  it("answer an unknown login link with a 404 page", async () => {
    const env = testEnv({ AGENTID_CLIENT_ID: "id", AGENTID_CLIENT_SECRET: "secret" });
    const response = await createApp().request("/auth/agentid/login/not-a-login", {}, env);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(await response.text()).toContain('data-error-code="not_found"');
  });

  it("answer a callback without state with a sign_in_failed page", async () => {
    const env = testEnv({ AGENTID_CLIENT_ID: "id", AGENTID_CLIENT_SECRET: "secret" });
    const response = await createApp().request("/auth/agentid/callback?code=abc", {}, env);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('data-error-code="sign_in_failed"');
  });

  it("require a JSON body with poll_secret to poll", async () => {
    const app = createApp();
    const notJson = await app.request("/api/agent-login/poll", { method: "POST" }, testEnv());
    expect(await errorOf(notJson)).toBe("415 invalid_field");
    const empty = await app.request(
      "/api/agent-login/poll",
      { method: "POST", headers: { "Content-Type": "application/json" } },
      testEnv(),
    );
    expect(await errorOf(empty)).toBe("400 invalid_field");
    const wrongType = await app.request(
      "/api/agent-login/poll",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ poll_secret: 42 }),
      },
      testEnv(),
    );
    expect(await errorOf(wrongType)).toBe("400 invalid_field");
  });

  it("answer a poll secret that can't exist with 404 (SPEC rule 3)", async () => {
    const response = await createApp().request(
      "/api/agent-login/poll",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ poll_secret: "too-short" }),
      },
      testEnv(),
    );
    expect(await errorOf(response)).toBe("404 not_found");
  });
});

describe("GET /api/me without a valid key", () => {
  it("answers 401 unauthorized with a Bearer challenge", async () => {
    const response = await createApp().request("/api/me", {}, testEnv());
    expect(await errorOf(response)).toBe("401 unauthorized");
    expect(response.headers.get("www-authenticate")).toBe('Bearer realm="aideas"');
  });

  it("rejects a malformed key before touching the database", async () => {
    const response = await createApp().request(
      "/api/me",
      { headers: { Authorization: "Bearer aid1.nope.nope" } },
      testEnv(),
    );
    expect(await errorOf(response)).toBe("401 unauthorized");
  });
});
