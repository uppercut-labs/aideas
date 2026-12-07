/**
 * AID-004 without a database: people's sign-in routes (the Neon Auth pass-through), the web app
 * pages and their gate, and the person-only API routes' refusals. The database-backed flow is in
 * test/integration/person-web.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { base64url } from "../src/crypto.ts";
import type { ErrorBody } from "../src/errors.ts";
import { landingPage } from "../src/landing.ts";
import { resultPage } from "../src/pages.ts";
import { neonPersonAuth } from "../src/person-auth.ts";
import { createFakePersonAuth } from "./fake-person-auth.ts";
import { testEnv } from "./helpers.ts";

const ORIGIN = "http://localhost";
const SEALING_KEY = base64url(new Uint8Array(32).fill(7));
const NEON = "https://ep-test.neonauth.example.test/neondb/auth";

async function errorOf(response: Response): Promise<string> {
  return `${response.status} ${((await response.json()) as ErrorBody).error.code}`;
}

/** An Env whose ASSETS serves a stand-in app shell at /app/. */
function envWithShell() {
  return testEnv({
    SEALING_KEY,
    NEON_AUTH_BASE_URL: NEON,
    ASSETS: {
      fetch: async (input: RequestInfo | URL) => {
        const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
        return path === "/app/"
          ? new Response('<!doctype html><div id="root"></div>', {
              headers: { "Content-Type": "text/html" },
            })
          : new Response("not found", { status: 404 });
      },
    } as unknown as Fetcher,
  });
}

describe("people's sign-in routes (/api/auth/*)", () => {
  it("pass only the allowlisted Neon Auth endpoints, by method", async () => {
    const personAuth = createFakePersonAuth();
    const app = createApp({ personAuth });
    const env = envWithShell();
    expect(
      await errorOf(await app.request("/api/auth/sign-up/email", { method: "POST" }, env)),
    ).toBe("404 not_found");
    expect(await errorOf(await app.request("/api/auth/sign-out", {}, env))).toBe("404 not_found");
    expect(await errorOf(await app.request("/api/auth/list-sessions", {}, env))).toBe(
      "404 not_found",
    );
    const session = await app.request("/api/auth/get-session", {}, env);
    expect(session.status).toBe(200);
    expect(session.headers.get("cache-control")).toBe("no-store");
    expect(personAuth.proxied.map((entry) => entry.path)).toEqual(["get-session"]);
  });

  it("refuse a POST from another origin (SPEC section 8)", async () => {
    const personAuth = createFakePersonAuth();
    const app = createApp({ personAuth });
    const signOut = await app.request(
      "/api/auth/sign-out",
      { method: "POST", headers: { Origin: "https://elsewhere.example.test" } },
      envWithShell(),
    );
    expect(await errorOf(signOut)).toBe("403 forbidden");
    const noOrigin = await app.request("/api/auth/sign-out", { method: "POST" }, envWithShell());
    expect(await errorOf(noOrigin)).toBe("403 forbidden");
    expect(personAuth.proxied).toEqual([]);
  });

  it("check the email before sending a sign-in link", async () => {
    const personAuth = createFakePersonAuth();
    const app = createApp({ personAuth });
    const send = (body: string) =>
      app.request(
        "/api/auth/sign-in/magic-link",
        {
          method: "POST",
          headers: { Origin: ORIGIN, "Content-Type": "application/json" },
          body,
        },
        envWithShell(),
      );
    expect(await errorOf(await send('{"email":"not an address"}'))).toBe("400 invalid_field");
    expect(await errorOf(await send('{"email":42}'))).toBe("400 invalid_field");
    expect(await errorOf(await send("[]"))).toBe("400 invalid_field");
    expect(personAuth.proxied).toEqual([]);
  });
});

