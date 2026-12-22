import { mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Chromium,
  lockProfile,
  openChromium,
  ProfileInUseError,
  signInReviewFrom,
} from "../src/browser.ts";
import {
  browserProfileDir,
  browserProfileRoot,
  configDir,
  profileFolderName,
} from "../src/config.ts";

interface Launch {
  kind: "persistent" | "throwaway";
  dir: string | undefined;
  options: { headless?: boolean; args?: string[]; channel?: string } | undefined;
}

/** A stand-in for Playwright's chromium that records each launch; `refuse` makes one fail. */
function fakeChromium(refuse: (launch: Launch) => string | undefined = () => undefined) {
  const launches: Launch[] = [];
  const closed: Launch[] = [];
  const page = {
    on: () => {},
    goto: async () => {},
    url: () => "about:blank",
    locator: () => ({ count: async () => 0 }),
    waitForURL: async () => {},
  };
  const context = (launch: Launch) => ({
    pages: () => (launch.kind === "persistent" ? [page] : []),
    newPage: async () => page,
    close: async () => {
      closed.push(launch);
    },
  });
  const attempt = (launch: Launch) => {
    launches.push(launch);
    const reason = refuse(launch);
    if (reason !== undefined) {
      throw new Error(`${reason}\nCall log: ...`);
    }
  };
  const chromium = {
    launchPersistentContext: async (dir: string, options: Launch["options"]) => {
      const launch: Launch = { kind: "persistent", dir, options };
      attempt(launch);
      return context(launch);
    },
    launch: async (options: Launch["options"]) => {
      const launch: Launch = { kind: "throwaway", dir: undefined, options };
      attempt(launch);
      return { newContext: async () => context(launch), close: async () => closed.push(launch) };
    },
  };
  return { chromium: chromium as unknown as Chromium, launches, closed };
}

let work: string | undefined;

afterEach(async () => {
  if (work !== undefined) {
    await rm(work, { recursive: true, force: true });
    work = undefined;
  }
});

describe("the headless browser's profile (ADR-018)", () => {
  it("keeps the profile in the inbox's folder, headless and muted, so AgentID remembers it", async () => {
    work = await mkdtemp(join(tmpdir(), "aideas-browser-test-"));
    const profileDir = join(work, "browser-profiles", "a@agentmail.to");
    const fake = fakeChromium();
    const page = await openChromium(fake.chromium)({ profileDir });
    if ("missing" in page) {
      throw new Error(page.missing);
    }
    expect(fake.launches).toEqual([
      {
        kind: "persistent",
        dir: profileDir,
        options: { headless: true, args: ["--mute-audio"] },
      },
    ]);
    expect(page.profileDir?.()).toBe(profileDir);
    expect((await stat(profileDir)).isDirectory()).toBe(true);
    if (process.platform !== "win32") {
      // AgentID's browser session for the inbox lives here: its owner only.
      expect((await stat(profileDir)).mode & 0o777).toBe(0o700);
    }
    await page.close();
    expect(fake.closed).toHaveLength(1);
  });

  it("uses a throwaway profile when none is given", async () => {
    const fake = fakeChromium();
    const page = await openChromium(fake.chromium)();
    if ("missing" in page) {
      throw new Error(page.missing);
    }
    expect(fake.launches.map((launch) => launch.kind)).toEqual(["throwaway"]);
    expect(page.profileDir?.()).toBeNull();
    await page.close();
  });

  it("falls back to a throwaway profile when the kept one can't open", async () => {
    work = await mkdtemp(join(tmpdir(), "aideas-browser-test-"));
    const profileDir = join(work, "in-use");
    const fake = fakeChromium((launch) =>
      launch.kind === "persistent" ? "The profile is in use by another browser" : undefined,
    );
    const page = await openChromium(fake.chromium)({ profileDir });
    if ("missing" in page) {
      throw new Error(page.missing);
    }
    // Every browser is tried with the profile first, then the first one without it.
    expect(fake.launches.map((l) => `${l.kind} ${l.options?.channel ?? "chromium"}`)).toEqual([
      "persistent chromium",
      "persistent chrome",
      "persistent msedge",
      "throwaway chromium",
    ]);
    expect(page.profileDir?.()).toBeNull();
    await page.close();
  });

  it("never opens one profile in two browsers at once; the second gets a throwaway", async () => {
    work = await mkdtemp(join(tmpdir(), "aideas-browser-test-"));
    const profileDir = join(work, "a@agentmail.to");
    const fake = fakeChromium();
    const open = openChromium(fake.chromium);
    const first = await open({ profileDir });
    const second = await open({ profileDir });
    if ("missing" in first || "missing" in second) {
      throw new Error("A browser was missing.");
    }
    expect(first.profileDir?.()).toBe(profileDir);
    expect(second.profileDir?.()).toBeNull();
    await second.close();
    await first.close();
    // Closing releases the lock: the next sign-in keeps the profile again.
    const third = await open({ profileDir });
    expect("missing" in third ? null : third.profileDir?.()).toBe(profileDir);
    if (!("missing" in third)) {
      await third.close();
    }
  });

  it("takes over a lock left by a crash, and releases it when the launch fails", async () => {
    work = await mkdtemp(join(tmpdir(), "aideas-browser-test-"));
    const profileDir = join(work, "a@agentmail.to");
    const release = await lockProfile(profileDir);
    await expect(lockProfile(profileDir)).rejects.toBeInstanceOf(ProfileInUseError);
    const stale = new Date(Date.now() - 16 * 60 * 1000);
    await utimes(join(profileDir, "aideas-sign-in.lock"), stale, stale);
    const again = await lockProfile(profileDir);
    await again();
    await release();

    const failing = fakeChromium((launch) => (launch.kind === "persistent" ? "boom" : undefined));
    const page = await openChromium(failing.chromium)({ profileDir });
    if (!("missing" in page)) {
      await page.close();
    }
    await (await lockProfile(profileDir))();
  });

  it("names every browser it tried when none starts", async () => {
    const fake = fakeChromium(() => "Executable doesn't exist");
    const page = await openChromium(fake.chromium)({ profileDir: join(tmpdir(), "unused") });
    expect(page).toMatchObject({ missing: expect.stringContaining("msedge: Executable") });
    expect("missing" in page && page.missing).toContain("npx playwright-core install");
  });
});

