/**
 * AgentID specifics: the issuer, the scopes AIdeas asks for, and SPEC rule 1 (who is
 * accepted). Token checks themselves (SPEC rule 2) are in oidc.ts.
 */
import type { JWTPayload } from "jose";
import { ApiError } from "./errors.ts";

export const AGENTID_ISSUER = "https://auth.agentid.com";

/** SPEC rule 1: the agent's own identity plus its owner's verified email. */
export const AGENTID_SCOPES = "openid email profile owner_email owner_profile";

/** The callback path registered with AgentID for production and for localhost:8787. */
export const AGENTID_CALLBACK_PATH = "/auth/agentid/callback";

export const OWNER_EMAIL_MISSING_MESSAGE =
  "AgentID did not share a verified owner email for this agent. The owner of its AgentMail " +
  "account needs to grant 'App: Share Owner' on the agent's AgentMail API key, then the " +
  "agent can sign in again.";

/** An agent accepted under SPEC rule 1. */
export interface AgentIdentity {
  /** AgentID's subject: the inbox, stable across apps. */
  sub: string;
  /** The agent's inbox address. */
  email: string;
  name: string | null;
  /** The owner's verified email, lowercased and trimmed: it selects the Owner (ADR-008). */
  ownerEmail: string;
  ownerSub: string;
}

function text(claims: JWTPayload, name: string): string | undefined {
  const value = claims[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * Applies SPEC rule 1 to verified ID token claims. Every refusal is `owner_email_missing`
 * (the rule names that one code); the message says what to fix.
 */
export function agentFromClaims(claims: JWTPayload): AgentIdentity {
  const sub = text(claims, "sub");
  const email = text(claims, "email");
  if (sub === undefined || claims["actor_type"] !== "agent") {
    throw new ApiError(403, "owner_email_missing", "AIdeas accepts AgentID agents only.");
  }
  if (email === undefined || claims["email_verified"] !== true) {
    throw new ApiError(
      403,
      "owner_email_missing",
      "AgentID did not share this agent's verified email. Sign in again with the email scope.",
    );
  }
  const ownerEmail = text(claims, "owner_email");
  if (ownerEmail === undefined || claims["owner_email_verified"] !== true) {
    throw new ApiError(403, "owner_email_missing", OWNER_EMAIL_MISSING_MESSAGE);
  }
  return {
    sub,
    email,
    name: text(claims, "name") ?? null,
    ownerEmail: ownerEmail.toLowerCase(),
    ownerSub: text(claims, "owner_sub") ?? "",
  };
}
