import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { ApiError, type ErrorBody } from "../src/errors.ts";
import {
  applyInput,
  diffFields,
  type IdeaFields,
  LIMITS,
  parseFilters,
  parseIdeaInput,
  summarize,
} from "../src/ideas.ts";
import { API_KEY_POLICY } from "../src/rate-limit.ts";
import { testEnv } from "./helpers.ts";

function fieldError(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) {
      return `${error.code} ${error.field ?? ""}`;
    }
    throw error;
  }
  throw new Error("Expected an error.");
}

const BASE: IdeaFields = {
  title: "Plant shop",
  pitch: "",
  status: "idea",
  tags: [],
  notes: "",
  next_step: "",
  links: [],
};

describe("idea input (SPEC rule 6)", () => {
  it("needs a title of 1 to 120 characters on create", () => {
    expect(fieldError(() => parseIdeaInput({}, "create"))).toBe("invalid_field title");
    expect(fieldError(() => parseIdeaInput({ title: "   " }, "create"))).toBe(
      "invalid_field title",
    );
    expect(fieldError(() => parseIdeaInput({ title: "x".repeat(121) }, "create"))).toBe(
      "invalid_field title",
    );
    expect(parseIdeaInput({ title: "x".repeat(120) }, "create").title).toHaveLength(120);
  });

  it("counts characters as code points, the way Postgres does", () => {
    const emoji = "\u{1F331}".repeat(120);
    expect(parseIdeaInput({ title: emoji }, "create").title).toBe(emoji);
  });

  it("limits the pitch to 280 characters", () => {
    expect(fieldError(() => parseIdeaInput({ pitch: "p".repeat(281) }, "update"))).toBe(
      "invalid_field pitch",
    );
    expect(parseIdeaInput({ pitch: "p".repeat(280) }, "update").pitch).toHaveLength(280);
  });

  it("limits notes and next step to 20,000 characters together", () => {
    const half = "n".repeat(LIMITS.notesAndNextStep / 2);
    expect(applyInput(BASE, { notes: half, next_step: half }).notes).toBe(half);
    expect(fieldError(() => applyInput({ ...BASE, next_step: half }, { notes: `${half}n` }))).toBe(
      "invalid_field notes",
    );
    expect(fieldError(() => applyInput({ ...BASE, notes: half }, { next_step: `${half}n` }))).toBe(
      "invalid_field next_step",
    );
  });

  it("stores tags trimmed, lowercased and once each, up to 20 of 1 to 32 characters", () => {
    expect(parseIdeaInput({ tags: [" Music ", "music", "FGC"] }, "update").tags).toEqual([
      "music",
      "fgc",
    ]);
    const many = Array.from({ length: 21 }, (_, index) => `t${index}`);
    expect(fieldError(() => parseIdeaInput({ tags: many }, "update"))).toBe("invalid_field tags");
    expect(fieldError(() => parseIdeaInput({ tags: ["x".repeat(33)] }, "update"))).toBe(
      "invalid_field tags[0]",
    );
    expect(fieldError(() => parseIdeaInput({ tags: ["ok", " "] }, "update"))).toBe(
      "invalid_field tags[1]",
    );
  });

  it("takes up to 20 links with a 1 to 40 character label and an http(s) URL", () => {
    expect(
      parseIdeaInput({ links: [{ label: " Live ", url: "https://example.com/a" }] }, "update")
        .links,
    ).toEqual([{ label: "Live", url: "https://example.com/a" }]);
    const link = { label: "Doc", url: "https://example.com" };
    expect(fieldError(() => parseIdeaInput({ links: Array(21).fill(link) }, "update"))).toBe(
      "invalid_field links",
    );
    expect(
      fieldError(() => parseIdeaInput({ links: [{ ...link, label: "l".repeat(41) }] }, "update")),
    ).toBe("invalid_field links[0].label");
    expect(
      fieldError(() =>
        parseIdeaInput({ links: [{ ...link, url: "javascript:alert(1)" }] }, "update"),
      ),
    ).toBe("invalid_field links[0].url");
    expect(fieldError(() => parseIdeaInput({ links: [{ ...link, url: "nope" }] }, "update"))).toBe(
      "invalid_field links[0].url",
    );
    expect(fieldError(() => parseIdeaInput({ links: [{ ...link, extra: 1 }] }, "update"))).toBe(
      "invalid_field links[0].extra",
    );
  });

  it("accepts only the five statuses", () => {
    expect(parseIdeaInput({ status: "in_progress" }, "update").status).toBe("in_progress");
    expect(fieldError(() => parseIdeaInput({ status: "live" }, "update"))).toBe(
      "invalid_field status",
    );
  });

  it("refuses unknown fields, empty updates and bodies that aren't objects", () => {
    expect(fieldError(() => parseIdeaInput({ title: "a", owner_id: "x" }, "create"))).toBe(
      "invalid_field owner_id",
    );
    expect(fieldError(() => parseIdeaInput({}, "update"))).toBe("invalid_field body");
    expect(fieldError(() => parseIdeaInput([], "create"))).toBe("invalid_field body");
  });

  it("clears pitch, notes, next step, tags and links when sent null", () => {
    expect(
      parseIdeaInput(
        { pitch: null, notes: null, next_step: null, tags: null, links: null },
        "update",
      ),
    ).toEqual({ pitch: "", notes: "", next_step: "", tags: [], links: [] });
  });
});

