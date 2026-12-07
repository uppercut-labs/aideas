/**
 * Temporary Neon branches are deleted in every case (LEFTOVERS row 34), checked against a fake
 * Neon API: a branch whose setup fails after Neon made it, retries on network errors, a branch
 * that is already gone, and the integration run's sweep by run stamp.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Branch,
  createBranch,
  deleteBranch,
  deleteRunBranches,
  TEST_RUN_VARIABLE,
  temporaryBranchName,
} from "../scripts/lib/neon.ts";

interface Call {
  method: string;
  path: string;
}

/** A fake Neon API: `handle` answers each request; every call is recorded. */
function fakeNeon(handle: (call: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const call = { method: init?.method ?? "GET", path: url.pathname.replace(/^\/api\/v2/, "") };
    calls.push(call);
    return handle(call);
  });
  return calls;
}

const PROJECT = "/projects/shy-wave-37404480";
const MAIN: Branch = { id: "br-main", name: "main" };
const done = { operations: [{ id: "op-1", status: "finished" }] };
const finished = { operation: { id: "op-1", status: "finished" } };

beforeEach(() => {
  vi.stubEnv("NEON_API_KEY", "test-key");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("temporary Neon branches are always deleted (LEFTOVERS row 34)", () => {
  it("deletes a new branch when waiting for its setup fails, then rethrows", async () => {
    const made: Branch = { id: "br-new", name: "test-x-20261207-031500" };
    const calls = fakeNeon(({ method, path }) => {
      if (method === "GET" && path === `${PROJECT}/branches`) {
        return Response.json({ branches: [MAIN] });
      }
      if (method === "POST" && path === `${PROJECT}/branches`) {
        return Response.json({ branch: made, operations: [{ id: "op-1", status: "running" }] });
      }
      if (method === "GET" && path === `${PROJECT}/operations/op-1`) {
        throw new TypeError("fetch failed");
      }
      if (method === "DELETE" && path === `${PROJECT}/branches/br-new`) {
        return Response.json({ operations: [] });
      }
      return new Response("unexpected", { status: 500 });
    });
    await expect(createBranch(made.name)).rejects.toThrow("fetch failed");
    expect(calls.filter((call) => call.method === "DELETE")).toEqual([
      { method: "DELETE", path: `${PROJECT}/branches/br-new` },
    ]);
  });

  it("treats a branch that is already gone as deleted", async () => {
    fakeNeon(() => Response.json({ message: "not found" }, { status: 404 }));
    await expect(deleteBranch({ id: "br-gone", name: "gone" })).resolves.toBeUndefined();
  });

  it("retries a network error and a busy branch, then deletes", async () => {
    let attempts = 0;
    const calls = fakeNeon(({ method }) => {
      if (method !== "DELETE") {
        return Response.json(finished);
      }
      attempts += 1;
      if (attempts === 1) {
        throw new TypeError("fetch failed");
      }
      if (attempts === 2) {
        return Response.json({ message: "locked" }, { status: 423 });
      }
      return Response.json(done);
    });
    await deleteBranch({ id: "br-1", name: "test-1" }, { retryMs: 1 });
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(3);
  });

  it("gives up after the last attempt and throws, naming the status", async () => {
    fakeNeon(() => new Response("down", { status: 503 }));
    await expect(
      deleteBranch({ id: "br-1", name: "test-1" }, { attempts: 3, retryMs: 1 }),
    ).rejects.toThrow("503");
  });

  it("does not retry a refusal such as 403", async () => {
    const calls = fakeNeon(() => new Response("forbidden", { status: 403 }));
    await expect(deleteBranch({ id: "br-1", name: "test-1" }, { retryMs: 1 })).rejects.toThrow(
      "403",
    );
    expect(calls).toHaveLength(1);
  });

  it("names branches after the integration run, and sweeps only that run's branches", async () => {
    vi.stubEnv(TEST_RUN_VARIABLE, "20261207-031500");
    expect(temporaryBranchName("test-ideas-api")).toBe("test-ideas-api-20261207-031500");
    const branches: Branch[] = [
      MAIN,
      { id: "br-preview", name: "preview" },
      { id: "br-mine", name: "test-ideas-api-20261207-031500" },
      { id: "br-other-run", name: "test-ideas-api-20261207-040000" },
      { id: "br-check", name: "check-migrations-20261207-031501" },
    ];
    const calls = fakeNeon(({ method, path }) => {
      if (method === "GET" && path.endsWith("/branches")) {
        return Response.json({ branches });
      }
      return method === "GET" ? Response.json(finished) : Response.json(done);
    });
    expect(await deleteRunBranches("20261207-031500")).toEqual(["test-ideas-api-20261207-031500"]);
    expect(calls.filter((call) => call.method === "DELETE")).toEqual([
      { method: "DELETE", path: `${PROJECT}/branches/br-mine` },
    ]);
    await expect(deleteRunBranches("main")).rejects.toThrow("Not a run stamp");
  });

  it("outside an integration run, names a branch with the time it was made", () => {
    vi.stubEnv(TEST_RUN_VARIABLE, "");
    expect(temporaryBranchName("check-migrations")).toMatch(/^check-migrations-\d{8}-\d{6}$/);
  });
});
