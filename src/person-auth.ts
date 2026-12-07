/**
 * People sign in with Neon Auth (Managed Better Auth) by a link sent to their email (ADR-002,
 * ADR-008). The browser only talks to AIdeas: `/api/auth/*` passes an allowlist of Neon Auth
 * endpoints through `@neon/auth`'s server toolkit, so Neon's session cookies are first-party
 * cookies on AIdeas' own origin (Secure, HttpOnly, SameSite=Lax, no Domain).
 *
 *   POST /api/auth/sign-in/magic-link   { email, next? } -> sends the link (Origin-checked,
 *                                       rate-limited); `next` may only be the MCP connector's
 *                                       authorization page, so the link brings the person back to it
 *   GET  /api/auth/get-session          the current session, or null
 *   POST /api/auth/sign-out             ends the session (Origin-checked)
 *
 * The link in the email goes to Neon Auth, which sends the browser to
 * /ideas?neon_auth_session_verifier=...; the page gate (web-app.ts) exchanges that one-time
 * verifier for a session cookie and redirects to the clean URL. A sign-in link's verifier needs
 * no cookie from the browser that asked for it, so the link works on any device.
 *
 * Everything that talks to Neon sits behind the `PersonAuth` interface, so tests swap in a fake.
 */
import { handleAuthProxyRequest, parseSessionData, processAuthMiddleware } from "@neon/auth/server";
import { BodyError, readBodyJson } from "@uppercut-labs/read-body-with-size-limit";
import type { Context, Hono } from "hono";
import { base64url, deriveKeyBytes } from "./crypto.ts";
import type { AppEnv, Env } from "./env.ts";
import { ApiError, NO_SUCH_ENDPOINT } from "./errors.ts";
import { clientAddress, enforceLimit, MAGIC_LINK_POLICY } from "./rate-limit.ts";

/** Where people sign in, and where a sign-in link lands. */
export const SIGN_IN_PATH = "/sign-in";
export const AFTER_SIGN_IN_PATH = "/ideas";

/** The one-time code Neon Auth adds to the landing URL after a sign-in link is opened. */
export const VERIFIER_PARAM = "neon_auth_session_verifier";

/** Where a sign-in link that didn't work ends up; the sign-in page explains it. */
export const LINK_FAILED_PATH = `${SIGN_IN_PATH}?link=failed`;

/** Every Neon Auth cookie starts with this; a request without one has no session. */
const NEON_AUTH_COOKIE_PREFIX = "__Secure-neon-auth";

/** The only Neon Auth endpoints AIdeas exposes, by method. Everything else is 404. */
const PROXIED: Record<string, "GET" | "POST"> = {
  "sign-in/magic-link": "POST",
  "get-session": "GET",
  "sign-out": "POST",
};

/** Longest email address accepted (RFC 5321's path limit). */
const EMAIL_MAX = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A Neon Auth user, as far as AIdeas needs one. */
export interface PersonSession {
  userId: string;
  email: string;
  emailVerified: boolean;
}

export interface SessionLookup {
  session: PersonSession | null;
  /** Set-Cookie values to send back (a refreshed session cache cookie, for example). */
  cookies: string[];
}

export type GateResult =
  | { action: "allow"; cookies: string[] }
  | { action: "redirect"; location: string; cookies: string[] };

/** What the app needs from Neon Auth. `neonPersonAuth` is the real one. */
export interface PersonAuth {
  /** Reads the person's session from the request's cookies. */
  getSession(request: Request, env: Env): Promise<SessionLookup>;
  /** Passes one allowlisted request through to Neon Auth. */
  proxy(request: Request, env: Env, path: string): Promise<Response>;
  /** For a signed-in page: finish a sign-in link, let a session through, or send to sign-in. */
  gate(request: Request, env: Env): Promise<GateResult>;
}

function hasAuthCookie(request: Request): boolean {
  return (request.headers.get("cookie") ?? "").includes(NEON_AUTH_COOKIE_PREFIX);
}