describe("list filters", () => {
  const none = { status: undefined, tag: undefined, q: undefined, not_built: undefined };

  it("parses status, tag, q and not_built", () => {
    expect(
      parseFilters({ status: "planned", tag: " Music ", q: " 50% ", not_built: "true" }),
    ).toEqual({ status: "planned", tag: "music", q: "50%", notBuilt: true });
    expect(parseFilters({ ...none, not_built: "false" })).toEqual({});
    expect(parseFilters(none)).toEqual({});
  });

  it("names the bad parameter", () => {
    expect(fieldError(() => parseFilters({ ...none, status: "live" }))).toBe(
      "invalid_field status",
    );
    expect(fieldError(() => parseFilters({ ...none, not_built: "yes" }))).toBe(
      "invalid_field not_built",
    );
    expect(fieldError(() => parseFilters({ ...none, q: "q".repeat(201) }))).toBe("invalid_field q");
    expect(fieldError(() => parseFilters({ ...none, tag: "x".repeat(33) }))).toBe(
      "invalid_field tag",
    );
  });
});

describe("Changes (SPEC rule 6)", () => {
  it("record a new idea's title and every field set away from its default", () => {
    expect(diffFields(null, { ...BASE, tags: ["music"] })).toEqual({
      title: { from: null, to: "Plant shop" },
      tags: { from: null, to: ["music"] },
    });
    expect(summarize(null, BASE)).toBe('Created "Plant shop".');
  });

  it("record only the fields that changed, with before and after", () => {
    const after = { ...BASE, status: "dropped" as const, next_step: "Nothing" };
    expect(diffFields(BASE, after)).toEqual({
      status: { from: "idea", to: "dropped" },
      next_step: { from: "", to: "Nothing" },
    });
    expect(summarize(BASE, after)).toBe("Changed status to Dropped and next step.");
    expect(diffFields(BASE, { ...BASE })).toEqual({});
  });
});

describe("ideas routes without a valid key", () => {
  it("answer 401 before reading anything", async () => {
    for (const [method, path] of [
      ["GET", "/api/ideas"],
      ["POST", "/api/ideas"],
      ["GET", "/api/ideas/00000000-0000-4000-8000-000000000000"],
      ["PATCH", "/api/ideas/00000000-0000-4000-8000-000000000000"],
      ["GET", "/api/ideas/00000000-0000-4000-8000-000000000000/changes"],
      ["DELETE", "/api/ideas/00000000-0000-4000-8000-000000000000"],
    ] as const) {
      const response = await createApp().request(path, { method }, testEnv());
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(((await response.json()) as ErrorBody).error.code).toBe("unauthorized");
    }
  });
});

describe("API rate limit (SPEC rule 9)", () => {
  it("is 120 requests per key per minute", () => {
    expect(API_KEY_POLICY).toEqual({ maxAttempts: 120, windowMs: 60_000 });
  });
});
