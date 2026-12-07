import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type RunProgram, runProgram } from "../src/process.ts";
import {
  FileStore,
  MacKeychainStore,
  StoreUnavailableError,
  systemStore,
  WindowsCredentialStore,
} from "../src/store.ts";

const ORIGIN = "https://aideas-app.pages.dev";

function newKey(): string {
  return `aid1.${randomUUID()}.${randomBytes(32).toString("base64url")}`;
}

/** Records each call and answers from a script of results. */
function recorder(results: { code: number; stdout?: string; stderr?: string }[]) {
  const calls: { file: string; args: readonly string[]; input: string | undefined }[] = [];
  const run: RunProgram = async (file, args, options) => {
    calls.push({ file, args, input: options.input });
    const next = results.shift() ?? { code: 0 };
    return { code: next.code, stdout: next.stdout ?? "", stderr: next.stderr ?? "" };
  };
  return { calls, run };
}

describe("FileStore", () => {
  it("saves, reads and deletes keys per origin", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aideas-store-"));
    try {
      const store = new FileStore(dir);
      const key = newKey();
      expect(await store.get(ORIGIN)).toBeNull();
      await store.set(ORIGIN, key);
      await store.set("http://localhost:8787", newKey());
      expect(await store.get(ORIGIN)).toBe(key);
      expect(await store.delete(ORIGIN)).toBe(true);
      expect(await store.delete(ORIGIN)).toBe(false);
      expect(await store.get("http://localhost:8787")).toMatch(/^aid1\./);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses to store anything but an agent key", async () => {
    const dir = await mkdtemp(join(tmpdir(), "aideas-store-"));
    try {
      await expect(new FileStore(dir).set(ORIGIN, "hunter2")).rejects.toThrow("not an AIdeas");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("WindowsCredentialStore (commands)", () => {
  it("passes the key on stdin and the target in the environment, never in argv", async () => {
    const key = newKey();
    const { calls, run } = recorder([{ code: 0 }, { code: 0, stdout: key }, { code: 3 }]);
    const calls2: Record<string, string | undefined>[] = [];
    const store = new WindowsCredentialStore({ SystemRoot: "C:\\Windows" }, async (f, a, o) => {
      calls2.push(o.env ?? {});
      return run(f, a, o);
    });
    await store.set(ORIGIN, key);
    expect(await store.get(ORIGIN)).toBe(key);
    expect(await store.get(ORIGIN)).toBeNull();
    expect(calls[0]?.file).toMatch(/WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/);
    expect(calls[0]?.input).toBe(`${key}\n`);
    for (const call of calls) {
      expect(call.args.join(" ")).not.toContain(key);
    }
    expect(calls2[0]).toMatchObject({
      AIDEAS_CREDENTIAL_OPERATION: "set",
      AIDEAS_CREDENTIAL_TARGET: `aideas:${ORIGIN}`,
    });
  });

  it("reports a refusal as StoreUnavailableError", async () => {
    const { run } = recorder([{ code: 1, stderr: "Access is denied." }]);
    await expect(new WindowsCredentialStore({}, run).set(ORIGIN, newKey())).rejects.toBeInstanceOf(
      StoreUnavailableError,
    );
  });
});

describe("MacKeychainStore (commands)", () => {
  it("writes through `security -i` on stdin and reads with find-generic-password", async () => {
    const key = newKey();
    const { calls, run } = recorder([{ code: 0 }, { code: 0, stdout: `${key}\n` }, { code: 44 }]);
    const store = new MacKeychainStore({}, run);
    await store.set(ORIGIN, key);
    expect(calls[0]).toMatchObject({ file: "/usr/bin/security", args: ["-i"] });
    expect(calls[0]?.input).toBe(
      `add-generic-password -U -s "aideas" -a "${ORIGIN}" -l "AIdeas agent key" -w "${key}"\n`,
    );
    expect(await store.get(ORIGIN)).toBe(key);
    expect(calls[1]?.args).toEqual(["find-generic-password", "-s", "aideas", "-a", ORIGIN, "-w"]);
    expect(await store.delete(ORIGIN)).toBe(false);
  });

  it("names AIDEAS_KEYCHAIN in every command, and refuses a quoted keychain path", async () => {
    const { calls, run } = recorder([{ code: 0 }]);
    await new MacKeychainStore({ AIDEAS_KEYCHAIN: "/tmp/test.keychain-db" }, run).get(ORIGIN);
    expect(calls[0]?.args.at(-1)).toBe("/tmp/test.keychain-db");
    await expect(
      new MacKeychainStore({ AIDEAS_KEYCHAIN: '/tmp/"x' }, run).set(ORIGIN, newKey()),
    ).rejects.toBeInstanceOf(StoreUnavailableError);
  });

  it("reports a locked keychain as StoreUnavailableError", async () => {
    const { run } = recorder([{ code: 36, stderr: "User interaction is not allowed." }]);
    await expect(new MacKeychainStore({}, run).set(ORIGIN, newKey())).rejects.toThrow(
      "User interaction is not allowed.",
    );
  });
});

describe("the system store on this platform (real)", () => {
  it("saves, reads and deletes an agent key", async () => {
    const key = newKey();
    // A unique origin, so the test never touches a real sign-in.
    const origin = `https://test-${randomBytes(6).toString("hex")}.aideas.invalid`;
    if (process.platform === "win32") {
      const store = new WindowsCredentialStore(process.env, runProgram, "aideas-test");
      try {
        await store.set(origin, key);
        expect(await store.get(origin)).toBe(key);
      } finally {
        expect(await store.delete(origin)).toBe(true);
      }
      expect(await store.get(origin)).toBeNull();
    } else if (process.platform === "darwin") {
      // A throwaway unlocked keychain: the login keychain is locked in SSH sessions.
      const dir = await mkdtemp(join(tmpdir(), "aideas-keychain-"));
      const keychain = join(dir, "test.keychain-db");
      const password = randomBytes(12).toString("hex");
      const security = (args: string[]) => runProgram("/usr/bin/security", args, {});
      expect((await security(["create-keychain", "-p", password, keychain])).code).toBe(0);
      try {
        expect((await security(["unlock-keychain", "-p", password, keychain])).code).toBe(0);
        const store = new MacKeychainStore(
          { AIDEAS_KEYCHAIN: keychain },
          runProgram,
          "aideas-test",
        );
        await store.set(origin, key);
        expect(await store.get(origin)).toBe(key);
        expect(await store.delete(origin)).toBe(true);
        expect(await store.get(origin)).toBeNull();
      } finally {
        await security(["delete-keychain", keychain]);
        await rm(dir, { recursive: true, force: true });
      }
    } else {
      // Other systems keep the key in the file store.
      expect(systemStore(process.env, process.platform)).toBeUndefined();
    }
  }, 30_000); // Real system stores start PowerShell or `security`, which can take several seconds on a loaded machine.

  it("AIDEAS_KEY_STORE=file turns the system store off", () => {
    expect(systemStore({ AIDEAS_KEY_STORE: "file" }, "win32")).toBeUndefined();
    expect(systemStore({}, "win32")).toBeInstanceOf(WindowsCredentialStore);
    expect(systemStore({}, "darwin")).toBeInstanceOf(MacKeychainStore);
    expect(systemStore({}, "linux")).toBeUndefined();
  });
});
