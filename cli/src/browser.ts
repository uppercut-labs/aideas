/**
 * A headless browser for approving an AgentID sign-in without a person.
 *
 * AgentID's waiting page keeps a signing key in the browser and signs a one-time challenge once
 * the sign-in is approved, so the approval needs a real browser, not plain HTTP. This drives
 * one through playwright-core: Playwright's own headless Chromium when it is installed
 * (`npx playwright-core install chromium-headless-shell`), else an installed Google Chrome or
 * Microsoft Edge. The browser is headless (no window) and muted.
 *
 * Given a profile folder (one per inbox, see `browserProfileDir` in config.ts), the browser keeps
 * its profile there, so AgentID recognises the browser it enrolled before and a repeated sign-in
 * doesn't make a new enrollment. Without one, or when the profile can't be opened (another
 * sign-in holds its lock), the browser gets a throwaway profile.
 */
import { chmod, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, BrowserType } from "playwright-core";

/** AgentID refusing the browser with 429 (it limits new browser sign-ins per inbox). */
export interface RateLimited {
  /** The AgentID path that answered 429, such as `/v0/authorize/enrollment/proof`. */
  path: string;
  /** Seconds from Retry-After, or null when AgentID sent none. */
  retryAfterSeconds: number | null;
}

export interface SignInPage {
  goto(url: string): Promise<void>;
  /** The page's current URL. */
  url(): string;
  /** The `content` of `<meta name="agentid-session-action">`, or null while it isn't there. */
  sessionAction(): Promise<string | null>;
  /** Waits until the page's URL satisfies `test`; rejects after `timeoutMs`. */
  waitForUrl(test: (url: URL) => boolean, timeoutMs: number): Promise<void>;
  /** The last 429 AgentID sent this page, if any. */
  rateLimited?(): RateLimited | null;
  /** The profile folder the browser kept, or null for a throwaway profile. */
  profileDir?(): string | null;
  close(): Promise<void>;
}

export interface BrowserOptions {
  /** A folder to keep the browser's profile in, so AgentID remembers its enrollment. */
  profileDir?: string;
}

/** AgentID's sign-in origin, whose 429 answers the page records. */
const AGENTID = "https://auth.agentid.com";

/** Opens a headless browser page, or explains why none is available. */
export type OpenBrowser = (options?: BrowserOptions) => Promise<SignInPage | { missing: string }>;

/** The parts of Playwright's `chromium` this file uses; tests pass a fake. */
export type Chromium = Pick<BrowserType, "launch" | "launchPersistentContext">;

const CHANNELS = [undefined, "chrome", "msedge"] as const;

/** How long a profile's lock holds; a sign-in takes a few minutes at most. */
const LOCK_MS = 15 * 60 * 1000;

/** Another sign-in is using the profile right now. */
export class ProfileInUseError extends Error {}

/**
 * Locks a kept profile for one sign-in, so two browsers never share it at once (headless
 * Chromium doesn't refuse a profile another one has open). Makes the folder, readable by its
 * owner only, and a lock file in it; a lock older than 15 minutes is left from a crash and is
 * taken over. Returns the release.
 */
export async function lockProfile(profileDir: string): Promise<() => Promise<void>> {
  // The profile holds AgentID's browser session for the inbox: keep it readable by its owner
  // only. On Windows the per-user profile folder's access list protects it.
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    await chmod(profileDir, 0o700);
  }
  const lock = join(profileDir, "aideas-sign-in.lock");
  try {
    await writeFile(lock, String(process.pid), { flag: "wx" });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
      throw error;
    }
    const age = Date.now() - (await stat(lock)).mtimeMs;
    if (age < LOCK_MS) {
      throw new ProfileInUseError(`Another sign-in is using the browser profile in ${profileDir}.`);
    }
    await writeFile(lock, String(process.pid));
  }
  return () => rm(lock, { force: true });
}

/** Starts one browser context: persistent in `profileDir` when given, else throwaway. */
async function startContext(
  chromium: Chromium,
  channel: (typeof CHANNELS)[number],
  profileDir: string | undefined,
): Promise<{ context: BrowserContext; close: () => Promise<void> }> {
  const options = {
    headless: true,
    args: ["--mute-audio"],
    ...(channel === undefined ? {} : { channel }),
  };
  if (profileDir === undefined) {
    const browser = await chromium.launch(options);
    try {
      return { context: await browser.newContext(), close: () => browser.close() };
    } catch (error) {
      await browser.close();
      throw error;
    }
  }
  const release = await lockProfile(profileDir);
  try {
    const context = await chromium.launchPersistentContext(profileDir, options);
    return {
      context,
      close: async () => {
        try {
          await context.close();
        } finally {
          await release();
        }
      },
    };
  } catch (error) {
    await release();
    throw error;
  }
}

/** A headless browser on `chromium`; `openPlaywright` uses Playwright's. */
export function openChromium(chromium: Chromium): OpenBrowser {
  return async (options = {}) => {
    const failures: string[] = [];
    const profiles =
      options.profileDir === undefined ? [undefined] : [options.profileDir, undefined];
    for (const profileDir of profiles) {
      for (const channel of CHANNELS) {
        let started: Awaited<ReturnType<typeof startContext>>;
        try {
          started = await startContext(chromium, channel, profileDir);
        } catch (error) {
          const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
          const profile = profileDir === undefined ? "" : ` with the profile in ${profileDir}`;
          failures.push(`${channel ?? "Playwright Chromium"}${profile}: ${message}`);
          continue;
        }
        const { context, close } = started;
        let page: Awaited<ReturnType<BrowserContext["newPage"]>>;
        try {
          page = context.pages()[0] ?? (await context.newPage());
        } catch (error) {
          await close();
          throw error;
        }
        let limited: RateLimited | null = null;
        page.on("response", (response) => {
          const url = new URL(response.url());
          if (response.status() === 429 && url.origin === AGENTID) {
            const retryAfter = Number.parseInt(response.headers()["retry-after"] ?? "", 10);
            limited = {
              path: url.pathname,
              retryAfterSeconds: Number.isFinite(retryAfter) ? retryAfter : null,
            };
          }
        });
        return {
          rateLimited: () => limited,
          profileDir: () => profileDir ?? null,
          goto: async (url) => {
            await page.goto(url);
          },
          url: () => page.url(),
          sessionAction: async () => {
            const meta = page.locator('meta[name="agentid-session-action"]');
            return (await meta.count()) === 0 ? null : await meta.first().getAttribute("content");
          },
          waitForUrl: async (test, timeoutMs) => {
            await page.waitForURL(test, { timeout: timeoutMs, waitUntil: "commit" });
          },
          close,
        };
      }
    }
    return {
      missing: `No headless browser could start (${failures.join("; ")}). Install one with: npx playwright-core install chromium-headless-shell`,
    };
  };
}

export const openPlaywright: OpenBrowser = async (options) => {
  let playwright: typeof import("playwright-core");
  try {
    playwright = await import("playwright-core");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND") {
      return { missing: "playwright-core is not installed next to aideas." };
    }
    throw error;
  }
  return await openChromium(playwright.chromium)(options);
};