interface NeonConfig {
  baseUrl: string;
  cookieSecret: string;
  sameSite: "lax";
}

async function neonConfig(env: Env): Promise<NeonConfig> {
  const baseUrl = env.NEON_AUTH_BASE_URL;
  if (baseUrl === undefined || baseUrl === "") {
    throw new ApiError(
      500,
      "internal_error",
      "NEON_AUTH_BASE_URL is not set for this environment. See AGENTS.md, 'Secrets and environments'.",
    );
  }
  // The toolkit signs its session cache cookie with this (HMAC-SHA256, 32+ characters).
  const cookieSecret = base64url(await deriveKeyBytes(env, "aideas neon-auth session cookie v1"));
  return { baseUrl: baseUrl.replace(/\/+$/, ""), cookieSecret, sameSite: "lax" };
}

/** Neon Auth through `@neon/auth/server`, which calls Neon with the global fetch. */
export const neonPersonAuth: PersonAuth = {
  async getSession(request, env) {
    if (!hasAuthCookie(request)) {
      return { session: null, cookies: [] };
    }
    const config = await neonConfig(env);
    const origin = new URL(request.url).origin;
    const response = await handleAuthProxyRequest({
      request: new Request(`${origin}/api/auth/get-session`, {
        method: "GET",
        headers: { cookie: request.headers.get("cookie") ?? "", origin },
      }),
      path: "get-session",
      ...config,
    });
    const cookies = response.headers.getSetCookie();
    if (!response.ok) {
      return { session: null, cookies };
    }
    const { user } = parseSessionData(await response.json());
    if (user === null || typeof user.email !== "string" || user.email === "") {
      return { session: null, cookies };
    }
    return {
      session: { userId: user.id, email: user.email, emailVerified: user.emailVerified === true },
      cookies,
    };
  },

  async proxy(request, env, path) {
    return handleAuthProxyRequest({ request, path, ...(await neonConfig(env)) });
  },

  async gate(request, env) {
    const config = await neonConfig(env);
    const url = new URL(request.url);
    const verifier = url.searchParams.get(VERIFIER_PARAM);
    if (verifier !== null) {
      // Exchange the verifier alone (no cookies, no cached session), so a link opened while
      // another session is present signs in the link's owner.
      const exchange = new URL(`${url.origin}/api/auth/get-session`);
      exchange.searchParams.set(VERIFIER_PARAM, verifier);
      exchange.searchParams.set("disableCookieCache", "true");
      const response = await handleAuthProxyRequest({
        request: new Request(exchange, { headers: { origin: url.origin } }),
        path: "get-session",
        ...config,
      });
      const data: unknown = response.ok ? await response.json() : null;
      const signedIn =
        typeof data === "object" && data !== null && "session" in data && data.session !== null;
      if (!signedIn) {
        return { action: "redirect", location: LINK_FAILED_PATH, cookies: [] };
      }
      url.searchParams.delete(VERIFIER_PARAM);
      return {
        action: "redirect",
        location: `${url.pathname}${url.search}`,
        cookies: response.headers.getSetCookie(),
      };
    }
    const result = await processAuthMiddleware({
      request,
      pathname: new URL(request.url).pathname,
      skipRoutes: [SIGN_IN_PATH],
      loginUrl: SIGN_IN_PATH,
      ...config,
    });
    if (result.action === "allow") {
      return { action: "allow", cookies: result.cookies ?? [] };
    }
    const target = result.redirectUrl;
    return {
      action: "redirect",
      location: `${target.pathname}${target.search}`,
      cookies: result.cookies ?? [],
    };
  },
};

/**
 * State-changing requests made with a session cookie must come from AIdeas' own pages
 * (SPEC section 8). Agent keys are sent deliberately, so they need no Origin.
 */
