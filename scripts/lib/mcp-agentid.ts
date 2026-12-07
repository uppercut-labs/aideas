/**
 * Connecting an MCP client to AIdeas through the "Continue with AgentID" branch of its
 * authorization page, headless (ADR-016), for `npm run e2e:mcp` and `npm run e2e:agents`:
 *
 *   1. The official MCP TypeScript client connects to /mcp, gets 401, discovers the protected
 *      resource and authorization server metadata, registers itself dynamically under the client
 *      name, and starts an authorization with PKCE S256.
 *   2. A headless Chromium (with the inbox's kept profile, scripts/lib/signin-browser.ts) opens
 *      the authorization page, checks it names the client, presses
 *      "Continue with AgentID", reads the auth_token from AgentID's waiting page (only on exactly
 *      https://auth.agentid.com) and approves it with `agentmail inboxes authorize` for the inbox.
 *   3. AIdeas' callback sends the browser to the client's loopback redirect URI, where the code is
 *      caught; the client exchanges it and connects again, signed in.
 *
 * Needs AGENTMAIL_API_KEY (App: Connect and App: Share Owner), the `agentmail` CLI on PATH and
 * Playwright's Chromium. Never prints a key, token or secret.
 */
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Client,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import type { Page } from "playwright-core";
import { openSignInPage } from "./signin-browser.ts";

export const AGENTID_ORIGIN = "https://auth.agentid.com";

/** Prints a passed check, or throws naming it. */
export function check(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Check failed: ${message}`);
  }
  console.info(`ok   ${message}`);
}

/** The label AIdeas makes from a registered name (src/client-label.ts, clientLabelFromName). */
export function labelOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return slug === "" ? "unlabeled" : slug;
}

/** Approves a waiting AgentID sign-in for `inbox`; the token goes to the CLI on stdin, not argv. */
export function approveAtAgentId(inbox: string, authToken: string): void {
  const result = spawnSync(
    "agentmail",
    ["inboxes", "authorize", "--inbox-id", inbox, "--json", "-", "--format", "json", "--quiet"],
    {
      input: JSON.stringify({ auth_token: authToken, accept_disclosure: true }),
      encoding: "utf8",
      env: process.env,
    },
  );
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`agentmail inboxes authorize failed (${result.status}): ${result.stderr}`);
  }
}

/** Reads the auth token AgentID's waiting page renders, only while the page is on AgentID. */
export async function readAuthToken(page: Page): Promise<string | undefined> {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (new URL(page.url()).origin === AGENTID_ORIGIN) {
      const match = /"auth_token":"([A-Za-z0-9_-]+)"/.exec(await page.content());
      if (match?.[1] !== undefined) {
        return match[1];
      }
    }
    await page.waitForTimeout(500);
  }
  return undefined;
}

/** A loopback redirect URI that catches one authorization response. */
async function loopbackCallback(): Promise<{
  redirectUrl: string;
  received: Promise<URLSearchParams>;
  close: () => void;
}> {
  let resolve: (params: URLSearchParams) => void = () => {};
  const received = new Promise<URLSearchParams>((done) => {
    resolve = done;
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/plain" }).end("Connected. You can close this.");
    resolve(url.searchParams);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    redirectUrl: `http://127.0.0.1:${port}/callback`,
    received,
    close: () => server.close(),
  };
}

/** Drives AIdeas' authorization page and AgentID in a headless browser. */
async function signInWithAgentId(
  authorizationUrl: URL,
  clientName: string,
  inbox: string,
): Promise<void> {
  const browser = await openSignInPage(inbox);
  try {
    const { page } = browser;
    let limited = "";
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (response.status() === 429 && url.origin === AGENTID_ORIGIN) {
        const after = response.headers()["retry-after"];
        limited = `AgentID answered 429 on ${url.pathname}${after === undefined ? "" : ` (Retry-After ${after} s, until ${new Date(Date.now() + Number(after) * 1000).toISOString()})`}`;
      }
    });
    await page.goto(authorizationUrl.toString());
    const heading = (await page.locator("h1").textContent()) ?? "";
    check(
      heading === `Allow ${clientName} to use AIdeas?`,
      `the authorization page asks "${heading}"`,
    );
    check(
      ((await page.locator("main").textContent()) ?? "").includes(labelOf(clientName)),
      `it shows the client label ${labelOf(clientName)}`,
    );
    await page.getByRole("button", { name: "Continue with AgentID" }).click();
    const atClient = (url: URL) => url.hostname === "127.0.0.1";
    await page.waitForURL((url) => url.origin === AGENTID_ORIGIN || atClient(url), {
      timeout: 30_000,
    });
    if (atClient(new URL(page.url()))) {
      // The kept profile (ADR-018): AgentID remembered this browser's approval.
      console.info("ok   AgentID remembered this browser's approval; no new enrollment");
      return;
    }
    const token = await readAuthToken(page);
    check(token !== undefined, "AgentID's waiting page shows an auth token");
    approveAtAgentId(inbox, token);
    console.info("ok   agentmail inboxes authorize approved the sign-in");
    await page
      .waitForURL((url) => url.hostname === "127.0.0.1", { timeout: 120_000 })
      .catch((error: unknown) => {
        throw new Error(
          limited === ""
            ? `AgentID did not send the approved sign-in back: ${String(error).split("\n")[0]}`
            : `${limited}: it limits new browser sign-ins for an inbox`,
        );
      });
  } finally {
    await browser.close();
  }
}

