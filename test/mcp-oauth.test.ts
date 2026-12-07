/**
 * AID-005 without a database: the MCP connector's discovery, registration, the 401 challenge on
 * /mcp, the branded authorization page and the choices on it up to the point where a grant is
 * stored. The database-backed flow (both sign-in branches, every tool, cut-off and revocation) is
 * in test/integration/mcp-connector.test.ts. Synthetic names and addresses only.
 */
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { base64url } from "../src/crypto.ts";
import { monogram } from "../src/mcp-pages.ts";
import { parseReturnPath } from "../src/person-auth.ts";
import { CLIENT_ID, CLIENT_SECRET, createFakeAgentId } from "./fake-agentid.ts";
import { createFakePersonAuth } from "./fake-person-auth.ts";
import { testEnv } from "./helpers.ts";
import {
  authorizationRequest,
  CookieJar,
  consentHandle,
  decide,
  mcpRequest,
  ORIGIN,
  RESOURCE,
  registerClient,
} from "./mcp-client.ts";

const SEALING_KEY = base64url(new Uint8Array(32).fill(5));

async function setup() {
  const fake = await createFakeAgentId();
  const people = createFakePersonAuth();
  const app = createApp({ fetch: fake.fetch, personAuth: people });
  const env = testEnv({
    SEALING_KEY,
    AGENTID_CLIENT_ID: CLIENT_ID,
    AGENTID_CLIENT_SECRET: CLIENT_SECRET,
    NEON_AUTH_BASE_URL: "https://ep-test.neonauth.example.test/neondb/auth",
  });
  return { app, env, fake, people };
}

/** Opens the authorization page for a newly registered client, as its browser would. */
async function openPage(name: string, options: { cookie?: string } = {}) {
  const context = await setup();
  const client = await registerClient(context.app, context.env, name);
  const pending = await authorizationRequest(client);
  const jar = new CookieJar();
  const headers: Record<string, string> = {};
  if (options.cookie !== undefined) headers["Cookie"] = options.cookie;
  const page = await context.app.request(pending.url, { headers }, context.env);
  jar.store(page);
  return { ...context, client, pending, jar, page, html: await page.text() };
}

