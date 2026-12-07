import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listMigrations, SPEC_TABLES } from "../scripts/lib/migrations.ts";

const made: string[] = [];
function tempMigrations(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "aideas-migrations-"));
  made.push(dir);
  for (const [name, sql] of Object.entries(files)) {
    writeFileSync(join(dir, name), sql);
  }
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("the migrations in migrations/", () => {
  const migrations = listMigrations();
  const allSql = migrations.map((migration) => migration.sql).join("\n");

  it("are numbered from 0001 without gaps", () => {
    expect(migrations.length).toBeGreaterThan(0);
    expect(migrations[0]?.name).toMatch(/^0001_/);
  });

  it.each(SPEC_TABLES)("create the SPEC table %s", (table) => {
    expect(allSql).toMatch(new RegExp(`create table ${table} \\(`));
  });

  it("allow exactly the five statuses from SPEC rule 6", () => {
    expect(allSql).toContain(
      "check (status in ('idea', 'planned', 'in_progress', 'done', 'dropped'))",
    );
  });
});

describe("listMigrations", () => {
  it("rejects a badly named file", () => {
    const dir = tempMigrations({ "0001_ok.sql": "", "2_bad.sql": "" });
    expect(() => listMigrations(dir)).toThrow(/must look like 0001_short_name.sql/);
  });

  it("rejects a gap in the numbering", () => {
    const dir = tempMigrations({ "0001_one.sql": "", "0003_three.sql": "" });
    expect(() => listMigrations(dir)).toThrow(/should be numbered 0002/);
  });

  it("gives an edited file a different checksum", () => {
    const before = listMigrations(tempMigrations({ "0001_one.sql": "select 1;" }));
    const after = listMigrations(tempMigrations({ "0001_one.sql": "select 2;" }));
    expect(before[0]?.checksum).not.toBe(after[0]?.checksum);
  });
});
