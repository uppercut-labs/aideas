/**
 * Runs before every test file. Workers exposes the Worker's compatibility flags as
 * `Cloudflare.compatibilityFlags`; the OAuth library reads `global_fetch_strictly_public` from it
 * before accepting Client ID Metadata Documents (wrangler.jsonc sets the flag), so tests set it the
 * same way.
 */
Object.defineProperty(globalThis, "Cloudflare", {
  value: { compatibilityFlags: { global_fetch_strictly_public: true } },
  configurable: true,
});
