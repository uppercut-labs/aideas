/**
 * Where the agent key lives (SPEC section 6, CLI): the operating system's secret store, falling
 * back to a file only its owner can read.
 *
 *   Windows   Credential Manager, a generic credential named "aideas:<slot>", written through
 *             Windows PowerShell's CredWrite/CredRead (no native module to install).
 *   macOS     The login keychain (or AIDEAS_KEYCHAIN), service "aideas", account "<slot>",
 *             written with /usr/bin/security reading its command from stdin.
 *   Elsewhere The file store.
 *
 * A slot is the AIdeas origin, or `<origin>/<client label>` when the key was collected with a
 * client label (ADR-015), so each tool on one computer keeps its own key. The stores' `origin`
 * parameters take a slot.
 *
 * The file store is `credentials.json` in the config directory with permissions 600. It is used
 * when AIDEAS_KEY_STORE=file, on other systems, and when the system store refuses (for example
 * a locked keychain over SSH). The key always travels to helper programs on stdin, never in argv.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Env, isNodeError, type StoreName, writePrivateFile } from "./config.ts";
import { type RunProgram, runProgram } from "./process.ts";

/** The agent key's shape: `aid1.<key id>.<secret>` (SPEC section 4). */
export const AGENT_KEY =
  /^aid1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/;

export interface KeyStore {
  readonly name: StoreName;
  /** Words for people: "Windows Credential Manager". */
  readonly label: string;
  get(origin: string): Promise<string | null>;
  set(origin: string, key: string): Promise<void>;
  /** Returns whether a key was there. */
  delete(origin: string): Promise<boolean>;
}

/** The system store refused or failed; the caller may fall back to the file store. */
export class StoreUnavailableError extends Error {}

function checkKey(key: string): void {
  if (!AGENT_KEY.test(key)) {
    throw new Error("Refusing to store a value that is not an AIdeas agent key.");
  }
}

/**
 * Slots become account names inside helper commands, so allow only URL origin characters and an
 * optional `/<client label>`.
 */
function checkOrigin(origin: string): void {
  if (!/^https?:\/\/[A-Za-z0-9.:[\]-]+(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(origin)) {
    throw new Error(`Not an origin: ${origin}`);
  }
}

// --- File -----------------------------------------------------------------------------------

export class FileStore implements KeyStore {
  readonly name = "file" as const;
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  get path(): string {
    return join(this.dir, "credentials.json");
  }

  get label(): string {
    return `the file ${this.path} (permissions 600)`;
  }

  private async read(): Promise<Record<string, string>> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return {};
      }
      throw error;
    }
    const parsed: unknown = JSON.parse(text);
    const keys: Record<string, string> = {};
    if (typeof parsed === "object" && parsed !== null && "keys" in parsed) {
      const stored: unknown = parsed.keys;
      if (typeof stored === "object" && stored !== null) {
        for (const [origin, key] of Object.entries(stored)) {
          if (typeof key === "string") {
            keys[origin] = key;
          }
        }
      }
    }
    return keys;
  }

  private async write(keys: Record<string, string>): Promise<void> {
    await writePrivateFile(
      this.dir,
      this.path,
      `${JSON.stringify({ version: 1, keys }, null, 2)}\n`,
    );
  }

  async get(origin: string): Promise<string | null> {
    return (await this.read())[origin] ?? null;
  }

  async set(origin: string, key: string): Promise<void> {
    checkKey(key);
    const keys = await this.read();
    keys[origin] = key;
    await this.write(keys);
  }

  async delete(origin: string): Promise<boolean> {
    const keys = await this.read();
    if (keys[origin] === undefined) {
      return false;
    }
    delete keys[origin];
    await this.write(keys);
    return true;
  }
}

// --- Windows Credential Manager -------------------------------------------------------------

/**
 * Windows PowerShell 5.1 ships with every Windows 11 and can call CredWrite, CredRead and
 * CredDelete. The operation and target come from the environment, the key from stdin; the script
 * prints the key for `get` and exits 3 when there is no such credential.
 */
