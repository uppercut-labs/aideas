/**
 * The agent-readable site (SPEC section 6, "For agents to read"; AID-006), written with
 * `@uppercut-labs/agent-ready-site` from the public pages themselves, so it never says more than a
 * visitor sees:
 *
 *   GET /                              the landing page (Markdown when the request prefers it)
 *   GET /agent                         the agent guide (Markdown when the request prefers it)
 *   GET /index.md, GET /agent.md       their Markdown copies
 *   GET /llms.txt                      the reading guide to the site
 *   GET /llms-full.txt                 every page as plain text
 *   GET /preload-for-agents[/all.txt]  the kit's script-free index of the text files, and the text
 *
 * Everything is rendered per request, because links and examples name the origin the request came
 * to: the guide on a preview or on localhost points at that server, not at production.
 */
import {
  DEFAULT_PRELOAD_ROUTE,
  fullText,
  htmlToText,
  llmsTxt,
  mirrorRoute,
  mirrorText,
  preloadPageHtml,
  type TextFilesOptions,
  type TextPage,
} from "@uppercut-labs/agent-ready-site";
import type { Context, Hono } from "hono";
import { agentGuideContent, GUIDE_DESCRIPTION } from "./agent-guide.ts";
import { SITE_PAGE_CSP } from "./csp.ts";
import type { AppEnv } from "./env.ts";
import { LANDING_DESCRIPTION, landingContent } from "./landing.ts";
import { renderSitePage, SITE_NAME, type SitePage } from "./site-page.ts";

const CACHE_CONTROL = "public, max-age=300";
const MARKDOWN = "text/markdown; charset=utf-8";
const PLAIN_TEXT = "text/plain; charset=utf-8";

/** The public pages, in reading order. */
export function sitePages(origin: string): SitePage[] {
  return [landingContent(origin), agentGuideContent(origin)];
}

/** A page as the kit's text files see it: its `<main>` converted to Markdown-style text. */
function textPage(origin: string, page: SitePage): TextPage {
  return {
    url: page.route,
    title: page.title,
    description: page.description,
    text: htmlToText(page.main, { origin, page: page.route }),
  };
}

function textOptions(origin: string, pages: readonly SitePage[]): TextFilesOptions {
  const listed = pages
    .map((page) => {
      const description = page.route === "/" ? LANDING_DESCRIPTION : GUIDE_DESCRIPTION;
      return `- [${page.title}](${origin}${page.route}): ${description} [Markdown](${origin}${mirrorRoute(page.route)})`;
    })
    .join("\n");
  return {
    origin,
    name: SITE_NAME,
    summary: [
      "AIdeas keeps one list of a person's ideas. Any of that person's AI agents signs in as itself with AgentID and reads or changes the list over REST or MCP.",
    ],
    guide: `## Start here

- [Agent guide](${origin}/agent.md): how an agent signs in with AgentID (the aideas command, HTTP or MCP) with its client label, every REST call and MCP tool with an example, how to suggest what to build next, and the safety rules. Read it before you sign in.
- MCP server: ${origin}/mcp

## Pages

${listed}`,
    groupDepth: 1,
    partBudget: 200_000,
    inlineBudget: 60_000,
    listSinglePart: false,
  };
}

/** Every file of the agent-readable site for `origin`, by route. */
export function agentSiteFiles(origin: string): Map<string, { body: string; contentType: string }> {
  const pages = sitePages(origin);
  const texts = pages.map((page) => textPage(origin, page));
  const options = textOptions(origin, pages);
  const all = fullText(texts, options);
  const preload = options.preloadRoute ?? DEFAULT_PRELOAD_ROUTE;
  const files = new Map<string, { body: string; contentType: string }>();
  for (const text of texts) {
    files.set(mirrorRoute(text.url), { body: mirrorText(text, origin), contentType: MARKDOWN });
  }
  files.set("/llms.txt", { body: llmsTxt(options, [], all), contentType: PLAIN_TEXT });
  files.set("/llms-full.txt", { body: all, contentType: PLAIN_TEXT });
  files.set(`${preload}/all.txt`, { body: all, contentType: PLAIN_TEXT });
  files.set(preload, {
    body: preloadPageHtml(options, texts, [], all),
    contentType: "text/html; charset=utf-8",
  });
  return files;
}

/** True when the request asks for Markdown ahead of HTML, as some agents' fetchers do. */
export function prefersMarkdown(accept: string | undefined): boolean {
  if (accept === undefined) {
    return false;
  }
  const types = accept
    .toLowerCase()
    .split(",")
    .map((part) => part.split(";")[0]?.trim() ?? "");
  const markdown = types.indexOf("text/markdown");
  const html = types.indexOf("text/html");
  return markdown !== -1 && (html === -1 || markdown < html);
}

function origin(c: Context<AppEnv>): string {
  return new URL(c.req.url).origin;
}

function send(c: Context<AppEnv>, body: string, contentType: string): Response {
  c.header("Content-Type", contentType);
  c.header("Cache-Control", CACHE_CONTROL);
  return c.body(body);
}

export function registerAgentSite(app: Hono<AppEnv>): void {
  for (const route of ["/", "/agent"]) {
    app.get(route, (c) => {
      const here = origin(c);
      const page = sitePages(here).find((candidate) => candidate.route === route);
      if (page === undefined) {
        throw new Error(`No public page for ${route}.`);
      }
      const mirror = mirrorRoute(route);
      c.header("Vary", "Accept");
      c.header("Link", `</llms.txt>; rel="describedby"; type="text/plain"`);
      c.header("Link", `<${mirror}>; rel="alternate"; type="text/markdown"`, { append: true });
      if (prefersMarkdown(c.req.header("Accept"))) {
        const file = agentSiteFiles(here).get(mirror);
        if (file !== undefined) {
          return send(c, file.body, file.contentType);
        }
      }
      c.header("Content-Security-Policy", SITE_PAGE_CSP);
      return send(c, renderSitePage(here, page), "text/html; charset=utf-8");
    });
  }

  // The file routes don't depend on the origin; any origin lists them.
  for (const route of agentSiteFiles("http://localhost").keys()) {
    app.get(route, (c) => {
      const file = agentSiteFiles(origin(c)).get(route);
      if (file === undefined) {
        throw new Error(`The agent-readable site has no ${route}.`);
      }
      return send(c, file.body, file.contentType);
    });
  }
}
