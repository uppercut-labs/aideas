/**
 * A stand-in for Neon Auth (PersonAuth, src/person-auth.ts). A test signs a person in with
 * `signIn` and sends the returned cookie; the fake records what the app passes through to Neon.
 * Synthetic addresses only.
 */
import type { GateResult, PersonAuth, PersonSession } from "../src/person-auth.ts";

export const SESSION_COOKIE = "__Secure-neon-auth.session_token";

export interface FakePersonAuth extends PersonAuth {
  /** Starts a session and returns the Cookie header value that carries it. */
  signIn(person: Partial<PersonSession> & { email: string }): string;
  /** Requests the app passed through to Neon Auth, with their path. */
  proxied: { path: string; request: Request }[];
}

function tokenOf(request: Request): string | undefined {
  const cookie = request.headers.get("cookie") ?? "";
  const match = new RegExp(`${SESSION_COOKIE.replace(/\./g, "\\.")}=([^;]+)`).exec(cookie);
  return match?.[1];
}

export function createFakePersonAuth(): FakePersonAuth {
  const sessions = new Map<string, PersonSession>();
  const proxied: { path: string; request: Request }[] = [];
  return {
    proxied,
    signIn(person) {
      const token = crypto.randomUUID();
      sessions.set(token, {
        userId: person.userId ?? crypto.randomUUID(),
        email: person.email,
        emailVerified: person.emailVerified ?? true,
      });
      return `${SESSION_COOKIE}=${token}`;
    },
    async getSession(request) {
      const token = tokenOf(request);
      const session = token === undefined ? undefined : sessions.get(token);
      return { session: session ?? null, cookies: [] };
    },
    async proxy(request, _env, path) {
      proxied.push({ path, request });
      return Response.json({ status: true });
    },
    async gate(request): Promise<GateResult> {
      const token = tokenOf(request);
      if (token !== undefined && sessions.has(token)) {
        return { action: "allow", cookies: [] };
      }
      return { action: "redirect", location: "/sign-in", cookies: [] };
    },
  };
}
