/**
 * A local stand-in for AgentID: discovery, JWKS and a token endpoint, served through a fetch
 * function the app takes as a dependency. It signs ES256 ID tokens with a key made per test,
 * checks client_secret_basic and PKCE S256 like the real one, and lets a test shape the claims.
 * Synthetic addresses only.
 */
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { pkceChallenge } from "../src/crypto.ts";
import { clientSecretBasic } from "../src/oidc.ts";

export const ISSUER = "https://auth.agentid.com";
export const CLIENT_ID = "aideas-test-client";
export const CLIENT_SECRET = "aideas-test-secret";

export interface PendingAuthorization {
  state: string;
  nonce: string;
  codeChallenge: string;
  redirectUri: string;
  scope: string;
}

export interface FakeAgentIdOptions {
  /** Claims for the next token, merged over a valid agent's. `undefined` removes a claim. */
  claims?: Record<string, unknown>;
  /** Overrides for the token's protected values (issuer, audience, expiry, nonce). */
  token?: { issuer?: string; audience?: string; expiresIn?: number; nonce?: string };
}

export interface FakeAgentId {
  fetch: typeof fetch;
  /** Reads the authorize URL the app redirected to, as AgentID would. */
  authorize(location: string): PendingAuthorization;
  /** Issues a code for a pending authorization, with the claims of the agent that signed in. */
  approve(pending: PendingAuthorization, options?: FakeAgentIdOptions): string;
  /** Signs an ID token directly, for verification unit tests. */
  signIdToken(nonce: string, options?: FakeAgentIdOptions): Promise<string>;
  /** Replaces the signing key, as a rotation would; the JWKS then serves only the new one. */
  rotateKey(): Promise<void>;
  requests: string[];
}

export function agentClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const claims: Record<string, unknown> = {
    sub: "agent-sub-1",
    actor_type: "agent",
    email: "agent-one@example.test",
    email_verified: true,
    name: "Agent One",
    owner_sub: "owner-sub-1",
    owner_name: "Owner Example",
    owner_email: "Owner@Example.test",
    owner_email_verified: true,
    scope: "openid email profile owner_email owner_profile",
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete claims[name];
    } else {
      claims[name] = value;
    }
  }
  return claims;
}

export async function createFakeAgentId(): Promise<FakeAgentId> {
  let kid = "key-1";
  let { privateKey, publicKey } = await generateKeyPair("ES256");
  const codes = new Map<string, { pending: PendingAuthorization; options: FakeAgentIdOptions }>();
  const requests: string[] = [];
  let counter = 0;

  async function signIdToken(nonce: string, options: FakeAgentIdOptions = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const payload: JWTPayload = {
      ...agentClaims(options.claims),
      nonce: options.token?.nonce ?? nonce,
    };
    return new SignJWT(payload)
      .setProtectedHeader({ alg: "ES256", kid })
      .setIssuer(options.token?.issuer ?? ISSUER)
      .setAudience(options.token?.audience ?? CLIENT_ID)
      .setIssuedAt(now)
      .setExpirationTime(now + (options.token?.expiresIn ?? 600))
      .setJti(crypto.randomUUID())
      .sign(privateKey);
  }

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.origin !== ISSUER) {
      throw new Error(`The fake AgentID got a request for ${url.origin}.`);
    }
    if (url.pathname === "/.well-known/openid-configuration") {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/v0/authorize`,
        token_endpoint: `${ISSUER}/v0/token`,
        jwks_uri: `${ISSUER}/v0/jwks.json`,
        userinfo_endpoint: `${ISSUER}/v0/userinfo`,
      });
    }
    if (url.pathname === "/v0/jwks.json") {
      return Response.json({
        keys: [{ ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" }],
      });
    }
    if (url.pathname === "/v0/token" && init?.method === "POST") {
      const headers = new Headers(init.headers);
      if (headers.get("Authorization") !== clientSecretBasic(CLIENT_ID, CLIENT_SECRET)) {
        return Response.json({ error: "invalid_client" }, { status: 401 });
      }
      const form = new URLSearchParams(String(init.body));
      const issued = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      if (
        issued === undefined ||
        form.get("grant_type") !== "authorization_code" ||
        form.get("redirect_uri") !== issued.pending.redirectUri ||
        (await pkceChallenge(form.get("code_verifier") ?? "")) !== issued.pending.codeChallenge
      ) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return Response.json({
        id_token: await signIdToken(issued.pending.nonce, issued.options),
        access_token: "fake-access-token",
        token_type: "Bearer",
        expires_in: 600,
      });
    }
    return new Response("not found", { status: 404 });
  };

  return {
    fetch: fakeFetch,
    requests,
    signIdToken,
    authorize(location) {
      const url = new URL(location);
      if (`${url.origin}${url.pathname}` !== `${ISSUER}/v0/authorize`) {
        throw new Error(`Not an AgentID authorize URL: ${url.origin}${url.pathname}`);
      }
      const get = (name: string) => {
        const value = url.searchParams.get(name);
        if (value === null) {
          throw new Error(`The authorize URL has no ${name}.`);
        }
        return value;
      };
      if (get("code_challenge_method") !== "S256" || get("client_id") !== CLIENT_ID) {
        throw new Error("The authorize URL must use PKCE S256 and AIdeas' client ID.");
      }
      return {
        state: get("state"),
        nonce: get("nonce"),
        codeChallenge: get("code_challenge"),
        redirectUri: get("redirect_uri"),
        scope: get("scope"),
      };
    },
    approve(pending, options = {}) {
      counter += 1;
      const code = `code-${counter}`;
      codes.set(code, { pending, options });
      return code;
    },
    async rotateKey() {
      kid = `key-${Date.now()}`;
      ({ privateKey, publicKey } = await generateKeyPair("ES256"));
    },
  };
}