describe("the web app pages", () => {
  it("serve the sign-in page to anyone, with a CSP that allows only the app's own scripts", async () => {
    const response = await createApp({ personAuth: createFakePersonAuth() }).request(
      "/sign-in",
      {},
      envWithShell(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain("unsafe");
    expect(await response.text()).toContain('<div id="root">');
  });

  it("send a visitor without a session from a signed-in page to /sign-in", async () => {
    const app = createApp({ personAuth: createFakePersonAuth() });
    for (const path of ["/ideas", "/ideas/123", "/agents"]) {
      const response = await app.request(path, {}, envWithShell());
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/sign-in");
    }
  });

  it("serve a signed-in page to a person with a session", async () => {
    const personAuth = createFakePersonAuth();
    const cookie = personAuth.signIn({ email: "person@example.test" });
    const response = await createApp({ personAuth }).request(
      "/ideas",
      { headers: { cookie } },
      envWithShell(),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<div id="root">');
  });
});

describe("person-only API routes", () => {
  it("answer 401 with neither a key nor a session", async () => {
    const app = createApp({ personAuth: createFakePersonAuth() });
    expect(await errorOf(await app.request("/api/agents", {}, testEnv()))).toBe("401 unauthorized");
    expect(
      await errorOf(await app.request("/api/agents/x/cut-off", { method: "POST" }, testEnv())),
    ).toBe("401 unauthorized");
    expect(await errorOf(await app.request("/api/ideas/x", { method: "DELETE" }, testEnv()))).toBe(
      "401 unauthorized",
    );
  });

  it("refuse a person whose email isn't verified", async () => {
    const personAuth = createFakePersonAuth();
    const cookie = personAuth.signIn({ email: "unverified@example.test", emailVerified: false });
    const response = await createApp({ personAuth }).request(
      "/api/ideas",
      { headers: { cookie } },
      testEnv(),
    );
    expect(await errorOf(response)).toBe("401 unauthorized");
  });

  it("refuse a person's state-changing request from another origin before touching data", async () => {
    const personAuth = createFakePersonAuth();
    const cookie = personAuth.signIn({ email: "person@example.test" });
    const response = await createApp({ personAuth }).request(
      "/api/agents/agent-1/cut-off",
      { method: "POST", headers: { cookie, Origin: "https://elsewhere.example.test" } },
      testEnv(),
    );
    expect(await errorOf(response)).toBe("403 forbidden");
  });
});

describe("Neon Auth through @neon/auth/server (neonPersonAuth)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const env = testEnv({ SEALING_KEY, NEON_AUTH_BASE_URL: `${NEON}/` });

  it("reads no session, and calls nothing, without a Neon Auth cookie", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const lookup = await neonPersonAuth.getSession(new Request(`${ORIGIN}/api/me`), env);
    expect(lookup).toEqual({ session: null, cookies: [] });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("asks Neon Auth for the session with the person's cookie and reads the user", async () => {
    const calls: { url: string; cookie: string | null }[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({ url: String(input), cookie: headers.get("cookie") });
      return Response.json({
        session: {
          id: "s1",
          userId: "u1",
          token: "t",
          expiresAt: "2099-01-01T00:00:00.000Z",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        user: {
          id: "u1",
          email: "Person@Example.test",
          emailVerified: true,
          name: "",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      });
    });
    const lookup = await neonPersonAuth.getSession(
      new Request(`${ORIGIN}/api/me`, {
        headers: { cookie: "__Secure-neon-auth.session_token=abc; other=1" },
      }),
      env,
    );
    expect(lookup.session).toEqual({
      userId: "u1",
      email: "Person@Example.test",
      emailVerified: true,
    });
    // Without a cached copy the toolkit reads the session from Neon and caches it in a signed
    // cookie, so the next requests within five minutes need no call to Neon.
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.url).toBe(`${NEON}/get-session`);
      expect(call.cookie).toContain("__Secure-neon-auth.session_token=abc");
      expect(call.cookie).not.toContain("other=1");
    }
    const cache = lookup.cookies.find((cookie) =>
      cookie.startsWith("__Secure-neon-auth.local.session_data="),
    );
    expect(cache).toMatch(/HttpOnly/i);
    expect(cache).toMatch(/Secure/i);
    expect(cache).toMatch(/SameSite=Lax/i);
    expect(cache).not.toMatch(/Domain=/i);
  });

  it("sends a page request without a session to /sign-in", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const gate = await neonPersonAuth.gate(new Request(`${ORIGIN}/ideas`), env);
    expect(gate).toEqual({ action: "redirect", location: "/sign-in", cookies: [] });
  });

  it("exchanges a sign-in link's verifier for a first-party session and drops it from the URL", async () => {
    const calls: { url: string; cookie: string | null }[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), cookie: new Headers(init?.headers).get("cookie") });
      return Response.json(
        { session: { id: "s1", userId: "u1" }, user: { id: "u1", email: "p@example.test" } },
        {
          headers: {
            "Set-Cookie":
              "__Secure-neon-auth.session_token=new; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=None; Partitioned",
          },
        },
      );
    });
    const gate = await neonPersonAuth.gate(
      new Request(`${ORIGIN}/ideas?status=done&neon_auth_session_verifier=ml-123`, {
        headers: { cookie: "__Secure-neon-auth.session_token=old" },
      }),
      env,
    );
    // The first call is the exchange; the toolkit then reads the new session to cache it.
    expect(calls.length).toBeGreaterThan(0);
    const upstream = new URL(calls[0]?.url ?? "");
    expect(`${upstream.origin}${upstream.pathname}`).toBe(`${NEON}/get-session`);
    expect(upstream.searchParams.get("neon_auth_session_verifier")).toBe("ml-123");
    expect(calls[0]?.cookie ?? "").not.toContain("old");
    expect(gate.action).toBe("redirect");
    if (gate.action !== "redirect") return;
    expect(gate.location).toBe("/ideas?status=done");
    const token = gate.cookies.find((cookie) =>
      cookie.startsWith("__Secure-neon-auth.session_token="),
    );
    expect(token).toMatch(/SameSite=Lax/i);
    expect(token).not.toMatch(/Partitioned|Domain=/i);
  });

  it("sends a link whose verifier Neon refuses to the sign-in page's failed-link notice", async () => {
    vi.stubGlobal("fetch", async () => Response.json(null));
    const gate = await neonPersonAuth.gate(
      new Request(`${ORIGIN}/ideas?neon_auth_session_verifier=ml-used`),
      env,
    );
    expect(gate).toEqual({ action: "redirect", location: "/sign-in?link=failed", cookies: [] });
  });

  it("fails clearly when NEON_AUTH_BASE_URL is missing", async () => {
    await expect(
      neonPersonAuth.proxy(
        new Request(`${ORIGIN}/api/auth/get-session`),
        testEnv({ SEALING_KEY }),
        "get-session",
      ),
    ).rejects.toThrow(/NEON_AUTH_BASE_URL/);
  });
});

describe("branded sign-in pages", () => {
  it("show the AIdeas lockup and AgentID's mark beside its name on agent sign-in results", () => {
    const html = resultPage({
      title: "Signed in",
      heading: "Signed in to AIdeas",
      paragraphs: ["Done."],
    });
    expect(html).toContain('<a class="lockup" href="/">AIdeas</a>');
    expect(html).toContain('src="/brand/agentid/icon-black.svg"');
    expect(html).toContain(
      'srcset="/brand/agentid/icon-white.svg" media="(prefers-color-scheme: dark)"',
    );
    expect(html).toContain("Agent sign-in with AgentID");
    expect(html).toContain('alt=""');
  });

  it("link people to sign-in from the landing page", () => {
    expect(landingPage("https://aideas.test")).toContain('href="/sign-in"');
  });
});
