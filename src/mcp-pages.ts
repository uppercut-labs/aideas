/**
 * The MCP connector's authorization page (SPEC rule 5 and section 7, AID-005), branded per
 * `branded-sign-in` and its authorization-screens reference:
 *
 * - The product: the AIdeas text lockup (AIdeas has no logo artwork yet, docs/BRAND-ASSETS.md).
 * - The requesting client: its registered name beside a neutral monogram. AIdeas keeps no registry
 *   of known clients, so every client gets the neutral treatment: a dynamically registered name is
 *   marked as unverified, and a Client ID Metadata Document client shows the domain it published
 *   its document from. No client artwork is ever shown or fetched.
 * - The account and the access in plain words, where access goes (the redirect host, with a
 *   warning for an app on this computer), and two ways to allow it ("Continue with AgentID" with
 *   AgentID's own mark, and "Sign in as yourself") beside Deny.
 *
 * Every string from the client is escaped. Copy rules: no slogan headings and no eyebrows.
 */
import { buildCsp, cspOrigin } from "@uppercut-labs/security-headers";
import { AGENTID_ISSUER } from "./agentid.ts";
import { escapeHtml } from "./pages.ts";
import { ICON_LINKS } from "./site-page.ts";

export interface ConsentView {
  /** The client's registered name, or its client ID when it gave none. */
  clientName: string;
  /** For a Client ID Metadata Document client: the domain that published it. */
  clientDomain: string | undefined;
  /** The client label its Changes will carry (ADR-015). */
  clientLabel: string;
  redirectHost: string;
  redirectIsLoopback: boolean;
  /** The scopes AIdeas will grant. */
  scopes: readonly string[];
  /** The one-time handle the form posts back. */
  handle: string;
  /** The person signed in on this browser, if any. */
  personEmail: string | null;
  /** Where "Sign in as yourself" goes when nobody is signed in (the sign-in page, then back). */
  signInUrl: string;
  /** A message to show above the choices, such as why the last attempt didn't work. */
  notice?: string;
}

/** The first letter or digit of the client's name, for its neutral monogram. */
export function monogram(name: string): string {
  const match = /[\p{L}\p{N}]/u.exec(name);
  return (match?.[0] ?? "?").toUpperCase();
}

/** Each scope as what it lets the client do, in plain words. */
function accessSentences(scopes: readonly string[]): string[] {
  const sentences: string[] = [];
  if (scopes.includes("ideas:read")) {
    sentences.push("Read your ideas and the history of changes to them.");
  }
  if (scopes.includes("ideas:write")) {
    sentences.push("Add ideas and change them. It can't delete ideas.");
  }
  return sentences;
}

const AGENTID_MARK = `<picture>
            <source srcset="/brand/agentid/icon-white.svg" media="(prefers-color-scheme: dark)">
            <img class="provider-mark" src="/brand/agentid/icon-black.svg" alt="" width="20" height="19">
          </picture>`;

/**
 * The page's own CSP: the app's base policy, with the form allowed to lead to AgentID (Continue
 * with AgentID) and to the client's redirect URI (the approval or denial goes back there).
 */
export function consentCsp(redirectUri: string): string {
  return buildCsp({
    "default-src": "'none'",
    "style-src": "'self'",
    "img-src": "'self'",
    "base-uri": "'none'",
    "form-action": ["'self'", AGENTID_ISSUER, cspOrigin(redirectUri)],
    "frame-ancestors": "'none'",
  });
}

function head(title: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <meta name="color-scheme" content="light dark">
    <meta name="theme-color" content="#fafaf9" media="(prefers-color-scheme: light)">
    <meta name="theme-color" content="#0c0a09" media="(prefers-color-scheme: dark)">
    <title>${escapeHtml(title)} - AIdeas</title>
    ${ICON_LINKS}
    <link rel="stylesheet" href="/styles.css">
  </head>`;
}

export function consentPage(view: ConsentView): string {
  const name = escapeHtml(view.clientName);
  const origin =
    view.clientDomain === undefined
      ? `<p class="client-origin">This app registered itself under this name; AIdeas can't verify it.</p>`
      : `<p class="client-origin">Published by <strong translate="no">${escapeHtml(view.clientDomain)}</strong>.</p>`;
  const access = accessSentences(view.scopes)
    .map((sentence) => `          <li>${escapeHtml(sentence)}</li>`)
    .join("\n");
  const loopback = view.redirectIsLoopback
    ? `\n        <p class="warning" role="note">This sends access to an app on this computer. Continue only if you just started connecting AIdeas from it.</p>`
    : "";
  const notice =
    view.notice === undefined
      ? ""
      : `\n      <p class="notice" role="alert">${escapeHtml(view.notice)}</p>`;
  const person =
    view.personEmail === null
      ? `<a class="button button-secondary choice" href="${escapeHtml(view.signInUrl)}">Sign in as yourself</a>
          <p class="choice-help">For you: AIdeas emails you a sign-in link, then brings you back here. ${name} then acts as you, and its changes show under your email.</p>`
      : `<button class="button button-secondary choice" type="submit" name="decision" value="person">Continue as <span translate="no">${escapeHtml(view.personEmail)}</span></button>
          <p class="choice-help">For you: ${name} acts as you, and its changes show under your email. <a href="${escapeHtml(view.signInUrl)}">Use a different email</a>.</p>`;
  return `${head(`Allow ${view.clientName} to use AIdeas?`)}
  <body class="auth">
    <main class="auth-card consent">
      <header><a class="lockup" href="/">AIdeas</a></header>
      <div class="client">
        <span class="client-monogram" aria-hidden="true">${escapeHtml(monogram(view.clientName))}</span>
        <div>
          <p class="client-name" translate="no">${name}</p>
          ${origin}
        </div>
      </div>
      <h1>Allow ${name} to use AIdeas?</h1>
      <section aria-label="What it can do">
        <p>If you allow it, ${name} can:</p>
        <ul class="access">
${access}
        </ul>
        <p>Its changes are labelled <code translate="no">${escapeHtml(view.clientLabel)}</code>. Access goes to <strong translate="no">${escapeHtml(view.redirectHost)}</strong> and lasts up to 90 days. You can remove it on the Agents page.</p>${loopback}
      </section>${notice}
      <form method="post" action="/authorize" class="choices">
        <input type="hidden" name="handle" value="${escapeHtml(view.handle)}">
        <div>
          <button class="button button-provider choice" type="submit" name="decision" value="agentid">
          ${AGENTID_MARK}
            <span>Continue with AgentID</span>
          </button>
          <p class="choice-help">For an agent with an AgentMail inbox: it signs in as itself, and its changes show under its own name.</p>
        </div>
        <div>
          ${person}
        </div>
        <button class="button button-quiet" type="submit" name="decision" value="deny">Deny</button>
      </form>
    </main>
  </body>
</html>
`;
}

/** An authorization that can't go on, shown on AIdeas' own page (never redirected). */
export function consentErrorPage(heading: string, paragraphs: string[], code: string): string {
  const body = paragraphs.map((text) => `      <p>${escapeHtml(text)}</p>`).join("\n");
  return `${head(heading)}
  <body class="auth">
    <main class="auth-card">
      <header><a class="lockup" href="/">AIdeas</a></header>
      <h1>${escapeHtml(heading)}</h1>
${body}
      <p class="error-code">Error code: <code data-error-code="${escapeHtml(code)}">${escapeHtml(code)}</code></p>
    </main>
  </body>
</html>
`;
}
