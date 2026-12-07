import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/version.ts";

const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as {
  version: string;
  engines: { node: string };
};

describe("version", () => {
  it("matches package.json", () => {
    expect(VERSION).toBe(pkg.version);
  });

  it("is the same for the app, the web app and the CLI (AID-009)", () => {
    for (const manifest of ["web/package.json", "cli/package.json"]) {
      const other = JSON.parse(readFileSync(join(import.meta.dirname, "..", manifest), "utf8")) as {
        version: string;
      };
      expect(other.version, manifest).toBe(VERSION);
    }
  });

  it("is 1.x or later: nothing ships below 1.0.0", () => {
    const major = Number(VERSION.split(".")[0]);
    expect(major).toBeGreaterThanOrEqual(1);
  });
});

describe("Node version pin", () => {
  it("pins Node 24 in .nvmrc and engines", () => {
    expect(readFileSync(join(import.meta.dirname, "..", ".nvmrc"), "utf8").trim()).toBe("24");
    expect(pkg.engines.node).toMatch(/^>=24\.\d+\.\d+ <25$/);
  });
});
