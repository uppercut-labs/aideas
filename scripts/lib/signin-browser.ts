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
 */
import { type BrowserContext, chromium, type Page } from "playwright-core";
import { lockProfile, ProfileInUseError } from "../../cli/src/browser.ts";
import { browserProfileDir, browserProfileRoot } from "../../cli/src/config.ts";

/**
 * The `AIDEAS_BROWSER_PROFILE` value to give a CLI the checks launch, so it shares their profiles
 * even under a config directory of its own.
 */
export function sharedProfileSetting(): string {
  return browserProfileRoot(process.env, process.platform) ?? "off";
}

/** Opens a headless, muted page in `inbox`'s kept profile (or a throwaway one when turned off). */
export async function openSignInPage(
  inbox: string,
): Promise<{ page: Page; profileDir: string | undefined; close: () => Promise<void> }> {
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
    return { page, profileDir, close };
  } catch (error) {
    await close();
    throw error;
  }
}
