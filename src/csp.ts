/**
 * The content security policies of the server-rendered pages. Nothing is inline: no `unsafe-inline`
 * for scripts or styles (CODING_STANDARDS.md, "Security").
 */
import type { CspDirectives } from "@uppercut-labs/security-headers";
import { buildCsp } from "@uppercut-labs/security-headers";

/** Every response's policy unless the route sets its own: no scripts, one origin for the rest. */
export const BASE_CSP: CspDirectives = {
  "default-src": "'none'",
  "style-src": "'self'",
  "img-src": "'self'",
  "base-uri": "'none'",
  "form-action": "'self'",
  "frame-ancestors": "'none'",
};

/** The public pages' policy: the base, plus the site's own script (public/site.js, the Copy buttons). */
export const SITE_PAGE_CSP = buildCsp({ ...BASE_CSP, "script-src": "'self'" });
