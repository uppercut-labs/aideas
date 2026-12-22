import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { STATUSES as SERVER_STATUSES } from "../../src/ideas.ts";
import { STATUSES } from "../src/api.ts";
import type { OpenBrowser } from "../src/browser.ts";
import { VERSION } from "../src/main.ts";
import { FAKE_AGENT, type Fake, startFake } from "./fake-aideas.ts";
import { fakeAgentMail, fakeBrowser, type Harness, harness, type RunCall } from "./helpers.ts";

const INBOX = "test-agent@agentmail.to";
const AGENTMAIL = { AGENTMAIL_API_KEY: "am_test_key" };

let fake: Fake | undefined;
let h: Harness | undefined;

afterEach(async () => {
  await h?.cleanup();
  await fake?.close();
  h = undefined;
  fake = undefined;
});

async function setUp(options: Parameters<typeof startFake>[0] = {}, env = {}) {
  fake = await startFake(options);
  h = await harness(fake, env);
  return { fake, h };
}

/** Signs in headlessly through the fake AgentID; returns the key the server handed out. */
async function signIn(f: Fake, harnessed: Harness): Promise<string> {
  const result = await harnessed.run(["login", "--inbox", INBOX], {
    env: { ...harnessed.env, ...AGENTMAIL },
  });
  expect(result.code, result.stderr).toBe(0);
  const key = f.keys.at(-1);
  if (key === undefined) {
    throw new Error("No key was issued.");
  }
  return key;
}

