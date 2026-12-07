/**
 * The agent guide's drift check (AID-006): reads /agent.md from a running AIdeas, finds every
 * route it documents (written as inline code, `METHOD /path`), and sends each one a request with
 * no credentials. A route answers when it gets anything but the "no such route" answers: a 404 or
 * 405 that isn't one of the app's own JSON errors, a JSON 404 with the unknown-endpoint message,
 * or a 5xx. It also checks /agent.md is Markdown and /llms.txt points to it.
 *
 * The requests change nothing: `POST /api/agent-login` is sent an invalid client label (400 before
 * any login is stored), and every other route refuses a request without credentials or a body.
 * Used by scripts/check-agent-guide.ts against a deployment and by the integration tests against
 * the app on a temporary database.
 */
import { NO_SUCH_ENDPOINT } from "../../src/errors.ts";

export interface DocumentedRoute {
  method: string;
  /** The path as documented, with `:name` parameters. */
  path: string;
}

export interface RouteResult {
  route: DocumentedRoute;
  status: number;
  /** Why the route counts as missing or broken; undefined when it answered. */
  problem?: string;
}

export interface GuideCheck {
  routes: DocumentedRoute[];
  results: RouteResult[];
  /** Everything wrong, one line each; empty when the guide and the site agree. */
  problems: string[];
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const ROUTE = /`(GET|POST|PATCH|PUT|DELETE) (\/[^`\s?]*)[^`]*`/g;

/** Values sent in place of path parameters: they never name a real resource. */
const PARAMETERS: Record<string, string> = {
  id: "00000000-0000-4000-8000-000000000000",
  sub: "drift-check-unknown-agent",
};

/** Bodies that make a route answer without storing anything. */
const BODIES: Record<string, unknown> = {
  "POST /api/agent-login": { client: "Not a client label!" },
};

/** Every route the guide documents, once each, in the order it first names them. */
export function documentedRoutes(markdown: string): DocumentedRoute[] {
  const seen = new Set<string>();
  const routes: DocumentedRoute[] = [];
  for (const match of markdown.matchAll(ROUTE)) {
    const [, method, path] = match;
    if (method === undefined || path === undefined) {
      continue;
    }
    const key = `${method} ${path}`;
    if (!seen.has(key)) {
      seen.add(key);
      routes.push({ method, path });
    }
  }
  return routes;
}

/** The path with each `:name` parameter filled in. */
export function concretePath(path: string): string {
  return path.replace(/:([A-Za-z_]+)/g, (_, name: string) => {
    const value = PARAMETERS[name];
    if (value === undefined) {
      throw new Error(`The drift check has no value for the path parameter :${name} in ${path}.`);
    }
    return encodeURIComponent(value);
  });
}

async function jsonError(response: Response): Promise<{ code?: unknown; message?: unknown }> {
  if (!(response.headers.get("content-type") ?? "").includes("application/json")) {
    return {};
  }
  const body: unknown = await response.json();
  if (typeof body === "object" && body !== null && "error" in body) {
    const error = body.error;
    if (typeof error === "object" && error !== null) {
      return error;
    }
  }
  return {};
}

/** Sends one documented route a request with no credentials and says whether it answered. */
export async function probeRoute(
  fetchFn: Fetch,
  baseUrl: string,
  route: DocumentedRoute,
): Promise<RouteResult> {
  const key = `${route.method} ${route.path}`;
  const hasBody = route.method === "POST" || route.method === "PATCH" || route.method === "PUT";
  const response = await fetchFn(`${baseUrl}${concretePath(route.path)}`, {
    method: route.method,
    redirect: "manual",
    headers: {
      Accept: "application/json",
      ...(hasBody ? { "Content-Type": "application/json" } : {}),
    },
    ...(hasBody ? { body: JSON.stringify(BODIES[key] ?? {}) } : {}),
  });
  const status = response.status;
  if (status >= 500) {
    return { route, status, problem: `${key} answered ${status}` };
  }
  if (status === 404 || status === 405) {
    const error = await jsonError(response);
    if (typeof error.code !== "string" || error.message === NO_SUCH_ENDPOINT) {
      return { route, status, problem: `${key} is not a route (${status})` };
    }
    return { route, status };
  }
  await response.body?.cancel();
  return { route, status };
}

/** Checks the guide served at `baseUrl` (no trailing slash) against the routes it documents. */
export async function checkAgentGuide(fetchFn: Fetch, baseUrl: string): Promise<GuideCheck> {
  const problems: string[] = [];
  const guide = await fetchFn(`${baseUrl}/agent.md`, { headers: { Accept: "text/markdown" } });
  const type = guide.headers.get("content-type") ?? "";
  if (guide.status !== 200 || !type.startsWith("text/markdown")) {
    return {
      routes: [],
      results: [],
      problems: [
        `GET /agent.md answered ${guide.status}${type === "" ? "" : ` ${type}`}, not 200 text/markdown`,
      ],
    };
  }
  const markdown = await guide.text();
  const llms = await fetchFn(`${baseUrl}/llms.txt`);
  const llmsText = await llms.text();
  if (llms.status !== 200 || !llmsText.includes(`(${baseUrl}/agent.md)`)) {
    problems.push(`GET /llms.txt (${llms.status}) does not link ${baseUrl}/agent.md`);
  }
  const routes = documentedRoutes(markdown);
  if (routes.length === 0) {
    problems.push("/agent.md documents no routes");
  }
  const results: RouteResult[] = [];
  for (const route of routes) {
    const result = await probeRoute(fetchFn, baseUrl, route);
    results.push(result);
    if (result.problem !== undefined) {
      problems.push(result.problem);
    }
  }
  return { routes, results, problems };
}