describe("MCP discovery (AID-005)", () => {
  it("publishes protected resource metadata for /mcp", async () => {
    const { app, env } = await setup();
    const response = await app.request("/.well-known/oauth-protected-resource/mcp", {}, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["resource"]).toBe(RESOURCE);
    expect(body["authorization_servers"]).toEqual([ORIGIN]);
    expect(body["scopes_supported"]).toEqual(["ideas:read", "ideas:write"]);
  });

  it("publishes authorization server metadata with registration, PKCE S256 and CIMD", async () => {
    const { app, env } = await setup();
    const response = await app.request("/.well-known/oauth-authorization-server", {}, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body["issuer"]).toBe(ORIGIN);
    expect(body["authorization_endpoint"]).toBe(`${ORIGIN}/authorize`);
    expect(body["token_endpoint"]).toBe(`${ORIGIN}/oauth/token`);
    expect(body["registration_endpoint"]).toBe(`${ORIGIN}/oauth/register`);
    expect(body["code_challenge_methods_supported"]).toEqual(["S256"]);
    expect(body["client_id_metadata_document_supported"]).toBe(true);
    expect(body["scopes_supported"]).toEqual(["ideas:read", "ideas:write"]);
  });

  it("answers /mcp without a token with 401 and a challenge naming the metadata", async () => {
    const { app, env } = await setup();
    const response = await mcpRequest(app, env, null, "tools/list");
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("answers /mcp with a made-up token with 401 invalid_token", async () => {
    const { app, env } = await setup();
    const response = await mcpRequest(app, env, "not:a:token", "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("invalid_token");
  });

  it("registers a client dynamically (RFC 7591)", async () => {
    const { app, env } = await setup();
    const client = await registerClient(app, env, "Claude Code");
    expect(client.clientId).not.toBe("");
  });
});

describe("the MCP authorization page (SPEC rule 5, branded-sign-in)", () => {
  it("names the client as unverified, AIdeas, the access, the label and both ways in", async () => {
    const { page, html } = await openPage("Claude Code");
    expect(page.status).toBe(200);
    expect(html).toContain("<h1>Allow Claude Code to use AIdeas?</h1>");
    expect(html).toContain('<a class="lockup" href="/">AIdeas</a>');
    expect(html).toContain("AIdeas can't verify it");
    expect(html).toContain("Read your ideas and the history of changes to them.");
    expect(html).toContain("Add ideas and change them. It can&#39;t delete ideas.");
    expect(html).toContain('<code translate="no">claude-code</code>');
    expect(html).toContain('value="agentid"');
    expect(html).toContain("Continue with AgentID");
    expect(html).toContain('src="/brand/agentid/icon-black.svg"');
    expect(html).toContain("Sign in as yourself");
    expect(html).toContain('value="deny"');
    // An app on this computer gets the loopback warning.
    expect(html).toContain("This sends access to an app on this computer.");
  });

  it("can't be framed, isn't cached, and lets its form lead only to AgentID and the client", async () => {
    const { page } = await openPage("Claude Code");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("cache-control")).toBe("no-store");
    // A no-referrer page would post its form with "Origin: null"; same-origin keeps the Origin.
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self' https://auth.agentid.com http://localhost:33418");
    expect(csp).not.toContain("script-src");
    expect(page.headers.getSetCookie().some((cookie) => cookie.startsWith("__Host-oauth-"))).toBe(
      true,
    );
  });

  it("escapes a client's registered name", async () => {
    const { html } = await openPage('<img src=x onerror="alert(1)">');
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain('<code translate="no">img-src-x-onerror-alert-1</code>');
  });

  it("sends a signed-out person to sign-in and back, naming the client", async () => {
    const { html, pending } = await openPage("Claude Code");
    const href = /href="(\/sign-in\?[^"]+)"/.exec(html)?.[1]?.replaceAll("&amp;", "&") ?? "";
    const params = new URL(href, ORIGIN).searchParams;
    expect(params.get("next")).toBe(pending.url);
    expect(params.get("client")).toBe("Claude Code");
  });

  it("offers a signed-in person to continue as themselves", async () => {
    const context = await setup();
    const cookie = context.people.signIn({ email: "person@example.test" });
    const client = await registerClient(context.app, context.env, "Codex");
    const pending = await authorizationRequest(client);
    const html = await (
      await context.app.request(pending.url, { headers: { Cookie: cookie } }, context.env)
    ).text();
    expect(html).toContain('value="person"');
    expect(html).toContain('Continue as <span translate="no">person@example.test</span>');
  });

  it("shows a Client ID Metadata Document client's domain", async () => {
    const clientId = "https://client.example.test/oauth/client.json";
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url !== clientId) {
        return new Response("not found", { status: 404 });
      }
      return Response.json(
        {
          client_id: clientId,
          client_name: "Example Agent",
          redirect_uris: ["http://127.0.0.1:41234/callback"],
          token_endpoint_auth_method: "none",
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    });
    const { app, env } = await setup();
    const pending = await authorizationRequest({
      clientId,
      redirectUri: "http://127.0.0.1:41234/callback",
    });
    const response = await app.request(pending.url, {}, env);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain("Allow Example Agent to use AIdeas?");
    expect(html).toContain('Published by <strong translate="no">client.example.test</strong>.');
    expect(html).toContain('<code translate="no">example-agent</code>');
  });

  it("renders a request for an unknown client on its own page, never redirecting", async () => {
    const { app, env } = await setup();
    const response = await app.request(
      "/authorize?response_type=code&client_id=nobody&redirect_uri=https%3A%2F%2Fevil.example.test%2Fcb&state=x&code_challenge=abc&code_challenge_method=S256",
      {},
      env,
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toContain("This connection request can&#39;t be used");
  });
});

