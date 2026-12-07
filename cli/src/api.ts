/**
 * A small client for the AIdeas REST API (SPEC section 6). Every error the server sends arrives
 * as `{ error: { code, message } }` (SPEC rule 10) and becomes an ApiError here.
 */
import { BodyError, readBodyJson, readBodyText } from "@uppercut-labs/read-body-with-size-limit";

/** Responses larger than this are refused rather than buffered. */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export const STATUSES = ["idea", "planned", "in_progress", "done", "dropped"] as const;
export type Status = (typeof STATUSES)[number];

export interface Link {
  label: string;
  url: string;
}

export interface Idea {
  id: string;
  title: string;
  pitch: string;
  status: Status;
  tags: string[];
  notes: string;
  next_step: string;
  links: Link[];
  not_built: boolean;
  created_at: string;
  updated_at: string;
}

export interface Started {
  login_url: string;
  poll_secret: string;
  expires_in: number;
}

export type PollResult =
  | { status: "pending" }
  | { status: "collected" }
  | {
      status: "complete";
      agent_key: string;
      agent: { sub: string; email: string; name: string | null; owner_email: string };
      /** The key's client label (ADR-015); absent from servers that predate labels. */
      client?: string;
      key_expires_at?: string;
    };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | undefined;

  constructor(status: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export type Fetch = typeof fetch;

export interface ApiOptions {
  baseUrl: URL;
  key?: string;
  fetch?: Fetch;
  userAgent: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class Api {
  private readonly options: ApiOptions;
  private readonly fetchImpl: Fetch;

  constructor(options: ApiOptions) {
    this.options = options;
    this.fetchImpl = options.fetch ?? fetch;
  }

  get origin(): string {
    return this.options.baseUrl.origin;
  }

  private async send(
    method: string,
    path: string,
    body?: unknown,
    accept = "application/json",
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: accept,
      "User-Agent": this.options.userAgent,
    };
    if (this.options.key !== undefined) {
      headers["Authorization"] = `Bearer ${this.options.key}`;
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const url = new URL(path, this.options.baseUrl);
    try {
      return await this.fetchImpl(url, {
        method,
        headers,
        redirect: "error",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      const reason = error instanceof Error ? (error.cause ?? error).toString() : String(error);
      throw new ApiError(0, "network_error", `Could not reach ${this.origin}: ${reason}`);
    }
  }

  /** Sends a request and returns its JSON body, or throws the server's error as an ApiError. */
  async json(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.send(method, path, body);
    let parsed: unknown;
    try {
      parsed = await readBodyJson(response, { maxBytes: MAX_RESPONSE_BYTES });
    } catch (error) {
      if (!(error instanceof BodyError)) {
        throw error;
      }
      throw new ApiError(
        response.status,
        "unexpected_response",
        `${method} ${path} answered HTTP ${response.status} without a JSON body (${error.code}).`,
      );
    }
    if (!response.ok) {
      const detail = isRecord(parsed) && isRecord(parsed["error"]) ? parsed["error"] : {};
      const code = typeof detail["code"] === "string" ? detail["code"] : "http_error";
      const message =
        typeof detail["message"] === "string"
          ? detail["message"]
          : `${method} ${path} answered HTTP ${response.status}.`;
      const retryAfter = Number(response.headers.get("Retry-After"));
      throw new ApiError(
        response.status,
        code,
        message,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
      );
    }
    return parsed;
  }

  /** GETs a text document such as /agent.md. */
  async text(path: string): Promise<string> {
    const response = await this.send("GET", path, undefined, "text/markdown, text/plain");
    if (!response.ok) {
      throw new ApiError(
        response.status,
        response.status === 404 ? "not_found" : "http_error",
        `GET ${new URL(path, this.options.baseUrl)} answered HTTP ${response.status}.`,
      );
    }
    return readBodyText(response, { maxBytes: MAX_RESPONSE_BYTES });
  }

  /** Starts an agent login, labelled with the tool's client label when there is one (ADR-015). */
  async startLogin(client?: string): Promise<Started> {
    const body = await this.json(
      "POST",
      "/api/agent-login",
      client === undefined ? undefined : { client },
    );
    if (
      !isRecord(body) ||
      typeof body["login_url"] !== "string" ||
      typeof body["poll_secret"] !== "string" ||
      typeof body["expires_in"] !== "number"
    ) {
      throw unexpected("POST /api/agent-login");
    }
    return {
      login_url: body["login_url"],
      poll_secret: body["poll_secret"],
      expires_in: body["expires_in"],
    };
  }

  async poll(pollSecret: string): Promise<PollResult> {
    const body = await this.json("POST", "/api/agent-login/poll", { poll_secret: pollSecret });
    if (!isRecord(body)) {
      throw unexpected("POST /api/agent-login/poll");
    }
    if (body["status"] === "pending" || body["status"] === "collected") {
      return { status: body["status"] };
    }
    const agent = body["agent"];
    if (
      body["status"] !== "complete" ||
      typeof body["agent_key"] !== "string" ||
      !isRecord(agent) ||
      typeof agent["sub"] !== "string" ||
      typeof agent["email"] !== "string" ||
      typeof agent["owner_email"] !== "string"
    ) {
      throw unexpected("POST /api/agent-login/poll");
    }
    return {
      status: "complete",
      agent_key: body["agent_key"],
      agent: {
        sub: agent["sub"],
        email: agent["email"],
        name: typeof agent["name"] === "string" ? agent["name"] : null,
        owner_email: agent["owner_email"],
      },
      ...(typeof body["client"] === "string" ? { client: body["client"] } : {}),
      ...(typeof body["key_expires_at"] === "string"
        ? { key_expires_at: body["key_expires_at"] }
        : {}),
    };
  }

  async listIdeas(query: URLSearchParams): Promise<{ body: unknown; ideas: Idea[] }> {
    const search = query.toString();
    const body = await this.json("GET", `/api/ideas${search === "" ? "" : `?${search}`}`);
    if (!isRecord(body) || !Array.isArray(body["ideas"])) {
      throw unexpected("GET /api/ideas");
    }
    return { body, ideas: body["ideas"].map((idea) => parseIdea(idea, "GET /api/ideas")) };
  }

  async createIdea(fields: Record<string, unknown>): Promise<{ body: unknown; idea: Idea }> {
    const body = await this.json("POST", "/api/ideas", fields);
    return { body, idea: parseIdea(body, "POST /api/ideas") };
  }

  async updateIdea(
    id: string,
    fields: Record<string, unknown>,
  ): Promise<{ body: unknown; idea: Idea }> {
    const body = await this.json("PATCH", `/api/ideas/${encodeURIComponent(id)}`, fields);
    return { body, idea: parseIdea(body, "PATCH /api/ideas/:id") };
  }
}

function unexpected(what: string): ApiError {
  return new ApiError(0, "unexpected_response", `${what} answered in an unexpected shape.`);
}

function isStatus(value: unknown): value is Status {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

/** Checks the fields the CLI shows; the JSON output passes the server's body through as is. */
export function parseIdea(value: unknown, what: string): Idea {
  if (
    !isRecord(value) ||
    typeof value["id"] !== "string" ||
    typeof value["title"] !== "string" ||
    !isStatus(value["status"])
  ) {
    throw unexpected(what);
  }
  const text = (field: string): string => {
    const item = value[field];
    return typeof item === "string" ? item : "";
  };
  const links = Array.isArray(value["links"])
    ? value["links"].flatMap((link) =>
        isRecord(link) && typeof link["label"] === "string" && typeof link["url"] === "string"
          ? [{ label: link["label"], url: link["url"] }]
          : [],
      )
    : [];
  return {
    id: value["id"],
    title: value["title"],
    pitch: text("pitch"),
    status: value["status"],
    tags: strings(value["tags"]),
    notes: text("notes"),
    next_step: text("next_step"),
    links,
    not_built: value["not_built"] === true,
    created_at: text("created_at"),
    updated_at: text("updated_at"),
  };
}
