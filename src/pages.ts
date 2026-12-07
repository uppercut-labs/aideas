/**
 * The pages an agent's browser sees at the end of an AgentID sign-in (agent-login.ts): signed in,
 * link expired and sign-in failed. Branded per `branded-sign-in`: the AIdeas text lockup (AIdeas
 * has no logo artwork yet) and AgentID's own mark beside its name, as agentid.com/brand directs.
 * The mark files and their source are listed in docs/BRAND-ASSETS.md.
 * Copy rules: no slogan headings and no eyebrows (CODING_STANDARDS.md, "Copy").
 */

import { ICON_LINKS } from "./site-page.ts";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface ResultPage {
  title: string;
  heading: string;
  paragraphs: string[];
  /** The error code, shown so an agent reading the page can act on it. */
  code?: string;
}

/**
 * AgentID's mark (black on light, white on dark) paired with its name. The mark is unmodified,
 * at least 16 px, with clear space of at least half its height (agentid.com/brand).
 */
const AGENTID_ROW = `<p class="provider">
        <picture>
          <source srcset="/brand/agentid/icon-white.svg" media="(prefers-color-scheme: dark)">
          <img class="provider-mark" src="/brand/agentid/icon-black.svg" alt="" width="20" height="19">
        </picture>
        <span>Agent sign-in with AgentID</span>
      </p>`;

export function resultPage(page: ResultPage): string {
  const body = page.paragraphs.map((text) => `      <p>${escapeHtml(text)}</p>`).join("\n");
  const code =
    page.code === undefined
      ? ""
      : `\n      <p class="error-code">Error code: <code data-error-code="${escapeHtml(page.code)}">${escapeHtml(page.code)}</code></p>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <meta name="color-scheme" content="light dark">
    <meta name="theme-color" content="#fafaf9" media="(prefers-color-scheme: light)">
    <meta name="theme-color" content="#0c0a09" media="(prefers-color-scheme: dark)">
    <title>${escapeHtml(page.title)} - AIdeas</title>
    ${ICON_LINKS}
    <link rel="stylesheet" href="/styles.css">
  </head>
  <body class="auth">
    <main class="auth-card">
      <header><a class="lockup" href="/">AIdeas</a></header>
      <h1>${escapeHtml(page.heading)}</h1>
      ${AGENTID_ROW}
${body}${code}
    </main>
  </body>
</html>
`;
}
