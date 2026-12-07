import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/crypto.ts";
import { ApiError } from "../src/errors.ts";
import { checkKey, KEY_SCOPES, mintKey, parseKey, type StoredKey } from "../src/keys.ts";

const NOW = new Date("2026-12-06T12:00:00Z");

async function stored(overrides: Partial<StoredKey> = {}) {
  const minted = await mintKey(NOW);
  const parsed = parseKey(minted.key);
  if (parsed === null) {
    throw new Error("A minted key must parse.");
  }
  const row: StoredKey = {
    id: minted.id,
    hash: minted.hash,
    scopes: [...KEY_SCOPES],
    expires_at: minted.expiresAt,
    revoked_at: null,
    client: "claude-code",
    agent_sub: "agent-sub-1",
    agent_email: "agent-one@example.test",
    agent_name: "Agent One",
    cut_off_at: null,
    owner_id: "owner-1",
    owner_email: "owner@example.test",
    ...overrides,
  };
  return { minted, secret: parsed.secret, row };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) {
      return `${error.status} ${error.code}`;
    }
    throw error;
  }
  return "accepted";
}

// SPEC section 9, unit: key hashing and expiry; SPEC rule 4.
describe("agent keys (SPEC rule 4)", () => {
  it("look like aid1.<id>.<secret> and store only SHA-256 of the secret", async () => {
    const { minted, secret } = await stored();
    expect(minted.key).toMatch(/^aid1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(minted.hash).toBe(await sha256Hex(secret));
    expect(minted.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(minted.key).not.toContain(minted.hash);
  });

  it("expire 90 days after they are made", async () => {
    const { minted } = await stored();
    expect(minted.expiresAt.getTime() - NOW.getTime()).toBe(90 * 86_400_000);
  });

  it("are unique each time", async () => {
    const [a, b] = await Promise.all([mintKey(NOW), mintKey(NOW)]);
    expect(a.key).not.toBe(b.key);
  });

  it("reject anything not shaped like a key", () => {
    expect(parseKey("aid1.not-a-uuid.secret")).toBeNull();
    expect(parseKey("aid2.00000000-0000-0000-0000-000000000000.abc")).toBeNull();
    expect(parseKey("")).toBeNull();
  });

  it("accept the right secret and return the owner, agent and both scopes", async () => {
    const { row, secret } = await stored();
    const actor = await checkKey(row, secret, NOW);
    expect(actor.owner.email).toBe("owner@example.test");
    expect(actor.agent.sub).toBe("agent-sub-1");
    expect(actor.key.scopes).toEqual(["ideas:read", "ideas:write"]);
    expect(actor.key.client).toBe("claude-code");
  });

  it("refuse a wrong secret or an unknown key with 401 unauthorized", async () => {
    const { row } = await stored();
    expect(await codeOf(checkKey(row, "x".repeat(43), NOW))).toBe("401 unauthorized");
    expect(await codeOf(checkKey(undefined, "x".repeat(43), NOW))).toBe("401 unauthorized");
  });

  it("refuse a revoked key with 401 unauthorized", async () => {
    const { row, secret } = await stored({ revoked_at: NOW });
    expect(await codeOf(checkKey(row, secret, NOW))).toBe("401 unauthorized");
  });

  it("refuse an expired key with 401 key_expired", async () => {
    const { row, secret } = await stored();
    const later = new Date(row.expires_at.getTime() + 1000);
    expect(await codeOf(checkKey(row, secret, later))).toBe("401 key_expired");
    expect(await codeOf(checkKey(row, secret, row.expires_at))).toBe("401 key_expired");
  });

  it("refuse a cut-off agent's key with 401 agent_cut_off", async () => {
    const { row, secret } = await stored({ cut_off_at: NOW });
    expect(await codeOf(checkKey(row, secret, NOW))).toBe("401 agent_cut_off");
  });
});