const CREDENTIAL_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using FILETIME = System.Runtime.InteropServices.ComTypes.FILETIME;
public static class AideasCredentials {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public FILETIME LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob;
    public int Persist; public int AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWriteW(ref CREDENTIAL credential, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr buffer);
  private const int GENERIC = 1, PERSIST_LOCAL_MACHINE = 2, NOT_FOUND = 1168;
  public static void Write(string target, string user, string secret) {
    IntPtr blob = Marshal.StringToCoTaskMemUni(secret);
    try {
      CREDENTIAL credential = new CREDENTIAL();
      credential.Type = GENERIC; credential.TargetName = target; credential.UserName = user;
      credential.CredentialBlob = blob; credential.CredentialBlobSize = secret.Length * 2;
      credential.Persist = PERSIST_LOCAL_MACHINE;
      if (!CredWriteW(ref credential, 0)) { throw new Win32Exception(Marshal.GetLastWin32Error()); }
    } finally { Marshal.ZeroFreeCoTaskMemUnicode(blob); }
  }
  public static string Read(string target) {
    IntPtr pointer;
    if (!CredReadW(target, GENERIC, 0, out pointer)) {
      int error = Marshal.GetLastWin32Error();
      if (error == NOT_FOUND) { return null; }
      throw new Win32Exception(error);
    }
    try {
      CREDENTIAL credential = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
      return Marshal.PtrToStringUni(credential.CredentialBlob, credential.CredentialBlobSize / 2);
    } finally { CredFree(pointer); }
  }
  public static bool Delete(string target) {
    if (CredDeleteW(target, GENERIC, 0)) { return true; }
    int error = Marshal.GetLastWin32Error();
    if (error == NOT_FOUND) { return false; }
    throw new Win32Exception(error);
  }
}
'@
$target = $env:AIDEAS_CREDENTIAL_TARGET
switch ($env:AIDEAS_CREDENTIAL_OPERATION) {
  'set' { [AideasCredentials]::Write($target, 'AIdeas agent key', [Console]::In.ReadLine()) }
  'get' { $secret = [AideasCredentials]::Read($target); if ($null -eq $secret) { exit 3 }; [Console]::Out.Write($secret) }
  'delete' { if (-not [AideasCredentials]::Delete($target)) { exit 3 } }
  default { throw 'Unknown operation.' }
}
`;

export class WindowsCredentialStore implements KeyStore {
  readonly name = "windows-credential-manager" as const;
  readonly label = "Windows Credential Manager";
  private readonly env: Env;
  private readonly run: RunProgram;
  private readonly prefix: string;

  constructor(env: Env, run: RunProgram = runProgram, prefix = "aideas") {
    this.env = env;
    this.run = run;
    this.prefix = prefix;
  }

  private async call(operation: "get" | "set" | "delete", origin: string, input?: string) {
    checkOrigin(origin);
    const root = this.env["SystemRoot"] ?? this.env["SYSTEMROOT"] ?? "C:\\Windows";
    const powershell = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const encoded = Buffer.from(CREDENTIAL_SCRIPT, "utf16le").toString("base64");
    let result: Awaited<ReturnType<RunProgram>>;
    try {
      result = await this.run(
        powershell,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        {
          ...(input === undefined ? {} : { input }),
          env: {
            ...this.env,
            AIDEAS_CREDENTIAL_OPERATION: operation,
            AIDEAS_CREDENTIAL_TARGET: `${this.prefix}:${origin}`,
          },
        },
      );
    } catch (error) {
      throw new StoreUnavailableError(
        `Windows Credential Manager is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (result.code !== 0 && result.code !== 3) {
      throw new StoreUnavailableError(
        `Windows Credential Manager refused the ${operation} (exit ${result.code}): ${firstLine(result.stderr)}`,
      );
    }
    return result;
  }

  async get(origin: string): Promise<string | null> {
    const result = await this.call("get", origin);
    return result.code === 3 ? null : result.stdout.trim();
  }

  async set(origin: string, key: string): Promise<void> {
    checkKey(key);
    await this.call("set", origin, `${key}\n`);
  }

  async delete(origin: string): Promise<boolean> {
    return (await this.call("delete", origin)).code === 0;
  }
}

