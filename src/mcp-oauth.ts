/**
 * The MCP connector (SPEC rule 5, ADR-007, AID-005). AIdeas is its own OAuth 2.1 authorization
 * server for MCP clients, on `@cloudflare/workers-oauth-provider` with clients, grants and tokens
 * in KV (OAUTH_KV), and `/mcp` is the protected resource:
 *
 *   GET  /.well-known/oauth-protected-resource/mcp   RFC 9728 metadata for /mcp
 *   GET  /.well-known/oauth-authorization-server     RFC 8414 metadata
 *   POST /oauth/register                             dynamic client registration (RFC 7591)
 *   POST /oauth/token                                code exchange, refresh, revocation
 *   GET  /authorize                                  the branded authorization page
 *   POST /authorize                                  Continue with AgentID, Sign in as yourself, Deny
 *   GET  /auth/agentid/callback                      AgentID's answer (shared with agent login)
 *   ALL  /mcp                                        Streamable HTTP, behind a bearer token
 *
 * Client ID Metadata Documents are accepted too (an https client ID). The issuer is the origin
 * the request came to (production, a preview, or localhost), so each origin has its own
 * authorization server and resource; tokens from one don't work on another.
 *
 * "Continue with AgentID" applies SPEC rule 1 and labels the grant with the client label made
 * from the MCP client's registered name (ADR-015); "Sign in as yourself" uses the person's Neon
 * Auth session. Both resolve to an owner, and the grant records the actor (mcp-grants.ts). Every
 * MCP request rechecks the grant, so a cut-off agent or a revoked grant gets 401 at once.
 */
