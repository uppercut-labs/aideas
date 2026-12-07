/**
 * Where the CLI keeps its files, and the non-secret record of each sign-in.
 *
 * The config directory is AIDEAS_CONFIG_DIR when set, otherwise %APPDATA%\aideas on Windows and
 * $XDG_CONFIG_HOME/aideas (default ~/.config/aideas) elsewhere. `config.json` there records, per
 * AIdeas origin and client label (a slot, see `slotFor`), who signed in and which store holds the
 * agent key. The key itself is never in
 * this file; see store.ts.
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_BASE_URL = "https://aideas-app.pages.dev";

export type Env = Readonly<Record<string, string | undefined>>;

export type StoreName = "windows-credential-manager" | "macos-keychain" | "file";

/** What `aideas login` records about one sign-in. */
export interface Account {
  agent: { sub: string; email: string; name: string | null };
  /** The client label the key was collected with (ADR-015); absent for older records. */
  client?: string;
  owner_email: string;
  key_id: string;
  key_expires_at: string | null;
  store: StoreName;
  saved_at: string;
}

interface ConfigFile {
  version: 1;
  accounts: Record<string, Account>;
}

export class UsageError extends Error {}

export function configDir(env: Env, platform: NodeJS.Platform): string {
  const override = env["AIDEAS_CONFIG_DIR"];
  if (override !== undefined && override !== "") {
    return override;
  }
  if (platform === "win32") {
    const appData = env["APPDATA"];
    return join(
      appData !== undefined && appData !== "" ? appData : join(homedir(), "AppData", "Roaming"),
      "aideas",
    );
  }
  const xdg = env["XDG_CONFIG_HOME"];
  return join(xdg !== undefined && xdg !== "" ? xdg : join(homedir(), ".config"), "aideas");
}

/**
 * The folder that holds the headless browser's profiles, one per AgentMail inbox, or undefined
 * when `AIDEAS_BROWSER_PROFILE=off` asks for a throwaway profile on every sign-in.
 * `AIDEAS_BROWSER_PROFILE` may also name another folder; the default is `browser-profiles` in
 * the config directory.
 *
 * Keeping the profile lets AgentID recognise the browser it already enrolled for the inbox, so
 * repeated sign-ins reuse one enrollment instead of making a new one each time (AgentID limits
 * new enrollments per inbox; ADR-018).
 */
export function browserProfileRoot(env: Env, platform: NodeJS.Platform): string | undefined {
  const setting = env["AIDEAS_BROWSER_PROFILE"]?.trim();
  if (setting?.toLowerCase() === "off") {
    return undefined;
  }
  return setting !== undefined && setting !== ""
    ? setting
    : join(configDir(env, platform), "browser-profiles");
}

/**
 * A folder name for an inbox: lowercased, with anything but letters, digits, `@`, `.`, `_` and
 * `-` turned into `_`, no leading dot, at most 100 characters. It never leaves the root.
 */
export function profileFolderName(inbox: string): string {
  const name = inbox
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9@._-]/g, "_")
    .replace(/^\.+/, (dots) => "_".repeat(dots.length))
    .slice(0, 100);
  return name === "" ? "_" : name;
}

/** The browser profile for one inbox's headless sign-ins, or undefined when turned off. */
export function browserProfileDir(
  env: Env,
  platform: NodeJS.Platform,
  inbox: string,
): string | undefined {
  const root = browserProfileRoot(env, platform);
  return root === undefined ? undefined : join(root, profileFolderName(inbox));
}

/**
 * The AIdeas origin to talk to: --base-url, then AIDEAS_BASE_URL, then production. Plain http is
 * allowed only for this computer, so an agent key never crosses a network unencrypted.
 */
export function resolveBaseUrl(flag: string | undefined, env: Env): URL {
  const raw = flag ?? env["AIDEAS_BASE_URL"] ?? DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError(`The base URL "${raw}" is not a URL.`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new UsageError(
      `The base URL must use https (plain http only for localhost); got ${url.origin}.`,
    );
  }
  return new URL(url.origin);
}

/**
 * The client label (ADR-015): --client, then AIDEAS_CLIENT, else none (the server then labels the
 * key "unlabeled"). Trimmed and lowercased; it must be a slug of 1 to 32 characters, the same
 * rule as the server's.
 */
export function resolveClient(flag: string | undefined, env: Env): string | undefined {
  const raw = flag ?? env["AIDEAS_CLIENT"];
  if (raw === undefined || (flag === undefined && raw.trim() === "")) {
    return undefined;
  }
  const label = raw.trim().toLowerCase();
  if (label.length > 32 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(label)) {
    throw new UsageError(
      `The client label "${raw}" must be 1 to 32 lowercase letters, digits and hyphens, such as claude-code or codex.`,
    );
  }
  return label;
}

/** Where one tool's key and record live: the origin, plus `/<client>` when it has a label. */
export function slotFor(origin: string, client: string | undefined): string {
  return client === undefined ? origin : `${origin}/${client}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAccount(value: unknown): value is Account {
  return (
    isRecord(value) &&
    isRecord(value["agent"]) &&
    typeof value["agent"]["email"] === "string" &&
    typeof value["owner_email"] === "string" &&
    typeof value["key_id"] === "string" &&
    (value["store"] === "windows-credential-manager" ||
      value["store"] === "macos-keychain" ||
      value["store"] === "file")
  );
}

export class Config {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  get path(): string {
    return join(this.dir, "config.json");
  }

  private async read(): Promise<ConfigFile> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return { version: 1, accounts: {} };
      }
      throw error;
    }
    const parsed: unknown = JSON.parse(text);
    const accounts: Record<string, Account> = {};
    if (isRecord(parsed) && isRecord(parsed["accounts"])) {
      for (const [origin, account] of Object.entries(parsed["accounts"])) {
        if (isAccount(account)) {
          accounts[origin] = account;
        }
      }
    }
    return { version: 1, accounts };
  }

  private async write(file: ConfigFile): Promise<void> {
    await writePrivateFile(this.dir, this.path, `${JSON.stringify(file, null, 2)}\n`);
  }

  async account(origin: string): Promise<Account | undefined> {
    return (await this.read()).accounts[origin];
  }

  async saveAccount(origin: string, account: Account): Promise<void> {
    const file = await this.read();
    file.accounts[origin] = account;
    await this.write(file);
  }

  async removeAccount(origin: string): Promise<boolean> {
    const file = await this.read();
    if (file.accounts[origin] === undefined) {
      return false;
    }
    delete file.accounts[origin];
    await this.write(file);
    return true;
  }
}

export function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

/**
 * Writes a file only its owner can read (0600, in a 0700 directory), replacing it atomically.
 * On Windows the modes are not enforced; the per-user profile folder's access list protects it.
 */
export async function writePrivateFile(dir: string, path: string, text: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, text, { mode: 0o600 });
  // writeFile keeps the mode of a leftover file from an interrupted run; set it again.
  await chmod(temporary, 0o600);
  await rename(temporary, path);
}