export function checkOrigin(c: Context<AppEnv>): void {
  const expected = new URL(c.req.url).origin;
  if (c.req.header("Origin") !== expected) {
    throw new ApiError(403, "forbidden", "This request must come from an AIdeas page.");
  }
}

/** Lowercased and trimmed, like an agent's owner email, so both select the same Owner. */
export function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") {
    throw new ApiError(400, "invalid_field", "email must be a string.", "email");
  }
  const email = value.trim().toLowerCase();
  if (email.length > EMAIL_MAX || !EMAIL_PATTERN.test(email)) {
    throw new ApiError(
      400,
      "invalid_field",
      "Enter an email address like you@example.com.",
      "email",
    );
  }
  return email;
}

/** The one page besides the web app a sign-in link may land on: the MCP authorization page. */
const RETURN_PATH = "/authorize";

/**
 * Checks `next` from the sign-in form: absent gives the default landing page; otherwise it must be
 * a path on this origin to the MCP authorization page, so a sign-in link can't be pointed anywhere
 * else (no open redirect, SPEC section 8). Returns the path and query to land on.
 */
export function parseReturnPath(value: unknown, origin: string): string {
  if (value === undefined || value === null) {
    return AFTER_SIGN_IN_PATH;
  }
  if (typeof value === "string" && value.startsWith(`${RETURN_PATH}?`) && value.length <= 4096) {
    const url = new URL(value, origin);
    if (url.origin === origin && url.pathname === RETURN_PATH) {
      url.searchParams.delete(VERIFIER_PARAM);
      return `${url.pathname}${url.search}`;
    }
  }
  throw new ApiError(
    400,
    "invalid_field",
    "next must be the AIdeas authorization page this sign-in started from.",
    "next",
  );
}

async function readSignIn(request: Request): Promise<{ email: string; next: string }> {
  let body: unknown;
  try {
    body = await readBodyJson(request, { maxBytes: 8192, allowMissing: false });
  } catch (error) {
    if (error instanceof BodyError) {
      throw new ApiError(
        error.status,
        "invalid_field",
        'Send a JSON body: { "email": "..." }.',
        "body",
      );
    }
    throw error;
  }
  const record = typeof body === "object" && body !== null ? body : {};
  const email = normalizeEmail("email" in record ? record.email : undefined);
  const next = parseReturnPath(
    "next" in record ? record.next : undefined,
    new URL(request.url).origin,
  );
  return { email, next };
}

/**
 * The sign-in link request, rebuilt so the client only chooses the email and, for the MCP
 * authorization page, `next`: where the link lands is always this origin's own pages (no open
 * redirect, SPEC section 8).
 */
function magicLinkRequest(original: Request, email: string, next: string): Request {
  const origin = new URL(original.url).origin;
  const headers = new Headers(original.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Request(original.url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      email,
      callbackURL: `${origin}${next}`,
      newUserCallbackURL: `${origin}${next}`,
      errorCallbackURL: `${origin}${SIGN_IN_PATH}`,
    }),
  });
}

export function registerPersonAuth(app: Hono<AppEnv>, deps: { personAuth: PersonAuth }): void {
  app.on(["GET", "POST"], "/api/auth/*", async (c) => {
    const path = c.req.path.slice("/api/auth/".length);
    if (PROXIED[path] !== c.req.method) {
      throw new ApiError(404, "not_found", NO_SUCH_ENDPOINT);
    }
    let request = c.req.raw;
    if (c.req.method === "POST") {
      checkOrigin(c);
    }
    if (path === "sign-in/magic-link") {
      const { email, next } = await readSignIn(c.req.raw);
      await enforceLimit(c.env, "magic-link-ip", clientAddress(c.req.raw), MAGIC_LINK_POLICY);
      await enforceLimit(c.env, "magic-link-email", email, MAGIC_LINK_POLICY);
      request = magicLinkRequest(c.req.raw, email, next);
    }
    const response = await deps.personAuth.proxy(request, c.env, path);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  });
}
