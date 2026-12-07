import { describe, expect, it } from "vitest";
import {
  CLIENT_LABEL_MAX,
  CLIENT_LABEL_PATTERN,
  clientLabelFromName,
  DEFAULT_CLIENT_LABEL,
  parseClientLabel,
} from "../src/client-label.ts";
import { ApiError } from "../src/errors.ts";

function fieldOf(value: unknown): string {
  try {
    parseClientLabel(value);
  } catch (error) {
    if (error instanceof ApiError) {
      return `${error.status} ${error.code} ${error.field}`;
    }
    throw error;
  }
  return "accepted";
}

// ADR-015: the label of the tool that signs in through the shared inbox.
describe("client labels (ADR-015)", () => {
  it("default to unlabeled when absent or null", () => {
    expect(DEFAULT_CLIENT_LABEL).toBe("unlabeled");
    expect(parseClientLabel(undefined)).toBe("unlabeled");
    expect(parseClientLabel(null)).toBe("unlabeled");
  });

  it("accept slugs, trimmed and lowercased", () => {
    expect(parseClientLabel("claude-code")).toBe("claude-code");
    expect(parseClientLabel(" Codex ")).toBe("codex");
    expect(parseClientLabel("cursor")).toBe("cursor");
    expect(parseClientLabel("grok")).toBe("grok");
    expect(parseClientLabel("mcp-client-2")).toBe("mcp-client-2");
    expect(parseClientLabel("x".repeat(CLIENT_LABEL_MAX))).toBe("x".repeat(32));
  });

  it("refuse anything else with 400 invalid_field on client", () => {
    for (const value of [
      "",
      "   ",
      "claude code",
      "claude_code",
      "-codex",
      "codex-",
      "a--b",
      "café",
      "x".repeat(CLIENT_LABEL_MAX + 1),
      7,
      true,
      ["codex"],
      { name: "codex" },
    ]) {
      expect(fieldOf(value), JSON.stringify(value)).toBe("400 invalid_field client");
    }
  });
});

// AID-005: the MCP connector labels a grant with the OAuth client's registered name.
describe("client labels from an MCP client's registered name (AID-005)", () => {
  it.each([
    ["Claude Code", "claude-code"],
    ["  Codex  ", "codex"],
    ["Cursor", "cursor"],
    ["MCP Inspector (v2.1)", "mcp-inspector-v2-1"],
    ["claude--code__cli", "claude-code-cli"],
    ["Zed-Editor", "zed-editor"],
  ])("turn %j into %j", (name, label) => {
    expect(clientLabelFromName(name)).toBe(label);
  });

  it("give unlabeled when no name or nothing usable is left", () => {
    expect(clientLabelFromName(undefined)).toBe(DEFAULT_CLIENT_LABEL);
    expect(clientLabelFromName("")).toBe(DEFAULT_CLIENT_LABEL);
    expect(clientLabelFromName("日本語 ✨")).toBe(DEFAULT_CLIENT_LABEL);
  });

  it("cut long names to 32 characters without a hyphen at the end", () => {
    const label = clientLabelFromName("A very long client name that keeps going and going");
    expect(label.length).toBeLessThanOrEqual(CLIENT_LABEL_MAX);
    expect(label).toBe("a-very-long-client-name-that-kee");
    expect(clientLabelFromName(`${"x".repeat(31)} y`)).toBe("x".repeat(31));
  });

  it("always give a label parseClientLabel and the database accept", () => {
    for (const name of ["Claude Code", "---", "a".repeat(80), "Hello, World!", "9 lives"]) {
      const label = clientLabelFromName(name);
      expect(label).toMatch(CLIENT_LABEL_PATTERN);
      expect(parseClientLabel(label)).toBe(label);
    }
  });
});
