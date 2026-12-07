import { describe, expect, it } from "vitest";
import {
  base64url,
  deriveKeyBytes,
  fromBase64url,
  pkceChallenge,
  randomToken,
  seal,
  timingSafeEqual,
  unseal,
} from "../src/crypto.ts";
import { ApiError } from "../src/errors.ts";
import { testEnv } from "./helpers.ts";

const env = testEnv({ SEALING_KEY: base64url(new Uint8Array(32).fill(7)) });

describe("sealing (stored PKCE verifiers)", () => {
  it("opens what it sealed, with the same context", async () => {
    const sealed = await seal(env, "the verifier", "state-1");
    expect(sealed).not.toContain("the verifier");
    expect(await unseal(env, sealed, "state-1")).toBe("the verifier");
  });

  it("won't open under another context, after tampering, or under another key", async () => {
    const sealed = await seal(env, "the verifier", "state-1");
    expect(await unseal(env, sealed, "state-2")).toBeNull();
    const bytes = fromBase64url(sealed);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
    expect(await unseal(env, base64url(bytes), "state-1")).toBeNull();
    const other = testEnv({ SEALING_KEY: base64url(new Uint8Array(32).fill(8)) });
    expect(await unseal(other, sealed, "state-1")).toBeNull();
  });

  it("fails clearly when SEALING_KEY is missing or short", async () => {
    await expect(seal(testEnv(), "x", "y")).rejects.toThrow(ApiError);
    await expect(seal(testEnv({ SEALING_KEY: "c2hvcnQ" }), "x", "y")).rejects.toThrow(
      /SEALING_KEY is not set/,
    );
  });

  it("derives a different key for each purpose", async () => {
    const a = await deriveKeyBytes(env, "one");
    const b = await deriveKeyBytes(env, "two");
    expect(a).toHaveLength(32);
    expect(base64url(a)).not.toBe(base64url(b));
  });
});

describe("tokens and PKCE", () => {
  it("makes 43-character base64url tokens from 32 random bytes", () => {
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(randomToken());
  });

  it("computes the RFC 7636 S256 challenge", async () => {
    // RFC 7636 appendix B.
    expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("compares strings in constant time", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
  });
});
