import { describe, expect, it } from "vitest";
import type { RateLimited, SignInPage, SignInReview } from "../src/browser.ts";
import { AGENTID_ORIGIN, approveHeadless, LoginError, reviewProblem } from "../src/login.ts";

const AIDEAS = "https://aideas-app.pages.dev";
const LINK = `${AIDEAS}/auth/agentid/login/00000000-0000-0000-0000-000000000000`;
const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";

/** A page that lands on `landing` and shows `action` there, optionally refused with a 429. */
function page(landing: string, action: string | null, limited: RateLimited | null = null) {
  const state = { url: "about:blank", closed: false };
  const signInPage: SignInPage = {
    goto: async () => {
      state.url = landing;
    },
    url: () => state.url,
    sessionAction: async () => action,
    waitForUrl: async (test) => {
      if (!test(new URL(state.url))) {
        throw new Error("timeout");
      }
    },
    rateLimited: () => limited,
    close: async () => {
      state.closed = true;
    },
  };
  return { state, open: async () => signInPage };
}

describe("approveHeadless", () => {
  it("reads the auth token only on AgentID's exact origin", async () => {
    const authorized: string[] = [];
    const evil = page(
      "https://auth.agentid.com.evil.example/v0/authorize/wait?jti=x",
      JSON.stringify({ auth_token: TOKEN }),
    );
    const attempt = approveHeadless(LINK, AIDEAS, "a@agentmail.to", {
      openBrowser: evil.open,
      authorize: async (_inbox, token) => {
        authorized.push(token);
      },
      sleep: async () => {},
    });
    await expect(attempt).rejects.toBeInstanceOf(LoginError);
    expect(authorized).toEqual([]);
    expect(evil.state.closed).toBe(true);
  });

  it("passes the token from AgentID's sign-in action to authorize", async () => {
    const authorized: string[] = [];
    const good = page(
      `${AGENTID_ORIGIN}/v0/authorize/wait?jti=${TOKEN}`,
      JSON.stringify({
        type: "agentid_session_required",
        auth_token: TOKEN,
      }),
    );
    // The fake page never reaches the callback, so the call fails after authorizing.
    await expect(
      approveHeadless(LINK, AIDEAS, "a@agentmail.to", {
        openBrowser: good.open,
        authorize: async (inbox, token) => {
          authorized.push(`${inbox} ${token}`);
        },
        sleep: async () => {},
      }),
    ).rejects.toThrow("did not send the approved sign-in back");
    expect(authorized).toEqual([`a@agentmail.to ${TOKEN}`]);
    expect(good.state.closed).toBe(true);
  });

  it("says when AgentID refuses the browser with 429, and until when (AID-008)", async () => {
    const limited = page(
      `${AGENTID_ORIGIN}/v0/authorize/wait?jti=${TOKEN}`,
      JSON.stringify({ auth_token: TOKEN }),
      { path: "/v0/authorize/enrollment/proof", retryAfterSeconds: 3600 },
    );
    await expect(
      approveHeadless(LINK, AIDEAS, "a@agentmail.to", {
        openBrowser: limited.open,
        authorize: async () => {},
        sleep: async () => {},
        now: () => Date.parse("2026-12-07T03:00:00Z"),
      }),
    ).rejects.toThrow(
      "refused this browser with 429 on /v0/authorize/enrollment/proof (it limits new browser sign-ins for an inbox). Try again after 2026-12-07T04:00:00.000Z.",
    );
    expect(limited.state.closed).toBe(true);
  });

  it("refuses a malformed token and a link on another origin", async () => {
    const bad = page(`${AGENTID_ORIGIN}/v0/authorize/wait`, JSON.stringify({ auth_token: "x y" }));
    const options = { openBrowser: bad.open, authorize: async () => {}, sleep: async () => {} };
    await expect(approveHeadless(LINK, AIDEAS, "a@agentmail.to", options)).rejects.toThrow(
      "did not show a sign-in action",
    );
    await expect(
      approveHeadless("https://elsewhere.example/x", AIDEAS, "a@agentmail.to", options),
    ).rejects.toThrow("not on");
  });

  it("opens the browser in the inbox's kept profile (ADR-018)", async () => {
    const asked: unknown[] = [];
    const good = page(`${AGENTID_ORIGIN}/v0/authorize/wait`, JSON.stringify({ auth_token: TOKEN }));
    const options = {
      openBrowser: async (opened?: unknown) => {
        asked.push(opened);
        return await good.open();
      },
      authorize: async () => {},
      sleep: async () => {},
    };
    await expect(
      approveHeadless(LINK, AIDEAS, "a@agentmail.to", { ...options, profileDir: "/p/a" }),
    ).rejects.toThrow("did not send the approved sign-in back");
    await expect(approveHeadless(LINK, AIDEAS, "a@agentmail.to", options)).rejects.toThrow(
      "did not send the approved sign-in back",
    );
    expect(asked).toEqual([{ profileDir: "/p/a" }, {}]);
  });

  it("needs no approval when AgentID remembers the kept profile and returns at once", async () => {
    const authorized: string[] = [];
    const remembered = page(`${AIDEAS}/auth/agentid/callback?code=c&state=s`, null);
    await approveHeadless(LINK, AIDEAS, "a@agentmail.to", {
      openBrowser: remembered.open,
      authorize: async (_inbox, token) => {
        authorized.push(token);
      },
      sleep: async () => {},
      profileDir: "/p/a",
    });
    expect(authorized).toEqual([]);
    expect(remembered.state.closed).toBe(true);
  });

  it("returns quietly when AgentID loads its page and then sends a remembered approval on (AID-008)", async () => {
    // With the kept profile, AgentID's page loads first, then navigates to the callback by itself;
    // a read in between lands mid-navigation and throws, as Playwright does.
    const authorized: string[] = [];
    const state = { url: "about:blank", reads: 0, sleeps: 0, closed: false };
    const navigating: SignInPage = {
      goto: async () => {
        state.url = `${AGENTID_ORIGIN}/v0/authorize/wait`;
      },
      url: () => state.url,
      sessionAction: async () => {
        state.reads++;
        if (state.reads === 2) {
          state.url = `${AIDEAS}/auth/agentid/callback?code=c&state=s`;
          throw new Error("Execution context was destroyed, most likely because of a navigation");
        }
        return null;
      },
      signInReview: async () => null,
      waitForUrl: async (test) => {
        if (!test(new URL(state.url))) {
          throw new Error("timeout");
        }
      },
      close: async () => {
        state.closed = true;
      },
    };
    const outcome = await approveHeadless(LINK, AIDEAS, "a@agentmail.to", {
      openBrowser: async () => navigating,
      authorize: async (_inbox, token) => {
        authorized.push(token);
      },
      sleep: async () => {
        state.sleeps++;
      },
      profileDir: "/p/a",
    });
    expect(outcome).toBe("remembered");
    expect(authorized).toEqual([]);
    // It noticed the callback at once instead of waiting out the token search (60 x 500 ms).
    expect(state.sleeps).toBeLessThanOrEqual(2);
    expect(state.closed).toBe(true);
  });

  it("explains when no browser is available", async () => {
    await expect(
      approveHeadless(LINK, AIDEAS, "a@agentmail.to", {
        openBrowser: async () => ({ missing: "No headless browser could start." }),
        authorize: async () => {},
      }),
    ).rejects.toMatchObject({ code: "no_browser" });
  });
});

