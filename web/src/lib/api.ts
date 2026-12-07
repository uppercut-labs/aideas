/**
 * The JSON API the web app uses (SPEC section 6), on the person's session cookie. The types
 * mirror src/ideas.ts and src/agents.ts in the Worker; keep them in step.
 */

export const STATUSES = ["idea", "planned", "in_progress", "done", "dropped"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABELS: Record<Status, string> = {
  idea: "Idea",
  planned: "Planned",
  in_progress: "In progress",
  done: "Done",
  dropped: "Dropped",
};

/** SPEC rule 6. */
export const LIMITS = {
  title: 120,
  pitch: 280,
  notesAndNextStep: 20_000,
  tags: 20,
  tag: 32,
  links: 20,
  linkLabel: 40,
} as const;

export interface Link {
  label: string;
  url: string;
}

/** An agent's `client` is the label of the tool whose key made the change (ADR-015). */
export type ChangeActor =
  | { kind: "agent"; sub: string; email: string | null; name: string | null; client: string | null }
  | { kind: "person"; email: string | null };

export interface Change {
  id: string;
  idea_id: string;
  at: string;
  actor: ChangeActor;
  summary: string;
  diff: Record<string, { from: unknown; to: unknown }>;
}

export interface IdeaFields {
  title: string;
  pitch: string;
  status: Status;
  tags: string[];
  notes: string;
  next_step: string;
  links: Link[];
}

export interface Idea extends IdeaFields {
  id: string;
  not_built: boolean;
  created_at: string;
  updated_at: string;
  last_change: Change | null;
}

/** A working agent key, labelled with the tool that signed in for it (ADR-015). */
export interface AgentKey {
  id: string;
  client: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
}

/** A working MCP grant (AID-005), labelled with the MCP client's registered name (ADR-015). */
export interface McpGrant {
  id: string;
  client: string;
  oauth_client_name: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
}

/** GET /api/agents: the owner's agents, and the MCP grants the person made for themselves. */
export interface AgentsPageData {
  agents: Agent[];
  person_grants: McpGrant[];
}

export interface Agent {
  sub: string;
  email: string;
  name: string | null;
  first_seen_at: string;
  last_seen_at: string;
  cut_off_at: string | null;
  key_expires_at: string | null;
  keys: AgentKey[];
  grants: McpGrant[];
}

export interface Me {
  owner: { email: string };
  person?: { email: string };
}

/** An API error: `{ error: { code, message, field? } }` (SPEC rule 10). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field: string | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    field?: string,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.field = field;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function toError(response: Response): Promise<ApiError> {
  const retry = Number(response.headers.get("Retry-After"));
  const retryAfter = Number.isFinite(retry) && retry > 0 ? retry : undefined;
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON (a gateway error page, for example): fall back to the status below.
    body = null;
  }
  const error = isRecord(body) && isRecord(body["error"]) ? body["error"] : null;
  if (error !== null && typeof error["message"] === "string") {
    return new ApiError(
      response.status,
      typeof error["code"] === "string" ? error["code"] : "error",
      error["message"],
      typeof error["field"] === "string" ? error["field"] : undefined,
      retryAfter,
    );
  }
  return new ApiError(
    response.status,
    "http_error",
    `The server answered ${response.status}.`,
    undefined,
    retryAfter,
  );
}

/** Sent when the session has ended, so the app can go back to sign-in. */
export const SIGNED_OUT_EVENT = "aideas:signed-out";

export async function api<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const init: RequestInit = {
    method,
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  };
  if (body !== undefined) {
    init.headers = { Accept: "application/json", "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(path, init);
  if (!response.ok) {
    const error = await toError(response);
    if (response.status === 401 && path !== "/api/me") {
      window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    }
    throw error;
  }
  return (await response.json()) as T;
}

export function ideasQuery(params: URLSearchParams): string {
  const query = new URLSearchParams();
  for (const name of ["q", "status", "tag", "not_built"]) {
    const value = params.get(name);
    if (value !== null && value !== "") {
      query.set(name, value);
    }
  }
  const text = query.toString();
  return text === "" ? "/api/ideas" : `/api/ideas?${text}`;
}

/**
 * Who made a change, in words: "You", or an agent's name (else its inbox) followed by the tool's
 * client label, as in "my-agents@agentmail.to (codex)". All of a person's tools may share one
 * inbox (ADR-015), so the label is what tells them apart.
 */
export function actorLabel(actor: ChangeActor, me: string | null): string {
  if (actor.kind === "person") {
    return actor.email !== null && actor.email === me ? "You" : (actor.email ?? "You");
  }
  const who = actor.name ?? actor.email ?? actor.sub;
  return actor.client === null ? who : `${who} (${actor.client})`;
}
