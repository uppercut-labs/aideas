/**
 * Client labels (ADR-015). Every agent signs in through one shared AgentMail inbox, so AgentID
 * sees one agent; the client label says which tool signed in (`claude-code`, `codex`, `cursor`,
 * `grok`, ...). It is chosen by the agent when it starts a login, stored on its agent key, and
 * recorded on every Change the key makes.
 */
import { ApiError } from "./errors.ts";

/** What a login that names no client is labelled. */
export const DEFAULT_CLIENT_LABEL = "unlabeled";

export const CLIENT_LABEL_MAX = 32;

/** A lowercase slug: letters, digits and single hyphens between them (migration 0003). */
export const CLIENT_LABEL_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Reads a client label from a request: absent or null gives `unlabeled`; a string is trimmed and
 * lowercased, then must be a slug of 1 to 32 characters. Anything else is 400 invalid_field.
 */
export function parseClientLabel(value: unknown): string {
  if (value === undefined || value === null) {
    return DEFAULT_CLIENT_LABEL;
  }
  const label = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (label.length > CLIENT_LABEL_MAX || !CLIENT_LABEL_PATTERN.test(label)) {
    throw new ApiError(
      400,
      "invalid_field",
      `client must be 1 to ${CLIENT_LABEL_MAX} lowercase letters, digits and hyphens naming the tool that signs in, such as "claude-code" or "codex".`,
      "client",
    );
  }
  return label;
}

/**
 * Turns an MCP client's registered name (`client_name` in its Client ID Metadata Document or
 * dynamic registration) into a client label (ADR-015, AID-005): lowercased, each run of other
 * characters becomes one hyphen, no hyphen at either end, at most 32 characters. A name with
 * nothing left, or no name, gives `unlabeled`. "Claude Code" becomes `claude-code`.
 */
export function clientLabelFromName(name: string | undefined): string {
  const slug = (name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, CLIENT_LABEL_MAX)
    .replace(/-+$/, "");
  return slug === "" ? DEFAULT_CLIENT_LABEL : slug;
}