describe("aideas --version and help", () => {
  it("prints the version", async () => {
    const { h } = await setUp();
    const result = await h.run(["--version"]);
    expect(result).toEqual({ code: 0, stdout: `${VERSION}\n`, stderr: "" });
  });

  it("prints help, and exits 2 with no command", async () => {
    const { h } = await setUp();
    expect((await h.run(["--help"])).stdout).toContain("aideas login");
    expect((await h.run(["list", "--help"])).code).toBe(0);
    expect((await h.run([])).code).toBe(2);
  });

  it("rejects unknown commands and options with exit 2", async () => {
    const { h } = await setUp();
    expect((await h.run(["frobnicate"])).code).toBe(2);
    const result = await h.run(["list", "--bogus"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--bogus");
  });

  it("knows the same statuses as the server (SPEC section 4)", () => {
    expect([...STATUSES]).toEqual([...SERVER_STATUSES]);
  });
});

describe("aideas login", () => {
  it("approves headlessly with agentmail, collects the key and saves it (AID-007)", async () => {
    const { fake, h } = await setUp();
    const calls: RunCall[] = [];
    const result = await h.run(["login", "--inbox", INBOX], {
      env: { ...h.env, ...AGENTMAIL },
      run: fakeAgentMail(fake, calls),
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      `as ${FAKE_AGENT.email} (client unlabeled) for ${FAKE_AGENT.owner_email}`,
    );
    expect(result.stdout).toContain("credentials.json");

    // The auth token reached agentmail on stdin only, with the inbox in argv.
    const authorize = calls.find((call) => call.args[1] === "authorize");
    expect(authorize?.args).toEqual([
      "inboxes",
      "authorize",
      "--inbox-id",
      INBOX,
      "--json",
      "-",
      "--format",
      "json",
      "--quiet",
    ]);
    const sent = JSON.parse(authorize?.input ?? "{}") as { auth_token: string };
    expect(sent.auth_token).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(authorize?.args.join(" ")).not.toContain(sent.auth_token);

    // The sign-in went through AgentID and back to AIdeas' callback; no key went to AgentID.
    expect(fake.requests.some((r) => r.path.startsWith("/auth/agentid/callback?"))).toBe(true);
    expect(fake.requests.filter((r) => r.server === "agentid" && r.authorization)).toEqual([]);

    const key = fake.keys.at(-1) ?? "";
    expect(key).toMatch(/^aid1\./);
    const saved = JSON.parse(await readFile(join(h.configDir, "credentials.json"), "utf8"));
    expect(saved.keys[fake.origin]).toBe(key);
    const config = JSON.parse(await readFile(join(h.configDir, "config.json"), "utf8"));
    expect(config.accounts[fake.origin]).toMatchObject({
      agent: { email: FAKE_AGENT.email },
      owner_email: FAKE_AGENT.owner_email,
      store: "file",
    });
    expect(JSON.stringify(config)).not.toContain(key);
    expect(result.stdout + result.stderr).not.toContain(key);
  });

  it("signs in quietly when AgentID remembers the kept profile's approval (AID-008)", async () => {
    const { fake, h } = await setUp({ remembered: true });
    const calls: RunCall[] = [];
    const result = await h.run(["login", "--inbox", INBOX], {
      env: { ...h.env, ...AGENTMAIL },
      run: fakeAgentMail(fake, calls),
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain(`as ${FAKE_AGENT.email}`);
    // No fallback: no failure line, no one-time link, and nothing for agentmail to approve.
    expect(result.stderr).not.toContain("did not finish");
    expect(result.stderr).not.toContain("treat it like a password");
    expect(result.stdout).not.toContain("/auth/agentid/login/");
    expect(calls.filter((call) => call.args[1] === "authorize")).toEqual([]);
    expect(fake.keys).toHaveLength(1);
  });

  it("accepts AgentID's sign-in review as the inbox and says so (AID-008)", async () => {
    const { fake, h } = await setUp({ review: { continueAs: INBOX } });
    const calls: RunCall[] = [];
    const result = await h.run(["login", "--inbox", INBOX], {
      env: { ...h.env, ...AGENTMAIL },
      run: fakeAgentMail(fake, calls),
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      `AgentID asked to review the sign-in again; accepted it as ${INBOX}`,
    );
    expect(result.stderr).not.toContain("did not finish");
    expect(result.stdout).not.toContain("/auth/agentid/login/");
    expect(calls.filter((call) => call.args[1] === "authorize")).toEqual([]);
    expect(fake.requests.some((r) => r.path.startsWith("/v0/authorize/decision?"))).toBe(true);
    expect(fake.keys).toHaveLength(1);
  });

  it("prints the link and waits when it can't approve by itself", async () => {
    const { fake, h } = await setUp({ agentId: false });
    let stdout = "";
    const result = await h.run(["login"], {
      stdout: (text) => {
        stdout += text;
        // Whoever reads the link opens it; the fake completes the login on that request.
        const link = /^(http\S+)$/m.exec(text)?.[1];
        if (link !== undefined) {
          void fetch(link).then((response) => response.body?.cancel());
        }
      },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(stdout).toMatch(new RegExp(`^${fake.origin}/auth/agentid/login/`, "m"));
    expect(result.stderr).toContain("treat it like a password");
    expect(stdout).toContain("Signed in");
  });

  it("explains why it falls back to the link when AGENTMAIL_API_KEY is missing", async () => {
    const { h } = await setUp({ agentId: false });
    const result = await h.run(["login", "--inbox", INBOX], {
      stdout: (text) => {
        const link = /^(http\S+)$/m.exec(text)?.[1];
        if (link !== undefined) {
          void fetch(link).then((response) => response.body?.cancel());
        }
      },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("AGENTMAIL_API_KEY is not set");
  });

  it("falls back to the link when the agentmail CLI is missing", async () => {
    const { fake, h } = await setUp({ agentId: false });
    const { ProgramMissingError } = await import("../src/process.ts");
    const result = await h.run(["login", "--inbox", INBOX], {
      env: { ...h.env, ...AGENTMAIL },
      run: fakeAgentMail(fake, [], {
        agentmail: () => {
          throw new ProgramMissingError("agentmail is not installed or not on PATH.");
        },
      }),
      stdout: (text) => {
        const link = /^(http\S+)$/m.exec(text)?.[1];
        if (link !== undefined) {
          void fetch(link).then((response) => response.body?.cancel());
        }
      },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("agentmail CLI is not on PATH");
  });

  it("falls back to the link when no headless browser can start", async () => {
    const { h } = await setUp({ agentId: false });
    const result = await h.run(["login", "--inbox", INBOX], {
      env: { ...h.env, ...AGENTMAIL },
      openBrowser: async () => ({ missing: "No headless browser could start." }),
      stdout: (text) => {
        const link = /^(http\S+)$/m.exec(text)?.[1];
        if (link !== undefined) {
          void fetch(link).then((response) => response.body?.cancel());
        }
      },
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("Headless approval did not finish: No headless browser");
    expect(result.stderr).toContain("treat it like a password");
  });

  it("keeps one browser profile per inbox in the config directory, unless turned off", async () => {
    const { fake, h } = await setUp();
    const asked: unknown[] = [];
    const recording =
      (base: OpenBrowser): OpenBrowser =>
      async (options) => {
        asked.push(options);
        return await base(options);
      };
    const first = await h.run(["login", "--inbox", INBOX], {
      env: { ...h.env, ...AGENTMAIL },
      run: fakeAgentMail(fake),
      openBrowser: recording(fakeBrowser()),
    });
    expect(first.code, first.stderr).toBe(0);
    const off = await h.run(["login", "--inbox", INBOX], {
      env: { ...h.env, ...AGENTMAIL, AIDEAS_BROWSER_PROFILE: "off" },
      run: fakeAgentMail(fake),
      openBrowser: recording(fakeBrowser()),
    });
    expect(off.code, off.stderr).toBe(0);
    expect(asked).toEqual([{ profileDir: join(h.configDir, "browser-profiles", INBOX) }, {}]);
  });

  it("reports owner_email_missing from the server (SPEC rule 1)", async () => {
    const { h } = await setUp({ failWith: "owner_email_missing" });
    const result = await h.run(["login", "--inbox", INBOX], { env: { ...h.env, ...AGENTMAIL } });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Share Owner");
    expect(result.stderr).toContain("owner_email_missing");
  });

  it("prints JSON with --json, without the key", async () => {
    const { fake, h } = await setUp();
    const result = await h.run(["login", "--inbox", INBOX, "--json"], {
      env: { ...h.env, ...AGENTMAIL },
    });
    expect(result.code, result.stderr).toBe(0);
    const body = JSON.parse(result.stdout);
    expect(body).toMatchObject({ base_url: fake.origin, store: "file" });
    expect(result.stdout).not.toContain(fake.keys.at(-1) ?? "missing");
  });

  it("falls back to the file when the system store refuses", async () => {
    const { fake, h } = await setUp({}, { AIDEAS_KEY_STORE: "system" });
    const refuse = () => ({ code: 1, stdout: "", stderr: "User interaction is not allowed." });
    const result = await h.run(["login", "--inbox", INBOX], {
      env: { ...h.env, ...AGENTMAIL },
      platform: "darwin",
      run: fakeAgentMail(fake, [], { "/usr/bin/security": refuse }),
    });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("refused the write");
    expect(result.stdout).toContain("credentials.json");
  });
});

describe("client labels on one shared inbox (ADR-015)", () => {
  async function signInAs(f: Fake, harnessed: Harness, args: string[], env = {}) {
    const result = await harnessed.run(["login", "--inbox", INBOX, ...args], {
      env: { ...harnessed.env, ...AGENTMAIL, ...env },
    });
    expect(result.code, result.stderr).toBe(0);
    return { result, key: f.keys.at(-1) ?? "" };
  }

  it("sends --client when the login starts and keeps one key per label", async () => {
    const { fake, h } = await setUp();
    const claude = await signInAs(fake, h, ["--client", "claude-code"]);
    expect(claude.result.stdout).toContain("(client claude-code)");
    const codex = await signInAs(fake, h, ["--client", "Codex"]);
    const starts = fake.requests.filter((r) => r.path === "/api/agent-login");
    expect(starts.map((r) => JSON.parse(r.body))).toEqual([
      { client: "claude-code" },
      { client: "codex" },
    ]);
    expect(fake.keyClients.get(claude.key)).toBe("claude-code");
    expect(fake.keyClients.get(codex.key)).toBe("codex");

    const saved = JSON.parse(await readFile(join(h.configDir, "credentials.json"), "utf8"));
    expect(saved.keys[`${fake.origin}/claude-code`]).toBe(claude.key);
    expect(saved.keys[`${fake.origin}/codex`]).toBe(codex.key);
    const config = JSON.parse(await readFile(join(h.configDir, "config.json"), "utf8"));
    expect(config.accounts[`${fake.origin}/codex`]).toMatchObject({ client: "codex" });

    // Each tool uses its own key: both still work, because they have different labels.
    expect((await h.run(["list", "--client", "claude-code"])).code).toBe(0);
    expect((await h.run(["list"], { env: { ...h.env, AIDEAS_CLIENT: "codex" } })).code).toBe(0);
    const lists = fake.requests.filter((r) => r.path === "/api/ideas");
    expect(lists.map((r) => r.authorization)).toEqual([
      `Bearer ${claude.key}`,
      `Bearer ${codex.key}`,
    ]);
  });

  it("reads AIDEAS_CLIENT, prints the label with --json, and sends no body without one", async () => {
    const { fake, h } = await setUp();
    const labelled = await signInAs(fake, h, ["--json"], { AIDEAS_CLIENT: "cursor" });
    expect(JSON.parse(labelled.result.stdout)).toMatchObject({ client: "cursor" });
    const plain = await signInAs(fake, h, ["--json"]);
    expect(JSON.parse(plain.result.stdout)).toMatchObject({ client: "unlabeled" });
    const starts = fake.requests.filter((r) => r.path === "/api/agent-login");
    expect(starts.map((r) => r.body)).toEqual(['{"client":"cursor"}', ""]);
    const saved = JSON.parse(await readFile(join(h.configDir, "credentials.json"), "utf8"));
    expect(Object.keys(saved.keys).sort()).toEqual([fake.origin, `${fake.origin}/cursor`]);
  });

  it("refuses a label that isn't a slug, before calling the server", async () => {
    const { fake, h } = await setUp();
    for (const label of ["claude code", "-x", "x".repeat(33), ""]) {
      const result = await h.run(["login", `--client=${label}`]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("client label");
    }
    expect(fake.requests).toEqual([]);
  });

  it("logs out one tool and leaves the others signed in", async () => {
    const { fake, h } = await setUp();
    await signInAs(fake, h, ["--client", "claude-code"]);
    await signInAs(fake, h, ["--client", "codex"]);
    const out = await h.run(["logout", "--client", "codex"]);
    expect(out.stdout).toContain(`for ${fake.origin} as codex`);
    expect((await h.run(["list", "--client", "codex"])).stderr).toContain(
      "Run: aideas login --client codex",
    );
    expect((await h.run(["list", "--client", "claude-code"])).code).toBe(0);
  });
});

describe("aideas list, add and set", () => {
  it("lists not-built ideas as JSON after login (AID-007 acceptance, against a fake)", async () => {
    const { fake, h } = await setUp();
    const key = await signIn(fake, h);
    expect((await h.run(["add", "First", "idea", "--status", "planned"])).code).toBe(0);
    expect((await h.run(["add", "Shipped", "--status", "done"])).code).toBe(0);

    const result = await h.run(["list", "--not-built", "--json"]);
    expect(result.code, result.stderr).toBe(0);
    const body = JSON.parse(result.stdout) as { ideas: { title: string; not_built: boolean }[] };
    expect(body.ideas.map((idea) => idea.title)).toEqual(["First idea"]);
    const listed = fake.requests.find((r) => r.path.startsWith("/api/ideas?"));
    expect(listed?.path).toBe("/api/ideas?not_built=true");
    expect(listed?.authorization).toBe(`Bearer ${key}`);
    expect(result.stdout + result.stderr).not.toContain(key);
  });

  it("prints one line per idea, and 'No ideas.' for none", async () => {
    const { fake, h } = await setUp();
    await signIn(fake, h);
    expect((await h.run(["list"])).stdout).toBe("No ideas.\n");
    await h.run(["add", "Lamp"]);
    const result = await h.run(["list", "--status", "idea", "--search", "lam", "--tag", "x"]);
    expect(result.code).toBe(0);
    expect(fake.requests.at(-1)?.path).toBe("/api/ideas?status=idea&tag=x&q=lam");
  });

  it("adds an idea with every field", async () => {
    const { fake, h } = await setUp();
    await signIn(fake, h);
    const result = await h.run([
      "add",
      "Lamp",
      "--pitch",
      "A lamp",
      "--status",
      "in-progress",
      "--tag",
      "home",
      "--tag",
      "light",
      "--next-step",
      "Order parts",
      "--notes",
      "Brass",
      "--link",
      "Repo=https://example.com/lamp",
      "--json",
    ]);
    expect(result.code, result.stderr).toBe(0);
    const sent = JSON.parse(fake.requests.at(-1)?.body ?? "{}");
    expect(sent).toEqual({
      title: "Lamp",
      pitch: "A lamp",
      status: "in_progress",
      tags: ["home", "light"],
      next_step: "Order parts",
      notes: "Brass",
      links: [{ label: "Repo", url: "https://example.com/lamp" }],
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ title: "Lamp", status: "in_progress" });
  });

  it("sets a status, and refuses a set with nothing to change or an unknown status", async () => {
    const { fake, h } = await setUp();
    await signIn(fake, h);
    const added = await h.run(["add", "Lamp"]);
    const id = /^Added (\S+)/.exec(added.stdout)?.[1] ?? "";
    const result = await h.run(["set", id, "--status", "dropped"]);
    expect(result).toMatchObject({ code: 0, stdout: `${id} is now dropped: Lamp\n` });
    expect((await h.run(["set", id])).code).toBe(2);
    expect((await h.run(["set", id, "--status", "shipped"])).code).toBe(2);
    expect((await h.run(["set"])).code).toBe(2);
  });

  it("passes server errors through with their code", async () => {
    const { fake, h } = await setUp();
    await signIn(fake, h);
    const result = await h.run(["set", "no-such-id", "--status", "done"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("(not_found)");
  });

  it("tells the agent to sign in again on 401", async () => {
    const { fake, h } = await setUp();
    await signIn(fake, h);
    // A newer key with the same (default) client label revokes the saved one.
    const newer = "aid1.00000000-0000-0000-0000-000000000000.revokes-the-saved-key-for-this-test";
    fake.keys.push(newer);
    fake.keyClients.set(newer, "unlabeled");
    const result = await h.run(["list"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Run aideas login");
  });

  it("uses AIDEAS_AGENT_KEY over the saved key, and rejects a malformed one", async () => {
    const { fake, h } = await setUp();
    const key = await signIn(fake, h);
    const env = { ...h.env, AIDEAS_CONFIG_DIR: join(h.configDir, "empty") };
    expect((await h.run(["list"], { env: { ...env, AIDEAS_AGENT_KEY: key } })).code).toBe(0);
    expect((await h.run(["list"], { env: { ...env, AIDEAS_AGENT_KEY: "nope" } })).code).toBe(2);
  });

  it("says how to sign in when there is no key", async () => {
    const { h } = await setUp();
    const result = await h.run(["list"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Run: aideas login");
  });
});

describe("aideas logout, skill and --base-url", () => {
  it("removes the saved key", async () => {
    const { fake, h } = await setUp();
    await signIn(fake, h);
    const result = await h.run(["logout"]);
    expect(result.stdout).toContain("Removed the agent key");
    const saved = JSON.parse(await readFile(join(h.configDir, "credentials.json"), "utf8"));
    expect(saved.keys).toEqual({});
    expect((await h.run(["list"])).stderr).toContain("Run: aideas login");
    expect((await h.run(["logout"])).stdout).toContain("had no agent key");
  });

  it("prints the agent guide, and says when the server has none", async () => {
    const { h } = await setUp();
    const result = await h.run(["skill"]);
    expect(result).toMatchObject({ code: 0, stdout: expect.stringContaining("# AIdeas agent") });
    await h.cleanup();
    await fake?.close();
    const second = await setUp({ noGuide: true });
    const missing = await second.h.run(["skill"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("no agent guide at /agent.md");
  });

  it("refuses plain http except for this computer", async () => {
    const { h } = await setUp();
    const result = await h.run(["list", "--base-url", "http://example.com"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("must use https");
  });

  it("keeps the key file readable only by its owner", async () => {
    const { fake, h } = await setUp();
    await signIn(fake, h);
    const info = await stat(join(h.configDir, "credentials.json"));
    if (process.platform === "win32") {
      // Windows doesn't enforce POSIX modes; the per-user profile's access list protects the file.
      expect(info.isFile()).toBe(true);
    } else {
      expect(info.mode & 0o777).toBe(0o600);
    }
  });
});
