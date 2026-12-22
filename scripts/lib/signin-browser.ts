/**
 * The headless browser the real sign-in checks drive (`e2e:agent-login`, `e2e:mcp`,
 * `e2e:agents`), with the same kept profile per inbox as `aideas login` (cli/src/config.ts,
 * `browserProfileDir`; ADR-018).
 *
 * AgentID limits new browser enrollments per inbox (row 35). A throwaway profile made a new
 * enrollment on every sign-in; a kept profile lets AgentID recognise the browser it enrolled, so
 * repeated runs reuse one enrollment. The checks and the CLI they launch share one folder per
 * inbox: `AIDEAS_BROWSER_PROFILE` when set (`off` for throwaway profiles), else the computer's
 * own `aideas` config directory. A profile opens in one browser at a time (its lock); a sign-in
 * that finds it in use gets a throwaway profile.
 *
 * Once the page reaches AgentID, the checks finish the sign-in with the CLI's own step
 * (`completeAtAgentId` in cli/src/login.ts), so they handle a remembered approval and AgentID's
 * sign-in review exactly as `aideas login` does.
 */
import { type BrowserContext, chromium, type Page } from "playwright-core";
import {
  lockProfile,
  ProfileInUseError,
  type SignInPage,
  signInPageFor,
} from "../../cli/src/browser.ts";
import { browserProfileDir, browserProfileRoot } from "../../cli/src/config.ts";
import { AGENTID_ORIGIN, completeAtAgentId, type HeadlessOutcome } from "../../cli/src/login.ts";

/**
 * The `AIDEAS_BROWSER_PROFILE` value to give a CLI the checks launch, so it shares their profiles
 * even under a config directory of its own.
 */
export function sharedProfileSetting(): string {
  return browserProfileRoot(process.env, process.platform) ?? "off";
}

/** Opens a headless, muted page in `inbox`'s kept profile (or a throwaway one when turned off). */
export async function openSignInPage(inbox: string): Promise<{
  page: Page;
  /** The same page as the CLI drives it, for `finishSignIn`. */
  signIn: SignInPage;
  profileDir: string | undefined;
  close: () => Promise<void>;
}> {
  const options = { headless: true, args: ["--mute-audio"] };
  let profileDir = browserProfileDir(process.env, process.platform, inbox);
  let release: (() => Promise<void>) | undefined;
  if (profileDir !== undefined) {
    try {
      release = await lockProfile(profileDir);
    } catch (error) {
      if (!(error instanceof ProfileInUseError)) {
        throw error;
      }
      console.info(`     ${error.message} This sign-in uses a throwaway profile.`);
      profileDir = undefined;
    }
  }
  let context: BrowserContext;
  let close: () => Promise<void>;
  if (profileDir === undefined || release === undefined) {
    const browser = await chromium.launch(options);
    context = await browser.newContext();
    close = () => browser.close();
  } else {
    const unlock = release;
    try {
      context = await chromium.launchPersistentContext(profileDir, options);
    } catch (error) {
      await unlock();
      throw error;
    }
    const opened = context;
    close = async () => {
      try {
        await opened.close();
      } finally {
        await unlock();
      }
    };
  }
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    return { page, signIn: signInPageFor(page, close, profileDir ?? null), profileDir, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** What each way a sign-in finished prints as a passed check. */
export function outcomeMessage(outcome: HeadlessOutcome, inbox: string): string {
  switch (outcome) {
    case "remembered":
      return "AgentID remembered this browser's approval; no new enrollment";
    case "approved":
      return "agentmail inboxes authorize approved the sign-in";
    case "reviewed":
      return `AgentID asked to review the sign-in again; the browser accepted it as ${inbox}`;
  }
}

/**
 * Finishes a sign-in whose page has reached AgentID (or already left it for `done`), with the
 * CLI's step: a remembered approval needs nothing, a waiting page's auth token goes to
 * `authorize`, and AgentID's sign-in review is accepted as `inbox` when it returns to
 * `aideasOrigin`. Prints how it finished.
 */
export async function finishSignIn(
  signIn: SignInPage,
  options: {
    aideasOrigin: string;
    inbox: string;
    done: (url: URL) => boolean;
    authorize: (inbox: string, authToken: string) => void;
  },
): Promise<HeadlessOutcome> {
  const outcome = await completeAtAgentId(signIn, {
    agentIdOrigin: AGENTID_ORIGIN,
    aideasOrigin: options.aideasOrigin,
    inbox: options.inbox,
    done: options.done,
    authorize: async (inbox, authToken) => {
      options.authorize(inbox, authToken);
    },
  });
  console.info(`ok   ${outcomeMessage(outcome, options.inbox)}`);
  return outcome;
}
