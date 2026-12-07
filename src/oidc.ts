/**
 * A generic OpenID Connect relying party for one issuer: discovery, the authorization URL
 * with PKCE S256, the code exchange with client_secret_basic, and ID token verification
 * (issuer, audience, algorithm, expiry, nonce) against the issuer's JWKS, refetched once
 * when a token names a key the cached set lacks.
 *
 * It knows nothing about AgentID or AIdeas; `agentid.ts` adds AgentID's claim rules.
 * `@uppercut-private/suite-oidc-session` 1.0.0 was checked first (ADR-011) and can't be
 * configured for this flow; the reasons are in the AID-002 pull request.
 */
import { createLocalJWKSet, errors, type JSONWebKeySet, type JWTPayload, jwtVerify } from "jose";

export interface ProviderMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
}

export interface OidcClientOptions {
  issuer: string;
  /** The fetch used for discovery, JWKS and the token endpoint. Tests pass a fake. */
  fetch: typeof fetch;
  /** How long discovery and keys stay cached. Default one hour. */
  cacheMs?: number;
  /** ID token signing algorithms accepted. Default ES256 only. */
  algorithms?: string[];
}

export interface AuthorizationRequest {
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}

export interface CodeExchange {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
}

export interface TokenResponse {
  idToken: string;
  accessToken: string | undefined;
}

/** Why a sign-in failed at the provider. The message is safe to show; it holds no token. */
export class OidcError extends Error {
  readonly reason: "provider_unavailable" | "token_exchange_failed" | "invalid_id_token";

