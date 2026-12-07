/**
 * The Neon API calls the scripts need: connection strings by branch name, and
 * temporary branches for checks, integration tests and the agent suite.
 * Needs NEON_API_KEY (in .env.local, which the npm scripts load). Never print its value.
 *
 * A temporary branch is deleted in every case (LEFTOVERS row 34): `createBranch` deletes a branch
 * whose setup failed after Neon made it, `deleteBranch` retries network errors and treats a branch
 * that is already gone as deleted, and integration runs name their branches after the run
 * (`temporaryBranchName`) so the run's global teardown deletes whatever a test left behind, even
 * when a response was lost after Neon made the branch.
 */

/** Neon project `aideas` (org Uppercut Labs, aws-us-east-2, Postgres 18). */
export const NEON_PROJECT_ID = process.env["NEON_PROJECT_ID"] ?? "shy-wave-37404480";
export const DATABASE_NAME = "neondb";
export const ROLE_NAME = "neondb_owner";

const API = "https://console.neon.tech/api/v2";

export interface Branch {
  id: string;
  name: string;
  created_at?: string;
}

interface Operation {
  id: string;
  status: string;
}

function apiKey(): string {
  const key = process.env["NEON_API_KEY"];
  if (key === undefined || key === "") {
    throw new Error("NEON_API_KEY is not set. Put it in .env.local (see .env.example).");
  }
  return key;
}

