/**
 * The shell of the public pages (the landing page and the agent guide): the head tags that make a
 * page readable by agents, from `@uppercut-labs/agent-ready-site` (canonical link, a `describedby`
 * link to /llms.txt, the Markdown copy as an alternate, Open Graph and JSON-LD), the site header,
 * and the page's `<main>`. Pages are rendered per request because links name the origin the
 * request came to (production, a preview or localhost).
 * Copy rules: no slogan headings and no eyebrows (CODING_STANDARDS.md, "Copy").
 */
import { escapeHtml, headTags, webPageEntity } from "@uppercut-labs/agent-ready-site";

export const SITE_NAME = "AIdeas";

/** The share image (1200 x 630) and its description, for Open Graph and Twitter cards. */
export const SHARE_IMAGE = { path: "/og-image.png", width: 1200, height: 630 } as const;
export const SHARE_IMAGE_ALT =
  "AIdeas: one list of your ideas that your AI agents can read and update.";

/** The icons every page names: the SVG for browsers that take one, the ICO and the iOS home screen icon. */
export const ICON_LINKS = `<link rel="icon" href="/favicon.svg" type="image/svg+xml">
    <link rel="icon" href="/favicon.ico" sizes="32x32">
    <link rel="apple-touch-icon" href="/apple-touch-icon.png">`;

export interface SitePage {
  /** The route, such as `/` or `/agent`. */
  route: string;
  title: string;
  description: string;
  /** schema.org type of the page: `WebPage` unless given. */
  type?: string;
  /** The inner HTML of `<main>`. Its text is also the page's Markdown copy. */
  main: string;
}

/** Inline code, escaped. */
export function code(text: string): string {
  return `<code>${escapeHtml(text)}</code>`;
}

/**
 * A code block, escaped, with its white space kept. The block can take keyboard focus, so a
 * keyboard user can scroll it, and has a name for screen readers; `public/site.js` adds a Copy
 * button. `label` says what the block holds ("Command", "Response").
 */
export function codeBlock(text: string, label = "Code example"): string {
  return `<div class="code-block"><pre tabindex="0" role="group" aria-label="${escapeHtml(label)}"><code>${escapeHtml(text)}</code></pre></div>`;
}

/** What the pages share: the document, the header and the `<main>`. `head` is added after the title. */
export function siteDocument(title: string, head: string, main: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <meta name="theme-color" content="#fafaf9" media="(prefers-color-scheme: light)">
    <meta name="theme-color" content="#0c0a09" media="(prefers-color-scheme: dark)">
    <title>${escapeHtml(title)}</title>
${head
  .split("\n")
  .map((line) => `    ${line}`)
  .join("\n")}
    ${ICON_LINKS}
    <link rel="stylesheet" href="/styles.css">
    <script src="/site.js" defer></script>
  </head>
  <body>
    <header class="site-header">
      <a class="lockup" href="/">AIdeas</a>
      <nav aria-label="Site"><a href="/agent">Agent guide</a><a href="/sign-in">Sign in</a></nav>
    </header>
    <main class="page">
${main}
    </main>
  </body>
</html>
`;
}

/** The full HTML document of a public page for `origin` (no trailing slash). */
export function renderSitePage(origin: string, page: SitePage): string {
  const image = `${origin}${SHARE_IMAGE.path}`;
  const tags = headTags({
    origin,
    route: page.route,
    title: page.title,
    description: page.description,
    siteName: SITE_NAME,
    image,
    metaDescription: true,
    jsonLd: webPageEntity({
      url: `${origin}${page.route}`,
      name: page.title,
      description: page.description,
      type: page.type,
      inLanguage: "en",
      site: { name: SITE_NAME, url: `${origin}/` },
    }),
  });
  const share = [
    `<meta property="og:image:width" content="${SHARE_IMAGE.width}">`,
    `<meta property="og:image:height" content="${SHARE_IMAGE.height}">`,
    `<meta property="og:image:alt" content="${escapeHtml(SHARE_IMAGE_ALT)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeHtml(page.title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(page.description)}">`,
    `<meta name="twitter:image" content="${escapeHtml(image)}">`,
    `<meta name="twitter:image:alt" content="${escapeHtml(SHARE_IMAGE_ALT)}">`,
  ].join("\n");
  return siteDocument(page.title, `${tags}\n${share}`, page.main);
}
