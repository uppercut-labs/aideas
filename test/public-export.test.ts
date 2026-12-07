import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findForbidden,
  findValues,
  isPublic,
  PRIVATE_TERMS,
  privateTerms,
  publicManifest,
  secretValues,
} from "../scripts/public-export.ts";

const root = join(import.meta.dirname, "..");

describe("the public copy (AID-009, RELEASING.md)", () => {
  it("leaves out the planning documents, the owner's notes and the private terms", () => {
    for (const path of [
      "docs/PROJECT.md",
      "docs/LEFTOVERS.md",
      "docs/PREREQUISITES.md",
      "docs/OPERATIONS.md",
      "docs/LESSONS.md",
      "docs/tickets/AID-009-release.md",
      "docs/grill/index.html",
      PRIVATE_TERMS,
      "scripts/grok-leg.ts",
    ]) {
      expect(isPublic(path), path).toBe(false);
    }
    for (const path of ["README.md", "docs/SPEC.md", "docs/ADR.md", "src/app.ts", "LICENSE"]) {
      expect(isPublic(path), path).toBe(true);
    }
  });

  it("finds secrets, home folders and spending details, with their lines", () => {
    const text = [
      "fine",
      `token ghp_${"a".repeat(30)}`,
      "C:\\Users\\someone\\x",
      `our Free ${"plan"} allows it`,
      `${"postgres"}://user:${"p".repeat(8)}@host/db`,
    ].join("\n");
    expect(findForbidden("x.md", text).map((f) => `${f.line} ${f.what}`)).toEqual([
      "2 GitHub token",
      "3 a home folder",
      "4 a plan or spending detail",
      "5 database URL with a password",
    ]);
  });

  it("finds the owner's own terms from the private terms file's format", () => {
    const terms = privateTerms(
      JSON.stringify([{ name: "a name", pattern: "\\bAlex\\b", flags: "i" }]),
    );
    expect(findForbidden("x.md", "by alex\nby Alexandra", terms)).toEqual([
      { path: "x.md", line: 1, what: "a name" },
    ]);
    expect(() => privateTerms("{}")).toThrow("JSON array");
  });

  it("names a leaked env value without printing it, and skips public identifiers", () => {
    const values = secretValues(
      'A_KEY="abcdefghijklmnop"\nSHORT=abc\n# C=commented-out-value\nCLOUDFLARE_ACCOUNT_ID=0123456789abcdef\n',
    );
    expect([...values.keys()]).toEqual(["A_KEY"]);
    const findings = findValues("x.ts", "one\nkey abcdefghijklmnop", values);
    expect(findings).toEqual([{ path: "x.ts", line: 2, what: "the value of A_KEY" }]);
    expect(JSON.stringify(findings)).not.toContain("abcdefghijklmnop");
  });

  it("drops the npm scripts that run private files", () => {
    const manifest = JSON.parse(
      publicManifest(JSON.stringify({ scripts: { check: "x", "e2e:grok": "y" } })),
    );
    expect(manifest.scripts).toEqual({ check: "x" });
  });

  it("publishes nothing it forbids in its own source", () => {
    const own = readFileSync(join(root, "scripts", "public-export.ts"), "utf8");
    expect(findForbidden("scripts/public-export.ts", own)).toEqual([]);
  });
});
