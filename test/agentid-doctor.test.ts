import { describe, expect, it } from "vitest";
import { projectBinding, REDIRECT_URIS } from "../scripts/agentid-doctor.ts";

describe("agentid doctor's project binding (AID-009 release check)", () => {
  it("has the form agentid init writes, whatever the order of the callbacks", () => {
    const binding = projectBinding(REDIRECT_URIS);
    expect(binding).toMatch(/^v1:[A-Za-z0-9_-]{43}$/);
    expect(projectBinding([...REDIRECT_URIS].reverse())).toBe(binding);
    expect(projectBinding(REDIRECT_URIS.slice(0, 1))).not.toBe(binding);
  });
});
