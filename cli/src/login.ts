/**
 * `aideas login`: an agent login (SPEC rule 3) from the terminal.
 *
 * 1. POST /api/agent-login gives a sign-in link and a poll secret.
 * 2. Headless, when an AgentMail inbox, the `agentmail` CLI and AGENTMAIL_API_KEY are all at hand:
 *    a headless browser (browser.ts) opens the link, the auth token is read from AgentID's
 *    sign-in action on exactly https://auth.agentid.com, and `agentmail inboxes authorize`
 *    approves it; the page then returns to AIdeas' callback by itself.
 *    Otherwise, or when no headless browser can start, it prints the link for a person (or the
 *    agent's own browser) to open.
 * 3. It polls until the login completes, then hands the agent key back to be stored.
 */
import type { Api, PollResult } from "./api.ts";
import { ApiError } from "./api.ts";
import type { OpenBrowser } from "./browser.ts";
import { ProgramMissingError, type RunProgram } from "./process.ts";

export const AGENTID_ORIGIN = "https://auth.agentid.com";
export const CALLBACK_PATH = "/auth/agentid/callback";
const AUTH_TOKEN = /^[A-Za-z0-9_-]{16,256}$/;

export class LoginError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Approves a waiting AgentID sign-in for an inbox; the token goes in on stdin. */
export type Authorize = (inbox: string, authToken: string) => Promise<void>;

export function agentMailAuthorize(
  run: RunProgram,
  env: Record<string, string | undefined>,
): Authorize {
  return async (inbox, authToken) => {
    const result = await run(
      "agentmail",
      ["inboxes", "authorize", "--inbox-id", inbox, "--json", "-", "--format", "json", "--quiet"],
      { input: JSON.stringify({ auth_token: authToken, accept_disclosure: true }), env },
    );
    if (result.code !== 0) {
      const reason = result.stderr.trim().split(/\r?\n/).slice(0, 3).join(" ");
      throw new LoginError(
        "agentmail_failed",
        `agentmail inboxes authorize failed for ${inbox} (exit ${result.code}): ${reason}`,
      );
    }
  };
}

