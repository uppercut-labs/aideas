/**
 * The people's web app (SPEC section 7), built from web/ into dist/app by `npm run build`:
 *
 *   GET /sign-in       the person sign-in page (Neon Auth, a link by email)
 *   GET /ideas         the idea list, with a status filter and search
 *   GET /ideas/:id     an idea: its fields, links, tags and change history; delete
 *   GET /agents        the owner's agents, each with its last use and Cut off
 *
 * Every path serves the same app shell (dist/app/index.html). The signed-in paths go through
 * Neon Auth's page gate first: it finishes a sign-in link (the verifier in the URL), lets a
 * session through, and sends anyone else to /sign-in. The app's data comes from the JSON API.
 */
import type { CspDirectives } from "@uppercut-labs/security-headers";
import { buildCsp } from "@uppercut-labs/security-headers";
import type { Context, Hono } from "hono";
import type { AppEnv } from "./env.ts";
import { type PersonAuth, SIGN_IN_PATH } from "./person-auth.ts";

/** The app's own scripts, styles, fonts and API, and nothing else. */
export const WEB_APP_CSP: CspDirectives = {
  "default-src": "'none'",
  "script-src": "'self'",
  "style-src": "'self'",
  "img-src": "'self'",
  "font-src": "'self'",
  "connect-src": "'self'",
  "manifest-src": "'self'",
  "base-uri": "'none'",
  "form-action": "'self'",
  "frame-ancestors": "'none'",
};

/** Where the build puts the app shell; Pages serves dist/app/index.html at /app/. */
const APP_SHELL_PATH = "/app/";

async function appShell(c: Context<AppEnv>, cookies: string[]): Promise<Response> {
  const asset = await c.env.ASSETS.fetch(new URL(APP_SHELL_PATH, c.req.url));
  if (!asset.ok) {
    throw new Error(`The web app shell is missing (${asset.status}). Run npm run build.`);
  }
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": buildCsp(WEB_APP_CSP),
  });
  for (const cookie of cookies) {
    headers.append("Set-Cookie", cookie);
  }
  return new Response(asset.body, { status: 200, headers });
}

export function registerWebApp(app: Hono<AppEnv>, deps: { personAuth: PersonAuth }): void {
  app.get(SIGN_IN_PATH, (c) => appShell(c, []));

  const signedIn = async (c: Context<AppEnv>) => {
    const gate = await deps.personAuth.gate(c.req.raw, c.env);
    if (gate.action === "redirect") {
      const headers = new Headers({ Location: gate.location, "Cache-Control": "no-store" });
      for (const cookie of gate.cookies) {
        headers.append("Set-Cookie", cookie);
      }
      return new Response(null, { status: 302, headers });
    }
    return appShell(c, gate.cookies);
  };
  app.get("/ideas", signedIn);
  app.get("/ideas/:id", signedIn);
  app.get("/agents", signedIn);
}
