/**
 * A scripted MCP client for tests (AID-005): it talks to the app the way an MCP client does,
 * through `app.request`, with a cookie jar for the browser steps. It registers dynamically
 * (RFC 7591), builds authorization requests with PKCE S256, exchanges codes, and calls MCP tools
 * over Streamable HTTP. Synthetic names and addresses only.
 */
import type { Hono } from "hono";
import { pkceChallenge, randomToken } from "../src/crypto.ts";
import type { AppEnv, Env } from "../src/env.ts";

export const ORIGIN = "http://localhost";
export const RESOURCE = `${ORIGIN}/mcp`;

type App = Hono<AppEnv>;

/** The cookies a browser would keep for AIdeas' origin. */
export class CookieJar {
  readonly cookies = new Map<string, string>();

  store(response: Response): void {
    for (const header of response.headers.getSetCookie()) {
      const [pair] = header.split(";");
      const index = pair?.indexOf("=") ?? -1;
      if (pair === undefined || index < 1) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value === "" || /max-age=0/i.test(header)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  header(extra?: string): string {
    const parts = [...this.cookies].map(([name, value]) => `${name}=${value}`);
    if (extra !== undefined) parts.push(extra);
    return parts.join("; ");
  }
}

export interface RegisteredClient {
  clientId: string;
  redirectUri: string;
}

/** Dynamic client registration, as Claude Code and most MCP clients do it. */
export async function registerClient(
  app: App,
  env: Env,
  clientName: string,
  redirectUri = "http://localhost:33418/callback",
): Promise<RegisteredClient> {
  const response = await app.request(
    "/oauth/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    },
    env,
  );
  if (response.status !== 201) {
    throw new Error(`Registration answered ${response.status}: ${await response.text()}`);
  }
  const body = (await response.json()) as { client_id: string };
  return { clientId: body.client_id, redirectUri };
}

export interface PendingAuthorization {
  url: string;
  state: string;
  verifier: string;
  client: RegisteredClient;
}

/** An authorization request with PKCE S256, for the resource /mcp. */
export async function authorizationRequest(
  client: RegisteredClient,
  scope = "ideas:read ideas:write",
): Promise<PendingAuthorization> {
  const verifier = randomToken(48);
  const state = randomToken(16);
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    scope,
    state,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  return { url: `/authorize?${query}`, state, verifier, client };
}

/** Reads the handle from the authorization page's form. */
export function consentHandle(html: string): string {
  const match = /name="handle" value="([^"]+)"/.exec(html);
  if (match?.[1] === undefined) {
    throw new Error("The authorization page has no handle.");
  }
  return match[1];
}

/** Posts the authorization page's form with a decision, from AIdeas' own origin. */
export async function decide(
  app: App,
  env: Env,
  jar: CookieJar,
  handle: string,
  decision: "agentid" | "person" | "deny",
  extraCookie?: string,
): Promise<Response> {
  const response = await app.request(
    "/authorize",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: ORIGIN,
        Cookie: jar.header(extraCookie),
      },
      body: new URLSearchParams({ handle, decision }).toString(),
    },
    env,
  );
  jar.store(response);
  return response;
}

export interface Tokens {
  access_token: string;
  refresh_token: string;
  scope: string;
}

/** Exchanges the code in the client's redirect for tokens (public client, PKCE). */
export async function exchangeCode(
  app: App,
  env: Env,
  pending: PendingAuthorization,
  location: string,
): Promise<Tokens> {
  const redirect = new URL(location);
  if (redirect.searchParams.get("state") !== pending.state) {
    throw new Error(`The redirect lost the state: ${location}`);
  }
  const code = redirect.searchParams.get("code");
  if (code === null) {
    throw new Error(`The redirect carries no code: ${location}`);
  }
  const response = await app.request(
    "/oauth/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: pending.client.redirectUri,
        client_id: pending.client.clientId,
        code_verifier: pending.verifier,
        resource: RESOURCE,
      }).toString(),
    },
    env,
  );
  if (response.status !== 200) {
    throw new Error(`The token endpoint answered ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as Tokens;
}

/** Refreshes tokens; returns the token endpoint's response. */
export function refresh(
  app: App,
  env: Env,
  client: RegisteredClient,
  refreshToken: string,
): Promise<Response> {
  return Promise.resolve(
    app.request(
      "/oauth/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: client.clientId,
        }).toString(),
      },
      env,
    ),
  );
}

let requestId = 0;

/** Sends one JSON-RPC request to /mcp as a 2025-11-25 client (stateless Streamable HTTP). */
export async function mcpRequest(
  app: App,
  env: Env,
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2025-11-25",
  };
  if (token !== null) headers["Authorization"] = `Bearer ${token}`;
  requestId += 1;
  return app.request(
    "/mcp",
    {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
    },
    env,
  );
}

/** The JSON-RPC message in a response, whether it came as JSON or as one SSE event. */
export async function rpcResult(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (response.status !== 200) {
    throw new Error(`/mcp answered ${response.status}: ${text}`);
  }
  const type = response.headers.get("content-type") ?? "";
  const json = type.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("")
    : text;
  return JSON.parse(json) as Record<string, unknown>;
}

export interface ToolOutcome {
  isError: boolean;
  value: unknown;
}

/** Calls a tool and parses its JSON text content. */
export async function callTool(
  app: App,
  env: Env,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolOutcome> {
  const message = await rpcResult(
    await mcpRequest(app, env, token, "tools/call", { name, arguments: args }),
  );
  if (message["error"] !== undefined) {
    throw new Error(`tools/call ${name} failed: ${JSON.stringify(message["error"])}`);
  }
  const result = message["result"] as {
    content: { type: string; text: string }[];
    isError?: boolean;
  };
  const text = result.content[0]?.text ?? "null";
  return { isError: result.isError === true, value: JSON.parse(text) };
}
