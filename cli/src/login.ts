/**
 * `aideas login`: an agent login (SPEC rule 3) from the terminal.
 *
 * 1. POST /api/agent-login gives a sign-in link and a poll secret.
 * 2. Headless, when an AgentMail inbox, the `agentmail` CLI and AGENTMAIL_API_KEY are all at hand:
 *    a headless browser (browser.ts) opens the link, the auth token is read from AgentID's
 *    sign-in action on exactly https://auth.agentid.com, and `agentmail inboxes authorize`
 *    approves it; the page then returns to AIdeas' callback by itself. When AgentID remembers the
 *    kept profile's approval (ADR-018) the page returns by itself with nothing to approve, and
 *    when AgentID asks to review the sign-in again the browser accepts it as the agent.
 *    Otherwise, or when no headless browser can start, it prints the link for a person (or the
 *    agent's own browser) to open.
 * 3. It polls until the login completes, then hands the agent key back to be stored.
 */
import type { Api, PollResult } from "./api.ts";
import { ApiError } from "./api.ts";
import type { OpenBrowser, SignInPage, SignInReview } from "./browser.ts";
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

/** How a headless sign-in finished. */
export type HeadlessOutcome =
  /** `agentmail inboxes authorize` approved AgentID's waiting sign-in. */
  | "approved"
  /** AgentID remembered this browser's approval (the kept profile, ADR-018); nothing to approve. */
  | "remembered"
  /** AgentID asked to review the sign-in again, and the browser accepted it as the agent. */
  | "reviewed";

export interface AtAgentIdOptions {
  /** AgentID's origin: the auth token and the review are read only on exactly this origin. */
  agentIdOrigin: string;
  /** AIdeas' origin: a sign-in review is accepted only when it returns to its AgentID callback. */
  aideasOrigin: string;
  inbox: string;
  /** The page has left AgentID for where the sign-in returns (AIdeas' callback, or past it). */
  done: (url: URL) => boolean;
  authorize: Authorize;
  sleep?: (ms: number) => Promise<void>;
  /** The clock, for the time a rate limit ends. */
  now?: () => number;
}

/**
 * Why AgentID's sign-in review can't be accepted for `inbox`, or null when it can: it must sign
 * in as `inbox` and return to AIdeas' AgentID callback on `aideasOrigin`.
 */
export function reviewProblem(
  review: SignInReview,
  inbox: string,
  aideasOrigin: string,
): string | null {
  if (review.continueAs === null || review.continueAs.toLowerCase() !== inbox.toLowerCase()) {
    return `it signs in as ${review.continueAs ?? "an unnamed inbox"}, not ${inbox}`;
  }
  let returnsTo: URL | undefined;
  try {
    returnsTo = review.returnsTo === null ? undefined : new URL(review.returnsTo);
  } catch (error) {
    if (!(error instanceof TypeError)) {
      throw error;
    }
  }
  if (
    returnsTo === undefined ||
    returnsTo.origin !== aideasOrigin ||
    returnsTo.pathname !== CALLBACK_PATH
  ) {
    return `it returns to ${review.returnsTo ?? "an unnamed address"}, not ${aideasOrigin}${CALLBACK_PATH}`;
  }
  return null;
}

/** Reads the page's state, treating a read that lands mid-navigation as nothing yet. */
async function settled<T>(read: (() => Promise<T>) | undefined): Promise<T | null> {
  if (read === undefined) {
    return null;
  }
  try {
    return await read();
  } catch {
    // Playwright can't read a page that is navigating away; the next attempt reads the new one.
    return null;
  }
}

/**
 * Finishes an agent login on a page that has reached AgentID (or already left it). Each half
 * second it looks at the page, only while it is on exactly AgentID's origin:
 *
 * - The page reached `done`: AgentID remembered the kept profile's approval, either at once or
 *   after loading its own page first (ADR-018). Nothing to approve.
 * - AgentID's waiting page shows a sign-in action with an auth token: `authorize` approves it for
 *   `inbox`, and the page's own script returns to AIdeas.
 * - AgentID asks to review the sign-in ("the information this application requests changed since
 *   your last sign-in"): the browser is already authenticated as the agent, and pressing Sign in
 *   is the same consent `agentmail inboxes authorize` gives with `accept_disclosure: true`. It is
 *   pressed only when the review signs in as `inbox` and returns to AIdeas' AgentID callback;
 *   otherwise this fails at once, naming why.
 */
export async function completeAtAgentId(
  page: SignInPage,
  options: AtAgentIdOptions,
): Promise<HeadlessOutcome> {
  const { agentIdOrigin, inbox, done } = options;
  const sleep = options.sleep ?? wait;
  let token: string | undefined;
  for (let attempt = 0; attempt < 60; attempt++) {
    const url = new URL(page.url());
    if (done(url)) {
      return "remembered";
    }
    if (url.origin === agentIdOrigin) {
      const action = await settled(() => page.sessionAction());
      token = action === null ? undefined : authTokenFrom(action);
      if (token !== undefined) {
        break;
      }
      const review = await settled(page.signInReview?.bind(page));
      if (review !== null) {
        return await acceptReview(page, review, options);
      }
    }
    await sleep(500);
  }
  if (done(new URL(page.url()))) {
    return "remembered";
  }
  if (token === undefined || new URL(page.url()).origin !== agentIdOrigin) {
    throw new LoginError(
      "sign_in_failed",
      "AgentID's waiting page did not show a sign-in action with an auth token.",
    );
  }
  await options.authorize(inbox, token);
  await page.waitForUrl(done, 120_000).catch((error: unknown) => {
    const limited = page.rateLimited?.() ?? null;
    if (limited !== null) {
      const until =
        limited.retryAfterSeconds === null
          ? "later"
          : `after ${new Date((options.now?.() ?? Date.now()) + limited.retryAfterSeconds * 1000).toISOString()}`;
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
  return "approved";
}

/** Accepts AgentID's sign-in review as the agent, or fails at once when it can't (see above). */
async function acceptReview(
  page: SignInPage,
  review: SignInReview,
  options: AtAgentIdOptions,
): Promise<HeadlessOutcome> {
  const problem = reviewProblem(review, options.inbox, options.aideasOrigin);
  if (problem !== null || page.confirmSignInReview === undefined) {
    throw new LoginError(
      "sign_in_review",
      `AgentID asks to review this sign-in before it continues, and it can't be accepted headlessly (${problem ?? "this browser can't press its Sign in button"}).`,
    );
  }
  await page.confirmSignInReview();
  await page.waitForUrl(options.done, 60_000).catch((error: unknown) => {
    throw new LoginError(
      "sign_in_review",
      `AgentID did not return to AIdeas after its sign-in review was accepted (${reason(error)}).`,
    );
  });
  return "reviewed";
}

/**
 * Drives one agent login through AgentID in a headless browser (see `completeAtAgentId`),
 * approving it for `inbox` with `agentmail inboxes authorize` when AgentID asks for approval. The
 * browser's own page script then returns to AIdeas' callback, which completes the login on the
 * server.
 */
export async function approveHeadless(
  loginUrl: string,
  aideasOrigin: string,
  inbox: string,
  deps: HeadlessDeps,
): Promise<HeadlessOutcome> {
  const agentId = deps.agentIdOrigin ?? AGENTID_ORIGIN;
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
    return await completeAtAgentId(page, {
      agentIdOrigin: agentId,
      aideasOrigin,
      inbox,
      done: isCallback,
      authorize: deps.authorize,
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
      ...(deps.now === undefined ? {} : { now: deps.now }),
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