/** A Neon API answer other than 2xx; `status` lets callers treat 404 on delete as done. */
export class NeonApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function neonApi<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${apiKey()}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${API}${path}`, init);
  const text = await response.text();
  if (!response.ok) {
    throw new NeonApiError(
      response.status,
      `Neon API ${method} ${path} failed: ${response.status} ${text.slice(0, 500)}`,
    );
  }
  return JSON.parse(text) as T;
}

async function waitForOperations(operations: Operation[]): Promise<void> {
  for (const operation of operations) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const { operation: current } = await neonApi<{ operation: Operation }>(
        "GET",
        `/projects/${NEON_PROJECT_ID}/operations/${operation.id}`,
      );
      if (current.status === "finished" || current.status === "skipped") {
        break;
      }
      if (current.status === "failed" || current.status === "error") {
        throw new Error(`Neon operation ${operation.id} ended with status ${current.status}.`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

export async function listBranches(): Promise<Branch[]> {
  const { branches } = await neonApi<{ branches: Branch[] }>(
    "GET",
    `/projects/${NEON_PROJECT_ID}/branches`,
  );
  return branches;
}

export async function findBranch(name: string): Promise<Branch> {
  const branches = await listBranches();
  const branch = branches.find((candidate) => candidate.name === name);
  if (branch === undefined) {
    const known = branches.map((candidate) => candidate.name).join(", ");
    throw new Error(`Neon branch "${name}" not found. Branches: ${known}.`);
  }
  return branch;
}

/**
 * The connection string for a branch. `pooled` suits the Worker; scripts that run
 * several statements in one session (migrations) use the direct one.
 */
export async function connectionUri(
  branchName: string,
  options: { pooled: boolean; database?: string },
): Promise<string> {
  const branch = await findBranch(branchName);
  const query = new URLSearchParams({
    branch_id: branch.id,
    database_name: options.database ?? DATABASE_NAME,
    role_name: ROLE_NAME,
    pooled: String(options.pooled),
  });
  const { uri } = await neonApi<{ uri: string }>(
    "GET",
    `/projects/${NEON_PROJECT_ID}/connection_uri?${query.toString()}`,
  );
  return uri;
}

/**
 * Creates a branch of `parent` with its own read-write compute and waits until it is ready. When
 * waiting fails (a network error, a failed operation), the branch Neon made is deleted before the
 * error is rethrown, so the caller never holds an error and a live branch.
 */
export async function createBranch(name: string, parent = "main"): Promise<Branch> {
  const parentBranch = await findBranch(parent);
  const result = await neonApi<{ branch: Branch; operations: Operation[] }>(
    "POST",
    `/projects/${NEON_PROJECT_ID}/branches`,
    { branch: { name, parent_id: parentBranch.id }, endpoints: [{ type: "read_write" }] },
  );
  try {
    await waitForOperations(result.operations);
  } catch (error) {
    await deleteBranch(result.branch).catch((cleanup: unknown) => {
      console.error(
        `Could not delete Neon branch ${result.branch.name} (${result.branch.id}) after its setup failed: ${String(cleanup)}`,
      );
    });
    throw error;
  }
  return result.branch;
}

/** Creates an empty database on a branch, owned by the project's role. */
export async function createDatabase(branch: Branch, database: string): Promise<void> {
  const result = await neonApi<{ operations: Operation[] }>(
    "POST",
    `/projects/${NEON_PROJECT_ID}/branches/${branch.id}/databases`,
    { database: { name: database, owner_name: ROLE_NAME } },
  );
  await waitForOperations(result.operations);
}

/** How often `deleteBranch` tries before it gives up, and how long it waits between tries. */
const DELETE_ATTEMPTS = 5;
const DELETE_RETRY_MS = 2000;

/** True for failures worth another try: network errors, 423 (branch busy), 429 and 5xx. */
function retryable(error: unknown): boolean {
  if (error instanceof NeonApiError) {
    return error.status === 423 || error.status === 429 || error.status >= 500;
  }
  return error instanceof TypeError;
}

/**
 * Deletes a branch and waits for Neon to finish. A branch that is already gone counts as deleted;
 * network errors, a busy branch (423), 429 and 5xx are retried before the error is thrown.
 */
export async function deleteBranch(
  branch: Pick<Branch, "id" | "name">,
  options: { attempts?: number; retryMs?: number } = {},
): Promise<void> {
  const attempts = options.attempts ?? DELETE_ATTEMPTS;
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await neonApi<{ operations: Operation[] }>(
        "DELETE",
        `/projects/${NEON_PROJECT_ID}/branches/${branch.id}`,
      );
      await waitForOperations(result.operations);
      return;
    } catch (error) {
      if (error instanceof NeonApiError && error.status === 404) {
        return;
      }
      if (attempt >= attempts || !retryable(error)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, options.retryMs ?? DELETE_RETRY_MS));
    }
  }
}

/** A functional branch name with the time it was made, e.g. `check-migrations-20261206-231500`. */
export function timestampedName(prefix: string, now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").replace(/\..*$/, "");
  return `${prefix}-${stamp}`;
}

/** Set by the integration run's global setup (test/integration-setup.ts) to the run's stamp. */
export const TEST_RUN_VARIABLE = "AIDEAS_TEST_RUN";

/**
 * The name for a temporary branch. Inside an integration run it ends with the run's stamp
 * (`test-ideas-api-20261207-031500`), so the run's teardown can find and delete it whatever
 * happened to the test that made it; elsewhere it is `timestampedName(prefix)`.
 */
export function temporaryBranchName(prefix: string): string {
  const run = process.env[TEST_RUN_VARIABLE];
  return run === undefined || run === "" ? timestampedName(prefix) : `${prefix}-${run}`;
}

/**
 * Deletes every branch whose name ends with `-<run>`, the branches one integration run made
 * (`temporaryBranchName`). Never touches `main`, `preview` or another run's branches. Returns the
 * names it deleted.
 */
export async function deleteRunBranches(run: string): Promise<string[]> {
  if (!/^\d{8}-\d{6}$/.test(run)) {
    throw new Error(`Not a run stamp: ${run}`);
  }
  const doomed = (await listBranches()).filter(
    (branch) =>
      branch.name.endsWith(`-${run}`) && branch.name !== "main" && branch.name !== "preview",
  );
  for (const branch of doomed) {
    await deleteBranch(branch);
  }
  return doomed.map((branch) => branch.name);
}

/**
 * Runs `fn` against an empty database on a new branch of `main`, then deletes the branch
 * even when `fn` throws. Integration tests use this (SPEC section 9).
 */
export async function withTemporaryDatabase<T>(
  prefix: string,
  fn: (directUri: string, pooledUri: string) => Promise<T>,
): Promise<T> {
  const branch = await createBranch(temporaryBranchName(prefix));
  try {
    const database = "aideas_test";
    await createDatabase(branch, database);
    const directUri = await connectionUri(branch.name, { pooled: false, database });
    const pooledUri = await connectionUri(branch.name, { pooled: true, database });
    return await fn(directUri, pooledUri);
  } finally {
    await deleteBranch(branch);
  }
}
