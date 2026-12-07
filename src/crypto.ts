/**
 * Small Web Crypto helpers: random tokens, SHA-256, constant-time comparison, and sealing
 * (AES-256-GCM) under keys derived from SEALING_KEY. Runs on Workers and in Node.
 */
import type { Env } from "./env.ts";
import { ApiError } from "./errors.ts";

const encoder = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) {
    throw new Error("Not base64url.");
  }
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** `byteLength` random bytes as base64url: 32 bytes give 43 characters. */
export function randomToken(byteLength = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

export async function sha256Hex(text: string): Promise<string> {
  return Array.from(await sha256(text), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** PKCE S256: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(await sha256(verifier));
}

/** Compares two strings in time that depends only on their length. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < a.length; index++) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

/** The raw SEALING_KEY bytes. Fails with a clear internal_error when it is missing or short. */
export function sealingKeyBytes(env: Env): Uint8Array {
  const raw = env.SEALING_KEY;
  let bytes: Uint8Array | undefined;
  if (raw !== undefined && raw !== "") {
    try {
      bytes = fromBase64url(raw.trim());
    } catch {
      // A malformed key is reported below as not configured, like a missing one.
      bytes = undefined;
    }
  }
  if (bytes === undefined || bytes.length < 32) {
    throw new ApiError(
      500,
      "internal_error",
      "SEALING_KEY is not set to 32 base64url bytes for this environment. See AGENTS.md, 'Secrets and environments'.",
    );
  }
  return bytes;
}

/** A 32-byte subkey of SEALING_KEY for one purpose (HKDF-SHA-256), so each use has its own key. */
export async function deriveKeyBytes(env: Env, purpose: string): Promise<Uint8Array> {
  const master = await crypto.subtle.importKey(
    "raw",
    sealingKeyBytes(env) as Uint8Array<ArrayBuffer>,
    "HKDF",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(purpose) },
    master,
    256,
  );
  return new Uint8Array(bits);
}

async function sealKey(env: Env): Promise<CryptoKey> {
  const bytes = await deriveKeyBytes(env, "aideas seal v1");
  return crypto.subtle.importKey("raw", bytes as Uint8Array<ArrayBuffer>, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * Encrypts `plaintext` with AES-256-GCM. `context` is bound as additional data: the sealed
 * value only opens again with the same context (for a stored verifier, its login's state).
 */
export async function seal(env: Env, plaintext: string, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(context) },
    await sealKey(env),
    encoder.encode(plaintext),
  );
  const out = new Uint8Array(iv.length + ciphertext.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(ciphertext), iv.length);
  return base64url(out);
}

/** Opens a value from `seal`. Returns null when it was tampered with or the context differs. */
export async function unseal(env: Env, sealed: string, context: string): Promise<string | null> {
  const key = await sealKey(env);
  try {
    const bytes = fromBase64url(sealed);
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes.subarray(0, 12),
        additionalData: encoder.encode(context),
      },
      key,
      bytes.subarray(12),
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    // Authentication failure (tampered, wrong key or context) or bad encoding: not openable.
    return null;
  }
}