/** A page on AgentID's sign-in review that returns to AIdeas once its Sign in is pressed. */
function reviewPage(review: SignInReview, returns = true) {
  const state = { url: "about:blank", pressed: 0, closed: false };
  const signInPage: SignInPage = {
    goto: async () => {
      state.url = `${AGENTID_ORIGIN}/v0/authorize/wait`;
    },
    url: () => state.url,
    sessionAction: async () => null,
    signInReview: async () => review,
    confirmSignInReview: async () => {
      state.pressed++;
      if (returns) {
        state.url = `${AIDEAS}/auth/agentid/callback?code=c&state=s`;
      }
    },
    waitForUrl: async (test) => {
      if (!test(new URL(state.url))) {
        throw new Error("timeout");
      }
    },
    close: async () => {
      state.closed = true;
    },
  };
  return { state, open: async () => signInPage };
}

describe("AgentID's sign-in review (AID-008)", () => {
  const INBOX = "a@agentmail.to";
  const CALLBACK = `${AIDEAS}/auth/agentid/callback`;
  const options = (open: () => Promise<SignInPage>, authorized: string[] = []) => ({
    openBrowser: open,
    authorize: async (_inbox: string, token: string) => {
      authorized.push(token);
    },
    sleep: async () => {},
  });

  it("accepts the review as the inbox, as agentmail's accept_disclosure does, with no token", async () => {
    const authorized: string[] = [];
    const review = reviewPage({ continueAs: INBOX, returnsTo: CALLBACK });
    const outcome = await approveHeadless(LINK, AIDEAS, INBOX, options(review.open, authorized));
    expect(outcome).toBe("reviewed");
    expect(review.state.pressed).toBe(1);
    expect(authorized).toEqual([]);
    expect(review.state.closed).toBe(true);
  });

  it("fails at once, never pressing Sign in, when the review is for another inbox", async () => {
    const review = reviewPage({ continueAs: "someone-else@agentmail.to", returnsTo: CALLBACK });
    await expect(approveHeadless(LINK, AIDEAS, INBOX, options(review.open))).rejects.toMatchObject({
      code: "sign_in_review",
      message: expect.stringContaining("signs in as someone-else@agentmail.to, not a@agentmail.to"),
    });
    expect(review.state.pressed).toBe(0);
    expect(review.state.closed).toBe(true);
  });

  it("fails at once when the review returns anywhere but AIdeas' AgentID callback", async () => {
    for (const returnsTo of [
      "https://elsewhere.example/auth/agentid/callback",
      `${AIDEAS}/somewhere-else`,
      null,
    ]) {
      const review = reviewPage({ continueAs: INBOX, returnsTo });
      await expect(approveHeadless(LINK, AIDEAS, INBOX, options(review.open))).rejects.toThrow(
        "can't be accepted headlessly (it returns to",
      );
      expect(review.state.pressed).toBe(0);
    }
  });

  it("says so when AgentID doesn't return after the review is accepted", async () => {
    const review = reviewPage({ continueAs: INBOX, returnsTo: CALLBACK }, false);
    await expect(approveHeadless(LINK, AIDEAS, INBOX, options(review.open))).rejects.toThrow(
      "AgentID did not return to AIdeas after its sign-in review was accepted",
    );
    expect(review.state.pressed).toBe(1);
  });

  it("checks the inbox without regard to case, and needs both names", () => {
    expect(
      reviewProblem({ continueAs: "A@AgentMail.to", returnsTo: CALLBACK }, INBOX, AIDEAS),
    ).toBe(null);
    expect(reviewProblem({ continueAs: null, returnsTo: CALLBACK }, INBOX, AIDEAS)).toContain(
      "an unnamed inbox",
    );
    expect(reviewProblem({ continueAs: INBOX, returnsTo: "not a url" }, INBOX, AIDEAS)).toContain(
      "returns to not a url",
    );
  });
});