/** An in-memory OAuth client for one registered name; the authorization URL is kept, not opened. */
function provider(
  clientName: string,
  redirectUrl: string,
): OAuthClientProvider & { pendingAuthorization: URL | undefined } {
  let information: StoredOAuthClientInformation | undefined;
  let tokens: StoredOAuthTokens | undefined;
  let verifier = "";
  let discovery: OAuthDiscoveryState | undefined;
  const metadata: OAuthClientMetadata = {
    client_name: clientName,
    redirect_uris: [redirectUrl],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  return {
    pendingAuthorization: undefined,
    get redirectUrl() {
      return redirectUrl;
    },
    get clientMetadata() {
      return metadata;
    },
    clientInformation: () => information,
    saveClientInformation: (value) => {
      information = value;
    },
    tokens: () => tokens,
    saveTokens: (value) => {
      tokens = value;
    },
    redirectToAuthorization(url) {
      this.pendingAuthorization = url;
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
    // Kept with the verifier so the client can check the callback came from the same server.
    saveDiscoveryState: (state) => {
      discovery = state;
    },
    discoveryState: () => discovery,
  };
}

export const MCP_TOOLS = ["create_idea", "get_idea", "list_changes", "list_ideas", "update_idea"];

export interface ConnectedMcp {
  name: string;
  label: string;
  client: Client;
  /** The current access token, for handing to another MCP client as a Bearer header. Never print. */
  accessToken: () => string;
}

/** Connects one MCP client: 401, discovery, registration, AgentID, code exchange, reconnect. */
export async function connectMcp(options: {
  baseUrl: string;
  inbox: string;
  clientName: string;
}): Promise<ConnectedMcp> {
  const { baseUrl, inbox, clientName } = options;
  console.info(`\n${clientName} through ${inbox} (MCP)`);
  const callback = await loopbackCallback();
  try {
    const auth = provider(clientName, callback.redirectUrl);
    const url = new URL(`${baseUrl}/mcp`);
    const first = new StreamableHTTPClientTransport(url, { authProvider: auth });
    const client = new Client({ name: clientName, version: "1.0.0" });
    let unauthorized = false;
    try {
      await client.connect(first);
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) {
        throw error;
      }
      unauthorized = true;
    }
    check(
      unauthorized && auth.pendingAuthorization !== undefined,
      "the client got 401, discovered AIdeas' metadata, registered and started an authorization",
    );
    const authorizationUrl = auth.pendingAuthorization;
    check(
      authorizationUrl.searchParams.get("code_challenge_method") === "S256",
      "the authorization request uses PKCE S256",
    );
    await signInWithAgentId(authorizationUrl, clientName, inbox);
    const params = await callback.received;
    check(params.get("code") !== null, "AIdeas sent the client an authorization code");
    check(params.get("iss") === baseUrl, `the response names the issuer ${params.get("iss")}`);
    await first.finishAuth(params);
    const transport = new StreamableHTTPClientTransport(url, { authProvider: auth });
    const connected = new Client({ name: clientName, version: "1.0.0" });
    await connected.connect(transport);
    const tools = (await connected.listTools()).tools.map((tool) => tool.name).sort();
    check(
      JSON.stringify(tools) === JSON.stringify(MCP_TOOLS),
      `the client lists the tools ${tools.join(", ")}`,
    );
    return {
      name: clientName,
      label: labelOf(clientName),
      client: connected,
      accessToken: () => {
        const token = auth.tokens();
        if (token === undefined || token instanceof Promise) {
          throw new Error(`No access token held for ${clientName}.`);
        }
        return token.access_token;
      },
    };
  } finally {
    callback.close();
  }
}

type ToolText = { content: { type: string; text?: string }[]; isError?: boolean };

/** Calls one tool and parses its JSON text; a tool error throws, naming the client label. */
export async function callMcpTool(
  connected: Pick<ConnectedMcp, "client" | "label">,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = (await connected.client.callTool({ name, arguments: args })) as ToolText;
  const text = result.content.find((part) => part.type === "text")?.text ?? "null";
  if (result.isError === true) {
    throw new Error(`${name} failed for ${connected.label}: ${text}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}