import {
  AuthorizationError,
  type AuthRequest,
  authorizationErrorRedirect,
  CimdFetchError,
  OAuthAuthorizationServer,
  OAuthError,
  type OAuthHelpers,
  OAuthResourceServer,
} from "@cloudflare/workers-oauth-provider";
import { BodyError, readBodyText } from "@uppercut-labs/read-body-with-size-limit";
import type { Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { agentIdCallbackUrl, agentIdClient, linkAgent } from "./agent-login.ts";
import { AGENTID_ISSUER, AGENTID_SCOPES, type AgentIdentity, agentFromClaims } from "./agentid.ts";
import { linkPerson } from "./callers.ts";
import { clientLabelFromName } from "./client-label.ts";
import { pkceChallenge, randomToken } from "./crypto.ts";
import { sql } from "./db.ts";
import type { AppEnv, Env } from "./env.ts";
import { ApiError } from "./errors.ts";
import { KEY_SCOPES, type KeyScope } from "./keys.ts";
import {
  checkGrant,
  discardGrant,
  GRANT_LIFETIME_SECONDS,
  GRANT_REFUSALS,
  type GrantActor,
  type GrantSubject,
  insertGrant,
  type NewGrant,
  onlyKnownScopes,
  replaceOlderGrants,
  touchGrant,
} from "./mcp-grants.ts";
import { consentCsp, consentErrorPage, consentPage } from "./mcp-pages.ts";
import { serveMcp } from "./mcp-tools.ts";
import { type OidcClient, OidcError } from "./oidc.ts";
import { type PersonAuth, SIGN_IN_PATH, VERIFIER_PARAM } from "./person-auth.ts";
import { API_KEY_POLICY, enforceLimit, RateLimitedError } from "./rate-limit.ts";

export const MCP_PATH = "/mcp";
export const AUTHORIZE_PATH = "/authorize";
export const TOKEN_PATH = "/oauth/token";
export const REGISTER_PATH = "/oauth/register";
export const PROTECTED_RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`;
export const AUTHORIZATION_SERVER_METADATA_PATH = "/.well-known/oauth-authorization-server";

/** What a grant can do: the agent key scopes (SPEC rule 4). */
export const MCP_SCOPES: readonly KeyScope[] = KEY_SCOPES;

/** The longest authorization form accepted. */
const FORM_MAX_BYTES = 4096;

export interface McpDeps {
  oidc: OidcClient;
  now: () => Date;
  personAuth: PersonAuth;
}

/** What `beginUpstream` keeps for the AgentID callback (encrypted by the library). */
interface UpstreamData {
  verifier: string;
  nonce: string;
  client: string;
  clientName: string;
}

function isUpstreamData(value: unknown): value is UpstreamData {
  return (
    typeof value === "object" &&
    value !== null &&
    "verifier" in value &&
    typeof value.verifier === "string" &&
    "nonce" in value &&
    typeof value.nonce === "string" &&
    "client" in value &&
    typeof value.client === "string" &&
    "clientName" in value &&
    typeof value.clientName === "string"
  );
}

/** The props stored with each OAuth grant: the ID of its row in `mcp_grants`. */
interface GrantProps {
  grantId: string;
}

function grantIdOf(props: unknown): string {
  return typeof props === "object" &&
    props !== null &&
    "grantId" in props &&
    typeof props.grantId === "string"
    ? props.grantId
    : "";
}

// --- One authorization server and one resource per origin -----------------------------------

interface Servers {
  authorization: Map<string, OAuthAuthorizationServer<Env>>;
  resource: Map<string, OAuthResourceServer<Env, GrantActor>>;
}

/** Each app (createApp) keeps its own servers, built on first use per origin. */
const serversByApp = new WeakMap<McpDeps, Servers>();

function serversOf(deps: McpDeps): Servers {
  let servers = serversByApp.get(deps);
  if (servers === undefined) {
    servers = { authorization: new Map(), resource: new Map() };
    serversByApp.set(deps, servers);
  }
  return servers;
}

/** An OAuth error for the token endpoint or a bearer challenge, logged as one JSON line. */
function logOAuthError(error: { code: string; status: number; internal: unknown }): void {
  if (error.status >= 500) {
    console.error(JSON.stringify({ event: "oauth_error", code: error.code, status: error.status }));
  }
}

/** The authorization server whose issuer is `origin`. */
export function authorizationServer(origin: string, deps: McpDeps): OAuthAuthorizationServer<Env> {
  const servers = serversOf(deps);
  let server = servers.authorization.get(origin);
  if (server === undefined) {
    server = new OAuthAuthorizationServer<Env>({
      issuer: origin,
      resources: [`${origin}${MCP_PATH}`],
      authorizeEndpoint: AUTHORIZE_PATH,
      tokenEndpoint: TOKEN_PATH,
      clientRegistrationEndpoint: REGISTER_PATH,
      scopesSupported: [...MCP_SCOPES],
      clientIdMetadataDocumentEnabled: true,
      refreshTokenTTL: GRANT_LIFETIME_SECONDS,
      // A token is only issued or refreshed for a grant that still works: a cut-off agent or a
      // revoked grant ends here with invalid_grant, and the library revokes the grant in KV.
      tokenExchangeCallback: async ({ props, env }) => {
        const check = await checkGrant(sql(env), grantIdOf(props), deps.now());
        if (!check.ok) {
          throw new OAuthError("invalid_grant", { description: GRANT_REFUSALS[check.reason] });
        }
      },
      onError: logOAuthError,
    });
    servers.authorization.set(origin, server);
  }
  return server;
}

function resourceServer(origin: string, deps: McpDeps): OAuthResourceServer<Env, GrantActor> {
  const servers = serversOf(deps);
  let server = servers.resource.get(origin);
  if (server === undefined) {
    const issuer = authorizationServer(origin, deps);
    server = new OAuthResourceServer<Env, GrantActor>({
      resourceMetadata: {
        resource: `${origin}${MCP_PATH}`,
        authorization_servers: [origin],
        bearer_methods_supported: ["header"],
        resource_name: "AIdeas",
      },
      requiredScopes: [...MCP_SCOPES],
      // SPEC section 8: AgentID has no revocation webhook, so every request rechecks the grant
      // and its agent's cut_off_at, as agent keys do.
      validateToken: (env) => async (resource, token) => {
        const validated = await issuer.validateToken<GrantProps>(resource, token, env);
        if (validated === null) {
          return null;
        }
        const check = await checkGrant(sql(env), grantIdOf(validated.props), deps.now());
        if (!check.ok) {
          throw new OAuthError("invalid_token", {
            description: GRANT_REFUSALS[check.reason],
            statusCode: 401,
          });
        }
        await touchGrant(sql(env), check.actor);
        return { ...validated, props: check.actor };
      },
      handler: {
        async fetch(request, env, ctx) {
          try {
            // SPEC rule 9: the same 120 requests a minute as an agent key, per grant.
            await enforceLimit(env, "mcp-grant", ctx.props.grantId, API_KEY_POLICY);
          } catch (error) {
            if (error instanceof RateLimitedError) {
              return Response.json(error.toBody(), {
                status: 429,
                headers: { "Retry-After": String(error.retryAfterSeconds) },
              });
            }
            throw error;
          }
          return serveMcp(request, env, ctx.props, ctx.auth.scope);
        },
      },
    });
    servers.resource.set(origin, server);
  }
  return server;
}

/** The origin AIdeas was reached on: the issuer and resource for this request. */
function originOf(c: Context<AppEnv>): string {
  return new URL(c.req.url).origin;
}

/** Workers' ExecutionContext as the OAuth library types it (Hono types it more narrowly). */
function isWorkersContext(value: object): value is ExecutionContext {
  return "waitUntil" in value && "passThroughOnException" in value;
}

/**
 * The request's ExecutionContext. Hono has none outside Workers (unit and integration tests);
 * the library only uses it to wait for work after the response, so that work then runs inline.
 */
function executionContext(c: Context<AppEnv>): ExecutionContext {
  let ctx: object;
  try {
    ctx = c.executionCtx;
  } catch {
    // Not running on Workers: nothing outlives the response, so waitUntil just lets it run.
    ctx = {
      waitUntil: (promise: Promise<unknown>) => {
        promise.catch((error: unknown) => {
          console.error(JSON.stringify({ event: "wait_until_failed", message: String(error) }));
        });
      },
      passThroughOnException: () => {},
      props: {},
    };
  }
  if (!isWorkersContext(ctx)) {
    throw new Error("The request has no usable ExecutionContext.");
  }
  return ctx;
}

function oauthApi(c: Context<AppEnv>, deps: McpDeps): OAuthHelpers {
  return authorizationServer(originOf(c), deps).getOAuthApi(c.env);
}

// --- Pages and redirects ------------------------------------------------------------------

function html(body: string, status: ContentfulStatusCode, headers: Headers): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(body, { status, headers });
}

function errorPage(status: ContentfulStatusCode, heading: string, text: string, code: string) {
  return html(
    consentErrorPage(
      heading,
      [text, "Go back to the app you were connecting and start again."],
      code,
    ),
    status,
    new Headers(),
  );
}

/** Renders an authorization failure the way the library's consent guide says (never an open redirect). */
function authorizationFailure(error: unknown): Response {
  if (error instanceof AuthorizationError && error.redirectTo !== undefined) {
    return new Response(null, {
      status: 302,
      headers: { Location: error.redirectTo, "Cache-Control": "no-store" },
    });
  }
  if (error instanceof AuthorizationError) {
    return errorPage(400, "This connection request can't be used", error.description, error.code);
  }
  if (error instanceof CimdFetchError) {
    return errorPage(
      400,
      "This app couldn't be checked",
      "AIdeas couldn't read the app's published client information, so it can't connect.",
      "invalid_client",
    );
  }
  throw error;
}

function redirect(location: string, headers: Headers): Response {
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers });
}

/** The scopes to grant: the ones the client asked for that AIdeas has, or all of them. */
function grantedScopes(requested: readonly string[]): KeyScope[] {
  const scopes = onlyKnownScopes(requested);
  return scopes.length === 0 ? [...MCP_SCOPES] : scopes;
}

/** The authorization URL (path and query) without a sign-in verifier, for links back here. */
function authorizePathOf(url: URL): string {
  const clean = new URL(url);
  clean.searchParams.delete(VERIFIER_PARAM);
  return `${clean.pathname}${clean.search}`;
}

// --- Completing an authorization ----------------------------------------------------------

/**
 * Stores the grant: its row first (so its ID can be the grant's props), then the OAuth grant and
 * code. Once both exist, the same agent's or person's older grant with the same label is revoked
 * (ADR-015). Returns where to send the browser: the client's redirect URI with the code.
 */
async function completeGrant(
  env: Env,
  oauth: OAuthHelpers,
  request: AuthRequest,
  grant: NewGrant,
): Promise<string> {
  const query = sql(env);
  const id = await insertGrant(query, grant);
  let redirectTo: string;
  try {
    ({ redirectTo } = await oauth.completeAuthorization({
      request,
      // One library "user" per grant row, so each row maps to exactly one OAuth grant.
      userId: id,
      metadata: { client: grant.client },
      scope: grant.scopes,
      props: { grantId: id } satisfies GrantProps,
      // Replacement follows ADR-015 (same agent and label), done below, not per OAuth client.
      revokeExistingGrants: false,
    }));
  } catch (error) {
    await discardGrant(query, id);
    throw error;
  }
  await replaceOlderGrants(query, id, grant);
  return redirectTo;
}

/** How the MCP client's name is shown and labelled. */
async function clientIdentity(
  oauth: OAuthHelpers,
  request: AuthRequest,
): Promise<{ name: string; label: string }> {
  const client = await oauth.lookupClient(request.clientId);
  const registered = client?.clientName?.trim();
  return {
    name: registered !== undefined && registered !== "" ? registered : request.clientId,
    label: clientLabelFromName(registered),
  };
}

/**
 * The AgentID branch's callback (from agent-login.ts, when the `state` isn't an agent login's):
 * recovers the approved authorization, checks the ID token (SPEC rule 2) and the agent (rule 1),
 * refuses a cut-off agent, and completes the grant for the agent with the client's label.
 */
export async function finishAgentIdAuthorization(
  c: Context<AppEnv>,
  deps: McpDeps,
): Promise<Response> {
  const oauth = oauthApi(c, deps);
  let resumed: Awaited<ReturnType<OAuthHelpers["finishUpstream"]>>;
  try {
    resumed = await oauth.finishUpstream(c.req.raw);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return errorPage(
        400,
        "Sign-in failed",
        "This sign-in doesn't match an open request in this browser, or it is more than 10 minutes old.",
        "sign_in_failed",
      );
    }
    throw error;
  }
  const { request, data, headers } = resumed;
  const deny = (description: string) =>
    redirect(authorizationErrorRedirect(request, "access_denied", description), headers);
  if (!isUpstreamData(data)) {
    throw new Error("The saved AgentID sign-in data is malformed.");
  }
  const code = c.req.query("code");
  if (c.req.query("error") !== undefined || code === undefined || code === "") {
    return deny("AgentID did not complete the sign-in, or it was cancelled.");
  }
  const issuer = c.req.query("iss");
  if (issuer !== undefined && issuer !== AGENTID_ISSUER) {
    return deny("The sign-in came back from an unexpected issuer.");
  }

  const client = agentIdClient(c.env);
  let agent: AgentIdentity;
  try {
    const tokens = await deps.oidc.exchangeCode({
      clientId: client.id,
      clientSecret: client.secret,
      code,
      redirectUri: agentIdCallbackUrl(c),
      codeVerifier: data.verifier,
    });
    const claims = await deps.oidc.verifyIdToken(tokens.idToken, {
      audience: client.id,
      nonce: data.nonce,
      now: deps.now(),
    });
    agent = agentFromClaims(claims);
  } catch (error) {
    if (error instanceof OidcError) {
      console.warn(
        JSON.stringify({
          event: "mcp_agentid_failed",
          reason: error.reason,
          message: error.message,
        }),
      );
      return deny("The AgentID sign-in did not complete. Try connecting again.");
    }
    if (error instanceof ApiError && error.code === "owner_email_missing") {
      return deny(`owner_email_missing: ${error.message}`);
    }
    throw error;
  }

  const query = sql(c.env);
  const cutOff = await linkAgent(c.env, agent);
  if (cutOff !== null) {
    return deny("agent_cut_off: this agent was cut off by its owner, so AIdeas won't connect it.");
  }
  const owner = (await query`select owner_id from agents where sub = ${agent.sub}`) as {
    owner_id: string;
  }[];
  const ownerId = owner[0]?.owner_id;
  if (ownerId === undefined) {
    throw new Error("The agent just linked has no owner.");
  }
  const subject: GrantSubject = { kind: "agent", ownerId, agentSub: agent.sub };
  const redirectTo = await completeGrant(c.env, oauth, request, {
    subject,
    client: data.client,
    oauthClientId: request.clientId,
    oauthClientName: data.clientName,
    scopes: grantedScopes(request.scope),
  });
  return redirect(redirectTo, headers);
}

// --- Routes ---------------------------------------------------------------------------------

async function readForm(request: Request): Promise<URLSearchParams> {
  try {
    return new URLSearchParams(await readBodyText(request, { maxBytes: FORM_MAX_BYTES }));
  } catch (error) {
    if (error instanceof BodyError) {
      throw new ApiError(
        error.status,
        "invalid_field",
        "The form is too large or unreadable.",
        "body",
      );
    }
    throw error;
  }
}

export function registerMcp(app: Hono<AppEnv>, deps: McpDeps): void {
  // Protocol endpoints owned by the library: metadata, registration, token and revocation.
  const authorizationServerRoute = (c: Context<AppEnv>) =>
    authorizationServer(originOf(c), deps).fetch(c.req.raw, c.env, executionContext(c));
  app.on(["GET", "OPTIONS"], AUTHORIZATION_SERVER_METADATA_PATH, authorizationServerRoute);
  app.on(["POST", "OPTIONS"], TOKEN_PATH, authorizationServerRoute);
  app.on(["POST", "OPTIONS"], REGISTER_PATH, authorizationServerRoute);

  // The protected resource: its metadata and /mcp itself.
  const resourceRoute = (c: Context<AppEnv>) =>
    resourceServer(originOf(c), deps).fetch(c.req.raw, c.env, executionContext(c));
  app.on(["GET", "OPTIONS"], PROTECTED_RESOURCE_METADATA_PATH, resourceRoute);
  app.all(MCP_PATH, resourceRoute);

  app.get(AUTHORIZE_PATH, async (c) => {
    const url = new URL(c.req.url);
    // A person's sign-in link lands here (Sign in as yourself): finish it, then show the page
    // again without the one-time verifier.
    if (url.searchParams.has(VERIFIER_PARAM)) {
      const gate = await deps.personAuth.gate(c.req.raw, c.env);
      const headers = new Headers();
      for (const cookie of gate.cookies) {
        headers.append("Set-Cookie", cookie);
      }
      const back = gate.action === "redirect" && gate.location.startsWith(AUTHORIZE_PATH);
      return redirect(
        back ? authorizePathOf(new URL(gate.location, url)) : authorizePathOf(url),
        headers,
      );
    }
    const oauth = oauthApi(c, deps);
    let request: AuthRequest;
    try {
      request = await oauth.parseAuthRequest(c.req.raw);
    } catch (error) {
      return authorizationFailure(error);
    }
    const details = await oauth.describeConsent(request);
    const { label } = await clientIdentity(oauth, request);
    const { session, cookies } = await deps.personAuth.getSession(c.req.raw, c.env);
    const consent = await oauth.beginConsent(request);
    const headers = new Headers(consent.headers);
    headers.set("Content-Security-Policy", consentCsp(request.redirectUri));
    // Browsers send "Origin: null" with a form posted from a no-referrer page; same-origin keeps
    // the real Origin on the post back here and still sends no referrer to AgentID or the client.
    headers.set("Referrer-Policy", "same-origin");
    for (const cookie of cookies) {
      headers.append("Set-Cookie", cookie);
    }
    const signIn = new URLSearchParams({ next: authorizePathOf(url), client: details.clientName });
    return html(
      consentPage({
        clientName: details.clientName,
        clientDomain: details.clientDomain,
        clientLabel: label,
        redirectHost: details.redirectHost,
        redirectIsLoopback: details.redirectIsLoopback,
        scopes: grantedScopes(request.scope),
        handle: consent.handle,
        personEmail: session?.emailVerified ? session.email : null,
        signInUrl: `${SIGN_IN_PATH}?${signIn}`,
      }),
      200,
      headers,
    );
  });

  app.post(AUTHORIZE_PATH, async (c) => {
    // The consent handle is bound to this browser by a __Host- cookie; Origin is checked too
    // (SPEC section 8).
    if (c.req.header("Origin") !== originOf(c)) {
      return errorPage(
        403,
        "This request must come from AIdeas",
        "The form was sent from another site.",
        "forbidden",
      );
    }
    const form = await readForm(c.req.raw);
    const handle = form.get("handle") ?? "";
    const decision = form.get("decision");
    const oauth = oauthApi(c, deps);
    try {
      if (decision === "deny") {
        const denied = await oauth.denyConsent(c.req.raw, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      if (decision === "agentid") {
        agentIdClient(c.env);
        const approved = await oauth.approveConsent(c.req.raw, handle);
        const scopes = grantedScopes(approved.request.scope);
        const { name, label } = await clientIdentity(oauth, approved.request);
        const verifier = randomToken(48);
        const nonce = randomToken(32);
        const upstream = await oauth.beginUpstream(
          { ...approved.request, scope: scopes },
          {
            data: { verifier, nonce, client: label, clientName: name } satisfies UpstreamData,
            headers: approved.headers,
          },
        );
        const target = await deps.oidc.authorizationUrl({
          clientId: agentIdClient(c.env).id,
          redirectUri: agentIdCallbackUrl(c),
          scope: AGENTID_SCOPES,
          state: upstream.state,
          nonce,
          codeChallenge: await pkceChallenge(verifier),
        });
        return redirect(target, upstream.headers);
      }
      if (decision === "person") {
        const { session } = await deps.personAuth.getSession(c.req.raw, c.env);
        if (session === null || !session.emailVerified) {
          return errorPage(
            401,
            "Sign in first",
            "You aren't signed in to AIdeas in this browser any more.",
            "unauthorized",
          );
        }
        const person = await linkPerson(c.env, session);
        const approved = await oauth.approveConsent(c.req.raw, handle);
        const { name, label } = await clientIdentity(oauth, approved.request);
        const redirectTo = await completeGrant(c.env, oauth, approved.request, {
          subject: { kind: "person", ownerId: person.owner.id, neonUserId: person.person.id },
          client: label,
          oauthClientId: approved.request.clientId,
          oauthClientName: name,
          scopes: grantedScopes(approved.request.scope),
        });
        return redirect(redirectTo, approved.headers);
      }
    } catch (error) {
      if (error instanceof AuthorizationError) {
        return errorPage(
          400,
          "This page has expired",
          "The connection request was already answered, is more than 10 minutes old, or was opened in another browser.",
          error.code,
        );
      }
      throw error;
    }
    return errorPage(
      400,
      "Choose how to continue",
      "The form didn't say how to continue.",
      "invalid_field",
    );
  });
}