describe("browserProfileDir", () => {
  const env = { AIDEAS_CONFIG_DIR: join("home", "aideas") };

  it("defaults to browser-profiles in the config directory, one folder per inbox", () => {
    expect(browserProfileDir(env, "linux", "Agent@AgentMail.to")).toBe(
      join("home", "aideas", "browser-profiles", "agent@agentmail.to"),
    );
    expect(browserProfileRoot({}, "win32")).toBe(join(configDir({}, "win32"), "browser-profiles"));
  });

  it("takes another folder, or off for a throwaway profile, from AIDEAS_BROWSER_PROFILE", () => {
    expect(
      browserProfileDir({ ...env, AIDEAS_BROWSER_PROFILE: join("x", "p") }, "linux", "a@b.to"),
    ).toBe(join("x", "p", "a@b.to"));
    expect(browserProfileDir({ ...env, AIDEAS_BROWSER_PROFILE: "off" }, "linux", "a@b.to")).toBe(
      undefined,
    );
    expect(browserProfileRoot({ ...env, AIDEAS_BROWSER_PROFILE: " OFF " }, "linux")).toBe(
      undefined,
    );
    expect(browserProfileRoot({ ...env, AIDEAS_BROWSER_PROFILE: "" }, "linux")).toBe(
      join("home", "aideas", "browser-profiles"),
    );
  });

  it("never leaves the profiles folder, whatever the inbox says", () => {
    expect(profileFolderName("../../etc/passwd")).toBe("___.._etc_passwd");
    expect(profileFolderName("..")).toBe("__");
    expect(profileFolderName("a\\b:c@d.to")).toBe("a_b_c@d.to");
    expect(profileFolderName("  ")).toBe("_");
    expect(profileFolderName("x".repeat(300))).toHaveLength(100);
  });
});

describe("signInReviewFrom", () => {
  it("reads the inbox and the return address from AgentID's sign-in review (AID-008)", () => {
    // The page's visible text as headless Chromium read it on 2026-12-07.
    const text = [
      "AGENTID",
      "A",
      "AIDEAS",
      "SIGN IN TO AIDEAS",
      "",
      "Browser authenticated. Sign-in review is required.",
      "",
      "CONTINUE AS",
      "agent@agentmail.to",
      "",
      "The information this application requests changed since your last sign-in.",
      "",
      "AIDEAS WILL RECEIVE",
      "",
      "?",
      "Agent name & email",
      "Owner name & email",
      "SIGN IN",
      "CANCEL",
      "",
      "Returns to https://aideas-app.pages.dev/auth/agentid/callback",
      "",
      "PRIVACY POLICY",
      "TERMS OF SERVICE",
    ].join("\n");
    expect(signInReviewFrom(text)).toEqual({
      continueAs: "agent@agentmail.to",
      returnsTo: "https://aideas-app.pages.dev/auth/agentid/callback",
    });
  });

  it("finds no review on AgentID's waiting page or a page without one", () => {
    expect(signInReviewFrom("AGENTID\nSigning you in\nWaiting for approval")).toBeNull();
    expect(signInReviewFrom("")).toBeNull();
  });

  it("names nothing it can't read, so the review is refused rather than guessed", () => {
    expect(signInReviewFrom("Sign-in review is required.\nSIGN IN\nCANCEL")).toEqual({
      continueAs: null,
      returnsTo: null,
    });
  });
});