  constructor(reason: OidcError["reason"], message: string) {
    super(message);
    this.name = "OidcError";
    this.reason = reason;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The shape jose needs; jose checks each key's fields itself when it uses one. */
function isKeySet(value: unknown): value is JSONWebKeySet {
  return (
    isRecord(value) &&
    Array.isArray(value["keys"]) &&
    value["keys"].every((key) => isRecord(key) && typeof key["kty"] === "string")
  );
}

function parseMetadata(value: unknown, issuer: string): ProviderMetadata {
  if (!isRecord(value) || value["issuer"] !== issuer) {
    throw new OidcError("provider_unavailable", "The provider's discovery document is invalid.");
  }
  const origin = new URL(issuer).origin;
  const endpoint = (key: string): string => {
    const url = value[key];
    if (typeof url !== "string" || new URL(url).origin !== origin) {
      throw new OidcError("provider_unavailable", `The provider's ${key} is missing or off-site.`);
    }
    return url;
  };
  const metadata: ProviderMetadata = {
    issuer,
    authorization_endpoint: endpoint("authorization_endpoint"),
    token_endpoint: endpoint("token_endpoint"),
    jwks_uri: endpoint("jwks_uri"),
  };
  if (typeof value["userinfo_endpoint"] === "string") {
    metadata.userinfo_endpoint = endpoint("userinfo_endpoint");
  }
  return metadata;
}

/** RFC 6749 section 2.3.1: both parts form-encoded before base64. */
export function clientSecretBasic(clientId: string, clientSecret: string): string {
  const encode = (part: string) => encodeURIComponent(part).replace(/%20/g, "+");
  return `Basic ${btoa(`${encode(clientId)}:${encode(clientSecret)}`)}`;
}

export interface OidcClient {
  metadata(): Promise<ProviderMetadata>;
  authorizationUrl(request: AuthorizationRequest): Promise<string>;
  exchangeCode(exchange: CodeExchange): Promise<TokenResponse>;
  verifyIdToken(
    idToken: string,
    expected: { audience: string; nonce: string; now: Date },
  ): Promise<JWTPayload>;
}

export function createOidcClient(options: OidcClientOptions): OidcClient {
  const { issuer, fetch: doFetch } = options;
  const cacheMs = options.cacheMs ?? 3_600_000;
  const algorithms = options.algorithms ?? ["ES256"];
  let cachedMetadata: { at: number; value: ProviderMetadata } | undefined;
  let cachedKeys: { at: number; value: ReturnType<typeof createLocalJWKSet> } | undefined;

  async function getJson(url: string, what: string): Promise<unknown> {
    let response: Response;
    try {
      response = await doFetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new OidcError("provider_unavailable", `The provider's ${what} could not be reached.`);
    }
    if (!response.ok) {
      throw new OidcError(
        "provider_unavailable",
        `The provider's ${what} answered ${response.status}.`,
      );
    }
    return response.json();
  }

  async function metadata(): Promise<ProviderMetadata> {
    if (cachedMetadata !== undefined && Date.now() - cachedMetadata.at < cacheMs) {
      return cachedMetadata.value;
    }
    const value = parseMetadata(
      await getJson(`${issuer}/.well-known/openid-configuration`, "discovery document"),
      issuer,
    );
    cachedMetadata = { at: Date.now(), value };
    return value;
  }

  async function keys(refresh: boolean): Promise<ReturnType<typeof createLocalJWKSet>> {
    if (!refresh && cachedKeys !== undefined && Date.now() - cachedKeys.at < cacheMs) {
      return cachedKeys.value;
    }
    const body = await getJson((await metadata()).jwks_uri, "signing keys");
    if (!isKeySet(body)) {
      throw new OidcError("provider_unavailable", "The provider's signing keys are invalid.");
    }
    const value = createLocalJWKSet(body);
    cachedKeys = { at: Date.now(), value };
    return value;
  }

  async function authorizationUrl(request: AuthorizationRequest): Promise<string> {
    const url = new URL((await metadata()).authorization_endpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: request.clientId,
      redirect_uri: request.redirectUri,
      scope: request.scope,
      state: request.state,
      nonce: request.nonce,
      code_challenge: request.codeChallenge,
      code_challenge_method: "S256",
    }).toString();
    return url.toString();
  }

  async function exchangeCode(exchange: CodeExchange): Promise<TokenResponse> {
    const { token_endpoint } = await metadata();
    let response: Response;
    try {
      response = await doFetch(token_endpoint, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: clientSecretBasic(exchange.clientId, exchange.clientSecret),
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: exchange.code,
          redirect_uri: exchange.redirectUri,
          code_verifier: exchange.codeVerifier,
        }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new OidcError(
        "provider_unavailable",
        "The provider's token endpoint could not be reached.",
      );
    }
    if (!response.ok) {
      throw new OidcError(
        "token_exchange_failed",
        `The provider refused the code exchange (${response.status}).`,
      );
    }
    const body: unknown = await response.json();
    if (!isRecord(body) || typeof body["id_token"] !== "string") {
      throw new OidcError("token_exchange_failed", "The provider returned no ID token.");
    }
    return {
      idToken: body["id_token"],
      accessToken: typeof body["access_token"] === "string" ? body["access_token"] : undefined,
    };
  }

  async function verifyIdToken(
    idToken: string,
    expected: { audience: string; nonce: string; now: Date },
  ): Promise<JWTPayload> {
    const verify = async (refresh: boolean) =>
      (
        await jwtVerify(idToken, await keys(refresh), {
          issuer,
          audience: expected.audience,
          algorithms,
          currentDate: expected.now,
          requiredClaims: ["sub", "exp", "iat"],
        })
      ).payload;
    let payload: JWTPayload;
    try {
      try {
        payload = await verify(false);
      } catch (error) {
        // A key the cached set lacks may be a rotation: refetch the JWKS once (SPEC rule 2).
        if (!(error instanceof errors.JWKSNoMatchingKey)) {
          throw error;
        }
        payload = await verify(true);
      }
    } catch (error) {
      if (error instanceof OidcError) {
        throw error;
      }
      if (error instanceof errors.JOSEError) {
        throw new OidcError("invalid_id_token", `The ID token was rejected (${error.code}).`);
      }
      throw error;
    }
    if (payload["nonce"] !== expected.nonce) {
      throw new OidcError("invalid_id_token", "The ID token's nonce does not match this sign-in.");
    }
    return payload;
  }

  return { metadata, authorizationUrl, exchangeCode, verifyIdToken };
}
