/**
 * The ideas REST API (SPEC section 6), for agents on an agent key and for the person on their
 * session cookie:
 *
 *   GET    /api/ideas?status=&tag=&q=&not_built=true   list, with links, next step, last change
 *   POST   /api/ideas                                   create (201)
 *   GET    /api/ideas/:id
 *   PATCH  /api/ideas/:id                               change any fields; links and tags replace
 *   GET    /api/ideas/:id/changes                       the idea's Changes, newest first
 *   DELETE /api/ideas/:id                               the person: soft delete (SPEC rule 7);
 *                                                       agents: 403, they set status dropped
 *
 * Agents' reads need `ideas:read` and writes `ideas:write`. Every request counts against the
 * caller's rate limit (requireCaller). The rules themselves live in ideas.ts.
 */
import { BodyError, readBodyJson } from "@uppercut-labs/read-body-with-size-limit";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { type CallerDeps, changeActor, requireCaller, requireScope } from "./callers.ts";
import { sql } from "./db.ts";
import type { AppEnv } from "./env.ts";
import { ApiError } from "./errors.ts";
import {
  createIdea,
  deleteIdea,
  getIdea,
  listChanges,
  listIdeas,
  parseFilters,
  parseIdeaInput,
  updateIdea,
} from "./ideas.ts";

/**
 * Largest idea body accepted. 20,000 characters of notes can take 6 bytes each as JSON escapes;
 * 256 KiB leaves room for the other fields and refuses anything bigger before it is read.
 */
export const IDEA_BODY_MAX_BYTES = 262_144;

async function readIdeaBody(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await readBodyJson(c.req.raw, { maxBytes: IDEA_BODY_MAX_BYTES, allowMissing: false });
  } catch (error) {
    if (error instanceof BodyError) {
      const message =
        error.code === "body_too_large"
          ? `The body is larger than ${IDEA_BODY_MAX_BYTES} bytes.`
          : `Send a JSON object with Content-Type: application/json (${error.code}).`;
      throw new ApiError(error.status, "invalid_field", message, "body");
    }
    throw error;
  }
}

export function registerIdeas(app: Hono<AppEnv>, deps: CallerDeps): void {
  // Each route names its middleware, so a request is authenticated and counted exactly once.
  const auth = requireCaller(deps);
  const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  };

  app.get("/api/ideas", auth, noStore, async (c) => {
    const caller = c.get("caller");
    requireScope(caller, "ideas:read");
    const filters = parseFilters({
      status: c.req.query("status"),
      tag: c.req.query("tag"),
      q: c.req.query("q"),
      not_built: c.req.query("not_built"),
    });
    return c.json({ ideas: await listIdeas(sql(c.env), caller.owner.id, filters) });
  });

  app.post("/api/ideas", auth, noStore, async (c) => {
    const caller = c.get("caller");
    requireScope(caller, "ideas:write");
    const input = parseIdeaInput(await readIdeaBody(c), "create");
    const idea = await createIdea(sql(c.env), changeActor(caller), input);
    c.header("Location", `/api/ideas/${idea.id}`);
    return c.json(idea, 201);
  });

  app.get("/api/ideas/:id", auth, noStore, async (c) => {
    const caller = c.get("caller");
    requireScope(caller, "ideas:read");
    return c.json(await getIdea(sql(c.env), caller.owner.id, c.req.param("id")));
  });

  app.patch("/api/ideas/:id", auth, noStore, async (c) => {
    const caller = c.get("caller");
    requireScope(caller, "ideas:write");
    const input = parseIdeaInput(await readIdeaBody(c), "update");
    return c.json(await updateIdea(sql(c.env), changeActor(caller), c.req.param("id"), input));
  });

  app.get("/api/ideas/:id/changes", auth, noStore, async (c) => {
    const caller = c.get("caller");
    requireScope(caller, "ideas:read");
    return c.json({ changes: await listChanges(sql(c.env), caller.owner.id, c.req.param("id")) });
  });

  // SPEC rule 7: agents can't delete. Only the person can, on the web, after confirming.
  app.delete("/api/ideas/:id", auth, noStore, async (c) => {
    const caller = c.get("caller");
    if (caller.kind === "agent") {
      throw new ApiError(
        403,
        "forbidden",
        'Agents can\'t delete ideas. Set "status" to "dropped" with PATCH instead; the owner can delete on the web.',
      );
    }
    return c.json(await deleteIdea(sql(c.env), changeActor(caller), c.req.param("id")));
  });
}