// --- macOS keychain -------------------------------------------------------------------------

const SECURITY = "/usr/bin/security";
const NOT_FOUND_EXIT = 44;

export class MacKeychainStore implements KeyStore {
  readonly name = "macos-keychain" as const;
  readonly label: string;
  private readonly run: RunProgram;
  private readonly keychain: string | undefined;
  private readonly service: string;

  constructor(env: Env, run: RunProgram = runProgram, service = "aideas") {
    const keychain = env["AIDEAS_KEYCHAIN"];
    this.keychain = keychain === undefined || keychain === "" ? undefined : keychain;
    this.label =
      this.keychain === undefined ? "the macOS login keychain" : `the keychain ${this.keychain}`;
    this.run = run;
    this.service = service;
  }

  private keychainArgs(): string[] {
    return this.keychain === undefined ? [] : [this.keychain];
  }

  private async call(args: string[], input?: string) {
    try {
      return await this.run(SECURITY, args, input === undefined ? {} : { input });
    } catch (error) {
      throw new StoreUnavailableError(
        `The macOS keychain is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async get(origin: string): Promise<string | null> {
    checkOrigin(origin);
    const result = await this.call([
      "find-generic-password",
      "-s",
      this.service,
      "-a",
      origin,
      "-w",
      ...this.keychainArgs(),
    ]);
    if (result.code === NOT_FOUND_EXIT) {
      return null;
    }
    if (result.code !== 0) {
      throw new StoreUnavailableError(
        `The macOS keychain refused the read (exit ${result.code}): ${firstLine(result.stderr)}`,
      );
    }
    return result.stdout.trim();
  }

  async set(origin: string, key: string): Promise<void> {
    checkOrigin(origin);
    checkKey(key);
    if (this.keychain !== undefined && /["\\\r\n]/.test(this.keychain)) {
      throw new StoreUnavailableError("AIDEAS_KEYCHAIN contains a quote, backslash or newline.");
    }
    // `security -i` reads the command from stdin, so the key never appears in a process list.
    // The key, origin and keychain are checked above to hold no quote, backslash or newline.
    const keychain = this.keychain === undefined ? "" : ` "${this.keychain}"`;
    const command = `add-generic-password -U -s "${this.service}" -a "${origin}" -l "AIdeas agent key" -w "${key}"${keychain}\n`;
    const result = await this.call(["-i"], command);
    if (result.code !== 0) {
      throw new StoreUnavailableError(
        `The macOS keychain refused the write (exit ${result.code}): ${firstLine(result.stderr)}`,
      );
    }
  }

  async delete(origin: string): Promise<boolean> {
    checkOrigin(origin);
    const result = await this.call([
      "delete-generic-password",
      "-s",
      this.service,
      "-a",
      origin,
      ...this.keychainArgs(),
    ]);
    if (result.code === NOT_FOUND_EXIT) {
      return false;
    }
    if (result.code !== 0) {
      throw new StoreUnavailableError(
        `The macOS keychain refused the delete (exit ${result.code}): ${firstLine(result.stderr)}`,
      );
    }
    return true;
  }
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? "";
}

// --- Choosing ---------------------------------------------------------------------------------

/** The system store for this platform, or undefined when there is none (or AIDEAS_KEY_STORE=file). */
export function systemStore(
  env: Env,
  platform: NodeJS.Platform,
  run: RunProgram = runProgram,
): KeyStore | undefined {
  if (env["AIDEAS_KEY_STORE"] === "file") {
    return undefined;
  }
  if (platform === "win32") {
    return new WindowsCredentialStore(env, run);
  }
  if (platform === "darwin") {
    return new MacKeychainStore(env, run);
  }
  return undefined;
}

export function storeNamed(
  name: StoreName,
  env: Env,
  configDirectory: string,
  run: RunProgram = runProgram,
): KeyStore {
  switch (name) {
    case "windows-credential-manager":
      return new WindowsCredentialStore(env, run);
    case "macos-keychain":
      return new MacKeychainStore(env, run);
    case "file":
      return new FileStore(configDirectory);
  }
}