describe("the choices on the authorization page", () => {
  it("Deny sends access_denied back to the client with its state and the issuer", async () => {
    const { app, env, jar, html, pending } = await openPage("Claude Code");
    const response = await decide(app, env, jar, consentHandle(html), "deny");
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(pending.client.redirectUri);
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("state")).toBe(pending.state);
    expect(location.searchParams.get("iss")).toBe(ORIGIN);
  });

  it("Continue with AgentID goes to AgentID with PKCE, a nonce and the registered callback", async () => {
    const { app, env, jar, html, fake } = await openPage("Claude Code");
    const response = await decide(app, env, jar, consentHandle(html), "agentid");
    expect(response.status).toBe(302);
    const pendingAgentId = fake.authorize(response.headers.get("location") ?? "");
    expect(pendingAgentId.redirectUri).toBe(`${ORIGIN}/auth/agentid/callback`);
    expect(pendingAgentId.scope).toBe("openid email profile owner_email owner_profile");
    expect(pendingAgentId.nonce).not.toBe("");
    expect(jar.header()).toContain("__Host-oauth-upstream-");
  });

  it("refuses a form posted from another site", async () => {
    const { app, env, jar, html } = await openPage("Claude Code");
    const response = await app.request(
      "/authorize",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "https://evil.example.test",
          Cookie: jar.header(),
        },
        body: new URLSearchParams({ handle: consentHandle(html), decision: "deny" }).toString(),
      },
      env,
    );
    expect(response.status).toBe(403);
  });

  it("refuses a handle from another browser (no binding cookie)", async () => {
    const { app, env, html } = await openPage("Claude Code");
    const response = await decide(app, env, new CookieJar(), consentHandle(html), "deny");
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("This page has expired");
  });

  it("uses a handle once", async () => {
    const { app, env, jar, html } = await openPage("Claude Code");
    const handle = consentHandle(html);
    const cookies = jar.header();
    expect((await decide(app, env, jar, handle, "deny")).status).toBe(302);
    const again = await app.request(
      "/authorize",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: ORIGIN,
          Cookie: cookies,
        },
        body: new URLSearchParams({ handle, decision: "deny" }).toString(),
      },
      env,
    );
    expect(again.status).toBe(400);
  });

  it("Sign in as yourself without a session asks the person to sign in", async () => {
    const { app, env, jar, html } = await openPage("Claude Code");
    const response = await decide(app, env, jar, consentHandle(html), "person");
    expect(response.status).toBe(401);
    expect(await response.text()).toContain("Sign in first");
  });
});

describe("the sign-in link's return path (SPEC section 8: no open redirect)", () => {
  it("defaults to the idea list", () => {
    expect(parseReturnPath(undefined, ORIGIN)).toBe("/ideas");
  });

  it("allows only the authorization page on this origin, without a stale verifier", () => {
    expect(parseReturnPath("/authorize?client_id=a&state=b", ORIGIN)).toBe(
      "/authorize?client_id=a&state=b",
    );
    expect(parseReturnPath("/authorize?client_id=a&neon_auth_session_verifier=old", ORIGIN)).toBe(
      "/authorize?client_id=a",
    );
    for (const bad of [
      "/ideas",
      "https://evil.example.test/authorize?x=1",
      "//evil.example.test/authorize?x=1",
      "/authorize/../ideas?x=1",
      "/authorize",
      42,
    ]) {
      expect(() => parseReturnPath(bad, ORIGIN)).toThrow(/next must be/);
    }
  });

  it("refuses a sign-in link request whose next leads elsewhere, before sending anything", async () => {
    const { app, env, people } = await setup();
    const bad = await app.request(
      "/api/auth/sign-in/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: ORIGIN },
        body: JSON.stringify({ email: "person@example.test", next: "https://evil.example.test/" }),
      },
      env,
    );
    expect(bad.status).toBe(400);
    expect(people.proxied).toHaveLength(0);
  });
});

describe("the neutral monogram", () => {
  it("takes the first letter or digit", () => {
    expect(monogram("Claude Code")).toBe("C");
    expect(monogram("  9lives")).toBe("9");
    expect(monogram("éclair")).toBe("É");
    expect(monogram("---")).toBe("?");
  });
});