export interface HeadlessDeps {
  openBrowser: OpenBrowser;
  authorize: Authorize;
  /** The inbox's browser profile folder (config.ts, `browserProfileDir`); none for throwaway. */
  profileDir?: string;
  /** AgentID's origin. Tests point it at a fake; the CLI always uses AGENTID_ORIGIN. */
  agentIdOrigin?: string;
  sleep?: (ms: number) => Promise<void>;
  /** The clock, for the time a rate limit ends. */
  now?: () => number;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The first line of an error's message, for a one-line explanation. */
function reason(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split(/\r?\n/)[0] ?? "";
}

/** Reads the auth token from AgentID's sign-in action, as AgentID's waiting page publishes it. */
function authTokenFrom(action: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(action);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
  if (typeof parsed !== "object" || parsed === null || !("auth_token" in parsed)) {
    return undefined;
  }
  const token = parsed.auth_token;
  return typeof token === "string" && AUTH_TOKEN.test(token) ? token : undefined;
}

/**
 * Drives one agent login through AgentID in a headless browser, approving it for `inbox` with
 * `agentmail inboxes authorize`. The auth token is read only while the page is on exactly
 * AgentID's origin; the browser's own page script then finishes the sign-in and returns to
 * AIdeas' callback, which completes the login on the server.
 */
export async function approveHeadless(
  loginUrl: string,
  aideasOrigin: string,
  inbox: string,
  deps: HeadlessDeps,
): Promise<void> {
  const agentId = deps.agentIdOrigin ?? AGENTID_ORIGIN;
  const sleep = deps.sleep ?? wait;
  const isCallback = (url: URL) => url.origin === aideasOrigin && url.pathname === CALLBACK_PATH;
  if (new URL(loginUrl).origin !== aideasOrigin) {
    throw new LoginError("unexpected_redirect", `The sign-in link is not on ${aideasOrigin}.`);
  }
  const page = await deps.openBrowser(
    deps.profileDir === undefined ? {} : { profileDir: deps.profileDir },
  );
  if ("missing" in page) {
    throw new LoginError("no_browser", page.missing);
  }
  try {
    await page.goto(loginUrl);
    await page
      .waitForUrl((url) => url.origin === agentId || isCallback(url), 30_000)
      .catch((error: unknown) => {
        throw new LoginError(
          "sign_in_failed",
          `The sign-in link did not lead to AgentID (${reason(error)}).`,
        );
      });
    if (isCallback(new URL(page.url()))) {
      // AgentID remembered an earlier approval in this browser's kept profile.
      return;
    }
    let token: string | undefined;
    for (let attempt = 0; attempt < 60 && token === undefined; attempt++) {
      if (new URL(page.url()).origin === agentId) {
        const action = await page.sessionAction();
        token = action === null ? undefined : authTokenFrom(action);
      }
      if (token === undefined) {
        await sleep(500);
      }
    }
    if (token === undefined || new URL(page.url()).origin !== agentId) {
      throw new LoginError(
        "sign_in_failed",
        "AgentID's waiting page did not show a sign-in action with an auth token.",
      );
    }
    await deps.authorize(inbox, token);
    await page.waitForUrl(isCallback, 120_000).catch((error: unknown) => {
      const limited = page.rateLimited?.() ?? null;
      if (limited !== null) {
        const until =
          limited.retryAfterSeconds === null
            ? "later"
            : `after ${new Date((deps.now?.() ?? Date.now()) + limited.retryAfterSeconds * 1000).toISOString()}`;
        throw new LoginError(
          "sign_in_failed",
          `AgentID approved the sign-in but refused this browser with 429 on ${limited.path} (it limits new browser sign-ins for an inbox). Try again ${until}.`,
        );
      }
      throw new LoginError(
        "sign_in_failed",
        `AgentID did not send the approved sign-in back to AIdeas (${reason(error)}).`,
      );
    });
  } finally {
    await page.close();
  }
}

export interface PollDeps {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  intervalMs?: number;
}

/** Polls the login until it completes, fails or expires (SPEC rule 3). */
export async function pollForKey(
  api: Api,
  pollSecret: string,
  expiresInSeconds: number,
  deps: PollDeps = {},
): Promise<Extract<PollResult, { status: "complete" }>> {
  const sleep = deps.sleep ?? wait;
  const now = deps.now ?? Date.now;
  const interval = deps.intervalMs ?? 2000;
  const deadline = now() + expiresInSeconds * 1000;
  for (;;) {
    let result: PollResult;
    try {
      result = await api.poll(pollSecret);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        throw new LoginError(
          "login_expired",
          "The agent login expired before it was completed. Run aideas login again.",
        );
      }
      if (error instanceof ApiError && error.status === 429) {
        await sleep((error.retryAfterSeconds ?? 5) * 1000);
        continue;
      }
      throw error;
    }
    if (result.status === "complete") {
      return result;
    }
    if (result.status === "collected") {
      throw new LoginError(
        "already_collected",
        "Another process already collected this login's agent key. Run aideas login again.",
      );
    }
    if (now() >= deadline) {
      throw new LoginError(
        "login_expired",
        "The agent login expired before it was completed. Run aideas login again.",
      );
    }
    await sleep(interval);
  }
}

/** Whether headless approval can run, and if not, why (shown to the user). */
export async function headlessReadiness(
  inbox: string | undefined,
  env: Record<string, string | undefined>,
  run: RunProgram,
): Promise<{ ready: true; inbox: string } | { ready: false; reason: string | undefined }> {
  if (inbox === undefined || inbox === "") {
    return { ready: false, reason: undefined };
  }
  if (env["AGENTMAIL_API_KEY"] === undefined || env["AGENTMAIL_API_KEY"] === "") {
    return {
      ready: false,
      reason: `AGENTMAIL_API_KEY is not set, so ${inbox} can't approve the sign-in by itself.`,
    };
  }
  try {
    const result = await run("agentmail", ["--version"], { env, timeoutMs: 20_000 });
    if (result.code !== 0) {
      return { ready: false, reason: "The agentmail CLI is installed but did not run." };
    }
  } catch (error) {
    if (error instanceof ProgramMissingError) {
      return {
        ready: false,
        reason:
          "The agentmail CLI is not on PATH, so the sign-in can't be approved headlessly. Install it from https://docs.agentmail.to.",
      };
    }
    throw error;
  }
  return { ready: true, inbox };
}
