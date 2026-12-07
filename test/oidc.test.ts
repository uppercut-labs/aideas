import { describe, expect, it } from "vitest";
import { pkceChallenge } from "../src/crypto.ts";
import { clientSecretBasic, createOidcClient, OidcError } from "../src/oidc.ts";
import { CLIENT_ID, CLIENT_SECRET, createFakeAgentId, ISSUER } from "./fake-agentid.ts";

const NONCE = "nonce-123";

async function setup() {
  const fake = await createFakeAgentId();
  const oidc = createOidcClient({ issuer: ISSUER, fetch: fake.fetch });
  const verify = (token: string, nonce = NONCE) =>
    oidc.verifyIdToken(token, { audience: CLIENT_ID, nonce, now: new Date() });
  return { fake, oidc, verify };
}

// SPEC section 9, unit: token verification (good, wrong issuer, wrong audience, expired,
// missing owner email (agentid.test.ts), wrong nonce), and SPEC rule 2's checks.
describe("ID token verification (SPEC rule 2)", () => {
  it("accepts a good ES256 token and returns its claims", async () => {
    const { fake, verify } = await setup();
    const claims = await verify(await fake.signIdToken(NONCE));
    expect(claims.sub).toBe("agent-sub-1");
    expect(claims["owner_email"]).toBe("Owner@Example.test");
  });

  it("rejects a token from another issuer", async () => {
    const { fake, verify } = await setup();
    const token = await fake.signIdToken(NONCE, { token: { issuer: "https://evil.example.test" } });
    await expect(verify(token)).rejects.toThrow(/ERR_JWT_CLAIM_VALIDATION_FAILED/);
  });

  it("rejects a token for another audience", async () => {
    const { fake, verify } = await setup();
    const token = await fake.signIdToken(NONCE, { token: { audience: "another-client" } });
    await expect(verify(token)).rejects.toThrow(OidcError);
  });

  it("rejects an expired token", async () => {
    const { fake, verify } = await setup();
    const token = await fake.signIdToken(NONCE, { token: { expiresIn: -60 } });
    await expect(verify(token)).rejects.toThrow(/ERR_JWT_EXPIRED/);
  });

  it("rejects a token whose nonce is not this sign-in's", async () => {
    const { fake, verify } = await setup();
    const token = await fake.signIdToken(NONCE, { token: { nonce: "someone-elses-nonce" } });
    await expect(verify(token)).rejects.toThrow(/nonce does not match/);
  });

  it("rejects a token signed by a key the issuer doesn't publish", async () => {
    const { verify } = await setup();
    const other = await createFakeAgentId();
    await expect(verify(await other.signIdToken(NONCE))).rejects.toThrow(OidcError);
  });

  it("rejects a token signed with another algorithm", async () => {
    const { verify } = await setup();
    const { SignJWT } = await import("jose");
    const token = await new SignJWT({ sub: "x", nonce: NONCE })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(new TextEncoder().encode("a-shared-secret-of-at-least-32-bytes!!"));
    await expect(verify(token)).rejects.toThrow(OidcError);
  });

  it("refetches the JWKS once when a token names an unknown key (rotation)", async () => {
    const { fake, verify } = await setup();
    await verify(await fake.signIdToken(NONCE));
    await fake.rotateKey();
    const claims = await verify(await fake.signIdToken(NONCE));
    expect(claims.sub).toBe("agent-sub-1");
    expect(fake.requests.filter((request) => request === "GET /v0/jwks.json")).toHaveLength(2);
  });
});

describe("discovery", () => {
  it("rejects a discovery document for another issuer", async () => {
    const oidc = createOidcClient({
      issuer: ISSUER,
      fetch: async () => Response.json({ issuer: "https://evil.example.test" }),
    });
    await expect(oidc.metadata()).rejects.toThrow(/discovery document is invalid/);
  });

  it("rejects endpoints on another origin", async () => {
    const oidc = createOidcClient({
      issuer: ISSUER,
      fetch: async () =>
        Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/v0/authorize`,
          token_endpoint: "https://evil.example.test/token",
          jwks_uri: `${ISSUER}/v0/jwks.json`,
        }),
    });
    await expect(oidc.metadata()).rejects.toThrow(/token_endpoint is missing or off-site/);
  });
});

describe("authorization request and code exchange", () => {
  it("builds an authorization URL with PKCE S256, state, nonce and the scopes", async () => {
    const { oidc } = await setup();
    const url = new URL(
      await oidc.authorizationUrl({
        clientId: CLIENT_ID,
        redirectUri: "http://localhost:8787/auth/agentid/callback",
        scope: "openid email",
        state: "s1",
        nonce: "n1",
        codeChallenge: await pkceChallenge("verifier"),
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/v0/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      code_challenge_method: "S256",
      state: "s1",
      nonce: "n1",
      scope: "openid email",
    });
  });

  it("sends the verifier and client_secret_basic, and fails on a wrong verifier", async () => {
    const { fake, oidc } = await setup();
    const pending = {
      state: "s",
      nonce: NONCE,
      codeChallenge: await pkceChallenge("right-verifier"),
      redirectUri: "http://localhost:8787/auth/agentid/callback",
      scope: "openid",
    };
    const exchange = {
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      redirectUri: pending.redirectUri,
    };
    await expect(
      oidc.exchangeCode({ ...exchange, code: fake.approve(pending), codeVerifier: "wrong" }),
    ).rejects.toThrow(/refused the code exchange \(400\)/);
    const tokens = await oidc.exchangeCode({
      ...exchange,
      code: fake.approve(pending),
      codeVerifier: "right-verifier",
    });
    expect(typeof tokens.idToken).toBe("string");
  });

  it("form-encodes client credentials before base64 (RFC 6749 2.3.1)", () => {
    expect(clientSecretBasic("a b", "c:d")).toBe(`Basic ${btoa("a+b:c%3Ad")}`);
  });
});
