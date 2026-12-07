/**
 * The MCP server behind `/mcp` (SPEC section 6, AID-005): `list_ideas`, `get_idea`,
 * `create_idea`, `update_idea` and `list_changes`, on the same domain layer as the REST API
 * (ideas.ts), so the rules, limits and Changes are the same. Each request gets a fresh server for
 * the grant's caller (Streamable HTTP, stateless). Agents can't delete; there is no delete tool.
 */
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { sql } from "./db.ts";
import type { Env } from "./env.ts";
import { ApiError } from "./errors.ts";
import {
  type Actor,
  createIdea,
  getIdea,
  LIMITS,
  listChanges,
  listIdeas,
  parseFilters,
  parseIdeaInput,
  STATUSES,
  updateIdea,
} from "./ideas.ts";
import type { KeyScope } from "./keys.ts";
import type { GrantActor } from "./mcp-grants.ts";
import { VERSION } from "./version.ts";

/** What the server tells a connecting client about AIdeas. */
export const MCP_INSTRUCTIONS =
  "AIdeas keeps one list of the owner's ideas, shared by all of the owner's agents and the owner on the web. " +
  "Use list_ideas with not_built: true to see what isn't built yet (status idea, planned or in_progress), " +
  "and suggest what to do next from each idea's next_step, notes and links. Every create and update is " +
  "recorded as a Change naming who made it. Agents can't delete ideas: set status to dropped instead.";

/** The Change actor for an edit made through a grant. */
export function grantChangeActor(actor: GrantActor): Actor {
  return actor.kind === "agent"
    ? { kind: "agent", ownerId: actor.owner.id, id: actor.agent.sub, client: actor.client }
    : { kind: "person", ownerId: actor.owner.id, id: actor.person.id };
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function result(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

/** An expected failure (SPEC rule 10's error body), returned as a tool error the model can read. */
function failure(error: ApiError): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(error.toBody()) }], isError: true };
}

/** Drops keys whose value is undefined, so only the fields the client sent reach the domain layer. */
function definedFields(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

const status = z
  .enum(STATUSES)
  .describe(
    "idea, planned, in_progress, done or dropped. Agents set dropped instead of deleting an idea.",
  );
const link = z.object({
  label: z.string().describe(`1 to ${LIMITS.linkLabel} characters, such as Live, Repo or Doc.`),
  url: z.string().describe("An https: or http: URL."),
});
const fields = {
  pitch: z
    .string()
    .nullable()
    .optional()
    .describe(`Up to ${LIMITS.pitch} characters; null clears it.`),
  status: status.optional(),
  tags: z
    .array(z.string())
    .nullable()
    .optional()
    .describe(
      `Up to ${LIMITS.tags} tags of 1 to ${LIMITS.tag} characters, stored lowercased. Replaces the tags.`,
    ),
  notes: z
    .string()
    .nullable()
    .optional()
    .describe("Free text; notes and next_step together are up to 20,000 characters."),
  next_step: z.string().nullable().optional().describe("The next thing to do for this idea."),
  links: z
    .array(link)
    .nullable()
    .optional()
    .describe(`Up to ${LIMITS.links} labelled links. Replaces the links.`),
};
const ideaId = z.string().describe("The idea's ID, from list_ideas or create_idea.");

/** Builds the MCP server for one request, acting as the grant's caller. */
export function buildMcpServer(env: Env, actor: GrantActor, scopes: readonly string[]): McpServer {
  const server = new McpServer(
    { name: "aideas", title: "AIdeas", version: VERSION },
    { instructions: MCP_INSTRUCTIONS, maxToolInputElements: 2000 },
  );

  /** Runs a tool body when the grant carries `scope`; expected failures become tool errors. */
  const run = async (scope: KeyScope, body: () => Promise<unknown>): Promise<ToolResult> => {
    try {
      if (!scopes.includes(scope) || !actor.scopes.includes(scope)) {
        throw new ApiError(403, "forbidden", `This MCP grant lacks the ${scope} scope.`);
      }
      return result(await body());
    } catch (error) {
      if (error instanceof ApiError) {
        return failure(error);
      }
      throw error;
    }
  };

  server.registerTool(
    "list_ideas",
    {
      title: "List ideas",
      description:
        "Lists the owner's ideas, most recently changed first, each with its links, next step and last change. " +
        "Filter by status, tag, a search text (q) or not_built (true: status idea, planned or in_progress).",
      inputSchema: z.object({
        status: status.optional(),
        tag: z.string().optional().describe("Only ideas with this tag."),
        q: z.string().optional().describe("Search title, pitch, notes, next step and tags."),
        not_built: z.boolean().optional().describe("true: only ideas not built yet."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) =>
      run("ideas:read", async () => {
        const filters = parseFilters({
          status: input.status,
          tag: input.tag,
          q: input.q,
          not_built: input.not_built === undefined ? undefined : String(input.not_built),
        });
        return { ideas: await listIdeas(sql(env), actor.owner.id, filters) };
      }),
  );

  server.registerTool(
    "get_idea",
    {
      title: "Get an idea",
      description: "Reads one idea with its links, notes, next step and last change.",
      inputSchema: z.object({ id: ideaId }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) => run("ideas:read", () => getIdea(sql(env), actor.owner.id, input.id)),
  );

  server.registerTool(
    "create_idea",
    {
      title: "Create an idea",
      description: `Adds an idea for the owner. title (1 to ${LIMITS.title} characters) is required; status defaults to idea. Records a Change naming you.`,
      inputSchema: z.object({
        title: z.string().describe(`1 to ${LIMITS.title} characters.`),
        ...fields,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) =>
      run("ideas:write", async () =>
        createIdea(
          sql(env),
          grantChangeActor(actor),
          parseIdeaInput(definedFields(input), "create"),
        ),
      ),
  );

  server.registerTool(
    "update_idea",
    {
      title: "Update an idea",
      description:
        "Changes the fields you send and leaves the rest; tags and links replace the old lists. " +
        "To drop an idea, set status to dropped (agents can't delete). Records a Change naming you.",
      inputSchema: z.object({
        id: ideaId,
        title: z.string().optional().describe(`1 to ${LIMITS.title} characters.`),
        ...fields,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id, ...input }) =>
      run("ideas:write", async () =>
        updateIdea(
          sql(env),
          grantChangeActor(actor),
          id,
          parseIdeaInput(definedFields(input), "update"),
        ),
      ),
  );

  server.registerTool(
    "list_changes",
    {
      title: "List an idea's changes",
      description:
        "The idea's Changes, newest first: what changed, when, and which agent (with its client label) or person made it.",
      inputSchema: z.object({ id: ideaId }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (input) =>
      run("ideas:read", async () => ({
        changes: await listChanges(sql(env), actor.owner.id, input.id),
      })),
  );

  return server;
}

/** Serves one MCP request (Streamable HTTP, JSON responses) as the grant's caller. */
export async function serveMcp(
  request: Request,
  env: Env,
  actor: GrantActor,
  scopes: readonly string[],
): Promise<Response> {
  const handler = createMcpHandler(() => buildMcpServer(env, actor, scopes), {
    responseMode: "json",
    maxRequestBodySize: 1_048_576,
    onerror: (error) => {
      console.error(JSON.stringify({ event: "mcp_error", path: "/mcp", message: error.message }));
    },
  });
  return handler.fetch(request);
}
