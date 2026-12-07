import { describe, expect, it } from "vitest";
import { sql } from "../src/db.ts";
import { ApiError } from "../src/errors.ts";
import { testEnv } from "./helpers.ts";

describe("sql(env)", () => {
  it("fails with a clear internal_error when DATABASE_URL is missing", () => {
    expect(() => sql(testEnv())).toThrow(ApiError);
    expect(() => sql(testEnv())).toThrow(/DATABASE_URL is not set/);
  });

  it("returns a query function when DATABASE_URL is set", () => {
    const query = sql(testEnv({ DATABASE_URL: "postgresql://user:pass@example.invalid/db" }));
    expect(typeof query).toBe("function");
  });
});
