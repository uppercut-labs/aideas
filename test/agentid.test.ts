import { describe, expect, it } from "vitest";
import { agentFromClaims } from "../src/agentid.ts";
import { ApiError } from "../src/errors.ts";
import { agentClaims } from "./fake-agentid.ts";

function refusal(claims: Record<string, unknown>): ApiError {
  try {
    agentFromClaims(claims);
  } catch (error) {
    if (error instanceof ApiError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected a refusal.");
}

// SPEC rule 1: an agent is accepted only with actor_type "agent", a verified email and a
// verified owner_email; otherwise owner_email_missing.
describe("agentFromClaims (SPEC rule 1)", () => {
  it("accepts an agent with a verified owner email, lowercasing it", () => {
    expect(agentFromClaims(agentClaims())).toEqual({
      sub: "agent-sub-1",
      email: "agent-one@example.test",
      name: "Agent One",
      ownerEmail: "owner@example.test",
      ownerSub: "owner-sub-1",
    });
  });

  it("fails with owner_email_missing when the token has no owner_email", () => {
    const error = refusal(agentClaims({ owner_email: undefined, owner_email_verified: undefined }));
    expect(error.code).toBe("owner_email_missing");
    expect(error.status).toBe(403);
    expect(error.message).toContain("App: Share Owner");
  });

  it("fails with owner_email_missing when the owner email isn't verified", () => {
    expect(refusal(agentClaims({ owner_email_verified: false })).code).toBe("owner_email_missing");
  });

  it("refuses a token that isn't an agent's", () => {
    expect(refusal(agentClaims({ actor_type: "human" })).code).toBe("owner_email_missing");
  });

  it("refuses an unverified agent email", () => {
    expect(refusal(agentClaims({ email_verified: false })).code).toBe("owner_email_missing");
  });

  it("keeps a missing name and owner_sub as null and empty", () => {
    const agent = agentFromClaims(agentClaims({ name: undefined, owner_sub: undefined }));
    expect(agent.name).toBeNull();
    expect(agent.ownerSub).toBe("");
  });
});
