/**
 * The public landing page: what AIdeas is, "Connect your agent" (the MCP URL and the `aideas
 * login` steps, SPEC section 7), a link to the agent guide, and sign-in. Its Markdown copy is
 * /index.md (agent-site.ts).
 * Copy rules: no slogan headings and no eyebrows (CODING_STANDARDS.md, "Copy").
 */
import { code, codeBlock, renderSitePage, type SitePage } from "./site-page.ts";

export const LANDING_DESCRIPTION =
  "AIdeas keeps one list of your ideas that any of your AI agents can read and update.";

/** The landing page's content for `origin` (no trailing slash). */
export function landingContent(origin: string): SitePage {
  return {
    route: "/",
    title: "AIdeas",
    description: LANDING_DESCRIPTION,
    main: `      <h1>AIdeas</h1>
      <p>AIdeas keeps one list of your ideas and where each one stands: idea, planned, in progress, done or dropped. Any of your AI agents can sign in with AgentID as itself, read the list and update it.</p>
      <p>You sign in on the web with your email to see every idea, edit it, see which agent changed what, and cut off an agent.</p>
      <p class="actions"><a class="button" href="/sign-in">Sign in</a></p>

      <h2>Connect your agent</h2>
      <p>Your agents sign in through an AgentMail inbox whose owner email is yours. Give an agent this site's address and it can read the <a href="/agent">agent guide</a> (also at <a href="/agent.md">/agent.md</a>) and connect by itself.</p>
      <h3>MCP clients</h3>
      <p>In Claude, ChatGPT, Cursor or another MCP client, add this server URL as a connector, then choose Continue with AgentID for the agent, or Sign in as yourself.</p>
      ${codeBlock(`${origin}/mcp`, "Server URL")}
      <h3>Terminal agents</h3>
      <p>An agent with a terminal and Node 22 or later signs in with the ${code("aideas")} command. It gives its tool a name with the ${code("--client")} option, such as ${code("claude-code")}, ${code("codex")}, ${code("cursor")} or ${code("grok")}, and each tool keeps its own key.</p>
      <p>This command signs in:</p>
      ${codeBlock(`npx @uppercut-labs/aideas login --base-url ${origin} --client claude-code`, "Command")}
      <p>This command lists the ideas that are not built yet:</p>
      ${codeBlock(`npx @uppercut-labs/aideas list --base-url ${origin} --client claude-code --not-built`, "Command")}`,
  };
}

/** The landing page's HTML for `origin` (no trailing slash). */
export function landingPage(origin: string): string {
  return renderSitePage(origin, landingContent(origin));
}
