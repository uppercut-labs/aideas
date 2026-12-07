import { applySecurityHeaders, buildCsp } from "@uppercut-labs/security-headers";
import { Hono } from "hono";
import { registerAgentLogin } from "./agent-login.ts";
import { registerAgentSite } from "./agent-site.ts";
import { AGENTID_ISSUER } from "./agentid.ts";
import { registerAgents } from "./agents.ts";
import { requireCaller } from "./callers.ts";
import { BASE_CSP, SITE_PAGE_CSP } from "./csp.ts";
import type { AppEnv } from "./env.ts";
import { ApiError, NO_SUCH_ENDPOINT } from "./errors.ts";
import { registerIdeas } from "./ideas-routes.ts";
import { finishAgentIdAuthorization, registerMcp } from "./mcp-oauth.ts";
import { notFoundPage } from "./not-found.ts";
import { createOidcClient } from "./oidc.ts";
import { neonPersonAuth, type PersonAuth, registerPersonAuth } from "./person-auth.ts";
import { RateLimitedError } from "./rate-limit.ts";
import { VERSION } from "./version.ts";
import { registerWebApp } from "./web-app.ts";

const CSP = buildCsp(BASE_CSP);

/** What the app reaches outside itself. Tests pass a fake AgentID and a fixed clock. */
export interface AppDeps {
  /** Used for AgentID discovery, keys and the token endpoint. Default: the global fetch. */
  fetch?: typeof fetch;
  now?: () => Date;
  /** People's sign-in (Neon Auth). Default: the real one; tests pass a fake. */
  personAuth?: PersonAuth;
}

/**
 * Builds the Hono app. Routes are added here; tests call `createApp()` and may add
 * their own routes before sending requests with `app.request(...)`.
 */
export function createApp(deps: AppDeps = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const now = deps.now ?? (() => new Date());
  const personAuth = deps.personAuth ?? neonPersonAuth;
  // One client per app, so discovery and keys are cached for the isolate's lifetime.
  const oidc = createOidcClient({
    issuer: AGENTID_ISSUER,
    fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
  });

  app.use(async (c, next) => {
    await next();
    c.res = applySecurityHeaders(c.res, {
      csp: CSP,
      hsts: { maxAgeSeconds: 31_536_000 },
    });
  });

  app.get("/health", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, version: VERSION });
  });

  registerAgentSite(app);

  const mcp = { oidc, now, personAuth };
  registerAgentLogin(app, {
    oidc,
    now,
    otherCallback: (c) => finishAgentIdAuthorization(c, mcp),
  });
  registerMcp(app, mcp);
  registerPersonAuth(app, { personAuth });
  registerWebApp(app, { personAuth });
  registerIdeas(app, { now, personAuth });
  registerAgents(app, { now, personAuth });

  // SPEC section 6: the owner email, and the calling agent with its key's expiry and client label
  // (ADR-015); for a person
  // signed in on the web, the owner email and the person's email.
  app.get("/api/me", requireCaller({ now, personAuth }), (c) => {
    const caller = c.get("caller");
    c.header("Cache-Control", "no-store");
    if (caller.kind === "person") {
      return c.json({
        owner: { email: caller.owner.email },
        person: { email: caller.person.email },
      });
    }
    return c.json({
      owner: { email: caller.owner.email },
      agent: caller.agent,
      key: {
        id: caller.key.id,
        scopes: caller.key.scopes,
        expires_at: caller.key.expiresAt.toISOString(),
        client: caller.key.client,
      },
    });
  });

  // Unknown API paths answer in the JSON error shape; anything else is a static file.
  app.notFound((c) => {
    if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
      return c.json(new ApiError(404, "not_found", NO_SUCH_ENDPOINT).toBody(), 404);
    }
    const method = c.req.method;
    return c.env.ASSETS.fetch(c.req.raw).then((asset) => {
      if (asset.status !== 404 || (method !== "GET" && method !== "HEAD")) {
        return asset;
      }
      // Nothing is there: answer with the site's own 404 page instead of an empty body.
      return c.html(notFoundPage(), 404, {
        "Cache-Control": "no-store",
        "Content-Security-Policy": SITE_PAGE_CSP,
      });
    });
  });

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      if (err instanceof RateLimitedError) {
        c.header("Retry-After", String(err.retryAfterSeconds));
      }
      if (err.status === 401) {
        c.header("WWW-Authenticate", 'Bearer realm="aideas"');
      }
      return c.json(err.toBody(), err.status);
    }
    // Shows in `npm run logs` (wrangler tail). Never log secrets or request bodies.
    console.error(
      JSON.stringify({
        event: "unhandled_error",
        method: c.req.method,
        path: c.req.path,
        message: err.message,
      }),
    );
    return c.json(
      new ApiError(500, "internal_error", "Something went wrong on our side.").toBody(),
      500,
    );
  });

  return app;
}
