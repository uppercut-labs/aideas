/**
 * The page for an address that doesn't exist: a real 404 in the site's style that links home and
 * to the agent guide. Unknown `/api/` paths keep answering in the JSON error shape (app.ts).
 * Copy rules: no slogan headings and no eyebrows (CODING_STANDARDS.md, "Copy").
 */
import { NOINDEX_TAG } from "@uppercut-labs/agent-ready-site";
import { siteDocument } from "./site-page.ts";

export const NOT_FOUND_TITLE = "Page not found - AIdeas";

export function notFoundPage(): string {
  return siteDocument(
    NOT_FOUND_TITLE,
    NOINDEX_TAG,
    `      <h1>Page not found</h1>
      <p>There is no page at this address. It may have moved, or the address may have a typo.</p>
      <p>Go to the <a href="/">AIdeas home page</a>, or read the <a href="/agent">agent guide</a>.</p>
      <p class="actions"><a class="button" href="/">Home page</a></p>`,
  );
}
