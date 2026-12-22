/**
 * The `aideas` command (SPEC section 6, CLI; ticket AID-007). `main` takes its arguments and
 * everything it touches (output, environment, fetch, child processes) as parameters, so tests
 * run it in-process; bin.ts wires in the real ones.
 */
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { Api, ApiError, type Fetch, type Idea, STATUSES, type Status } from "./api.ts";
import type { OpenBrowser } from "./browser.ts";
import {
  type Account,
  browserProfileDir,
  Config,
  configDir,
  DEFAULT_BASE_URL,
  type Env,
  resolveBaseUrl,
  resolveClient,
  slotFor,
  UsageError,
} from "./config.ts";
import {
  agentMailAuthorize,
  approveHeadless,
  headlessReadiness,
  LoginError,
  pollForKey,
} from "./login.ts";
import type { RunProgram } from "./process.ts";
import {
  AGENT_KEY,
  FileStore,
  type KeyStore,
  StoreUnavailableError,
  storeNamed,
  systemStore,
} from "./store.ts";

declare const AIDEAS_CLI_VERSION: string;

/** The version, injected by the build; "0.0.0-source" only when run from source in tests. */
export const VERSION = typeof AIDEAS_CLI_VERSION === "string" ? AIDEAS_CLI_VERSION : "0.0.0-source";

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: Env;
  platform: NodeJS.Platform;
  fetch: Fetch;
  run: RunProgram;
  openBrowser: OpenBrowser;
  sleep?: (ms: number) => Promise<void>;
  /** Tests only: a fake AgentID. */
  agentIdOrigin?: string;
}

function helpText(): string {
  return `aideas ${VERSION}: your ideas in AIdeas, from a terminal.

Usage:
  aideas login [--inbox <address>] [--client <label>] [--json]
  aideas list [--not-built] [--status <status>] [--tag <tag>] [--search <text>] [--json]
  aideas add <title> [--pitch <text>] [--status <status>] [--tag <tag>]... [--next-step <text>]
             [--notes <text>] [--link <label>=<url>]... [--json]
  aideas set <id> [--status <status>] [--title <text>] [--pitch <text>] [--next-step <text>]
             [--notes <text>] [--json]
  aideas skill
  aideas logout
  aideas --version

Commands:
  login    Sign in as an agent with AgentID and save the agent key on this computer. With an
           AgentMail inbox (--inbox, or AGENTMAIL_INBOX_ID), the agentmail CLI, AGENTMAIL_API_KEY
           and a headless browser (Chrome, Edge, or npx playwright-core install
           chromium-headless-shell), it approves the sign-in by itself; otherwise it prints a
           link to open. Many tools may share one inbox: each passes its own --client label
           (claude-code, codex, cursor, grok, ...) and gets its own key, and a new sign-in
           replaces only the key with the same label.
  list     List your ideas. --not-built shows those with status idea, planned or in_progress.
  add      Add an idea.
  set      Change an idea, usually its status: idea, planned, in_progress, done or dropped.
           Agents can't delete ideas; set the status to dropped instead.
  skill    Print the agent guide (/agent.md) from the server.
  logout   Remove the saved agent key from this computer.

Options for every command:
  --base-url <url>   The AIdeas server (default ${DEFAULT_BASE_URL}, or AIDEAS_BASE_URL).
  --client <label>   Which tool you are, such as claude-code or codex (or AIDEAS_CLIENT). It
                     labels your key and every change you make, and picks your saved key.
  --help             Show this help.

The agent key is kept in Windows Credential Manager or the macOS keychain, or in a file only you
can read when those are unavailable (AIDEAS_KEY_STORE=file chooses the file). AIDEAS_AGENT_KEY
overrides the saved key. The key is never printed.

Headless sign-in keeps the browser's profile for each inbox in browser-profiles in the config
directory, so AgentID recognises the browser next time. AIDEAS_BROWSER_PROFILE names another
folder for those profiles, or "off" for a throwaway profile on every sign-in.
`;
}

const COMMON = {
  "base-url": { type: "string" },
  client: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

const OPTIONS = {
  login: { ...COMMON, inbox: { type: "string" }, json: { type: "boolean" } },
  logout: { ...COMMON },
  list: {
    ...COMMON,
    "not-built": { type: "boolean" },
    status: { type: "string" },
    tag: { type: "string" },
    search: { type: "string" },
    json: { type: "boolean" },
  },
  add: {
    ...COMMON,
    pitch: { type: "string" },
    status: { type: "string" },
    tag: { type: "string", multiple: true },
    "next-step": { type: "string" },
    notes: { type: "string" },
    link: { type: "string", multiple: true },
    json: { type: "boolean" },
  },
  set: {
    ...COMMON,
    status: { type: "string" },
    title: { type: "string" },
    pitch: { type: "string" },
    "next-step": { type: "string" },
    notes: { type: "string" },
    json: { type: "boolean" },
  },
  skill: { ...COMMON },
} as const;

type Command = keyof typeof OPTIONS;

function isCommand(value: string): value is Command {
  return Object.hasOwn(OPTIONS, value);
}

function parseStatus(value: string): Status {
  const normalized = value.trim().toLowerCase().replace(/[- ]/g, "_");
  const status = STATUSES.find((candidate) => candidate === normalized);
  if (status === undefined) {
    throw new UsageError(`Unknown status "${value}". Use one of: ${STATUSES.join(", ")}.`);
  }
  return status;
}

function parseLink(value: string): { label: string; url: string } {
  const equals = value.indexOf("=");
  if (equals <= 0 || equals === value.length - 1) {
    throw new UsageError(`A link is <label>=<url>, for example "Repo=https://github.com/me/x".`);
  }
  return { label: value.slice(0, equals).trim(), url: value.slice(equals + 1).trim() };
}

class Context {
  readonly io: Io;
  readonly baseUrl: URL;
  readonly config: Config;
  readonly file: FileStore;
  readonly userAgent: string;
  /** The client label (ADR-015), or undefined when none was given. */
  readonly client: string | undefined;

  constructor(io: Io, baseUrlFlag: string | undefined, clientFlag: string | undefined) {
    this.io = io;
    this.baseUrl = resolveBaseUrl(baseUrlFlag, io.env);
    this.client = resolveClient(clientFlag, io.env);
    const dir = configDir(io.env, io.platform);
    this.config = new Config(dir);
    this.file = new FileStore(dir);
    this.userAgent = `aideas-cli/${VERSION} (node ${process.versions.node}; ${io.platform})`;
  }

  get origin(): string {
    return this.baseUrl.origin;
  }

  /** Where this tool's key and record live: the origin, plus `/<client>` with a label. */
  get slot(): string {
    return slotFor(this.origin, this.client);
  }

  /** "http://localhost:8787", or "http://localhost:8787 as codex" with a client label. */
  get where(): string {
    return this.client === undefined ? this.origin : `${this.origin} as ${this.client}`;
  }

  api(key?: string): Api {
    return new Api({
      baseUrl: this.baseUrl,
      fetch: this.io.fetch,
      userAgent: this.userAgent,
      ...(key === undefined ? {} : { key }),
    });
  }

  system(): KeyStore | undefined {
    return systemStore(this.io.env, this.io.platform, this.io.run);
  }

  /** The agent key for this slot: AIDEAS_AGENT_KEY, else the store `login` recorded. */
  async agentKey(): Promise<string> {
    const fromEnv = this.io.env["AIDEAS_AGENT_KEY"];
    if (fromEnv !== undefined && fromEnv !== "") {
      if (!AGENT_KEY.test(fromEnv)) {
        throw new UsageError("AIDEAS_AGENT_KEY is not an AIdeas agent key (aid1.<id>.<secret>).");
      }
      return fromEnv;
    }
    const account = await this.config.account(this.slot);
    const stores =
      account === undefined
        ? [this.system(), this.file].filter((store) => store !== undefined)
        : [storeNamed(account.store, this.io.env, this.config.dir, this.io.run)];
    for (const store of stores) {
      const key = await store.get(this.slot);
      if (key !== null && AGENT_KEY.test(key)) {
        return key;
      }
    }
    throw new CliError(
      "not_signed_in",
      `This computer has no agent key for ${this.where}. Run: aideas login${this.client === undefined ? "" : ` --client ${this.client}`}`,
    );
  }
}

class CliError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function ideaLine(idea: Idea): string {
  return `${idea.id}  ${idea.status.padEnd(11)}  ${idea.title}\n`;
}

// --- Commands ---------------------------------------------------------------------------------

async function login(ctx: Context, inboxFlag: string | undefined, asJson: boolean): Promise<void> {
  const { io } = ctx;
  const api = ctx.api();
  const started = await api.startLogin(ctx.client);
  const inbox = inboxFlag ?? io.env["AGENTMAIL_INBOX_ID"];
  const readiness = await headlessReadiness(inbox, io.env, io.run);
  const printLink = () => {
    io.stderr(
      "Open this link to sign in with AgentID. It works once, for 10 minutes; treat it like a password and share it only with the person signing in.\n",
    );
    io.stdout(`${started.login_url}\n`);
    io.stderr("Waiting for the sign-in to finish...\n");
  };
  if (readiness.ready) {
    io.stderr(`Approving the sign-in for ${readiness.inbox} with agentmail...\n`);
    const profileDir = browserProfileDir(io.env, io.platform, readiness.inbox);
    try {
      const outcome = await approveHeadless(started.login_url, ctx.origin, readiness.inbox, {
        openBrowser: io.openBrowser,
        authorize: agentMailAuthorize(io.run, io.env),
        ...(profileDir === undefined ? {} : { profileDir }),
        ...(io.agentIdOrigin === undefined ? {} : { agentIdOrigin: io.agentIdOrigin }),
        ...(io.sleep === undefined ? {} : { sleep: io.sleep }),
      });
      if (outcome === "reviewed") {
        // The same consent agentmail gives with accept_disclosure; say so, since it was given here.
        io.stderr(
          `AgentID asked to review the sign-in again; accepted it as ${readiness.inbox}, as agentmail inboxes authorize does.
`,
        );
      }
    } catch (error) {
      if (!(error instanceof LoginError)) {
        throw error;
      }
      io.stderr(`Headless approval did not finish: ${error.message}\n`);
      printLink();
    }
  } else {
    if (readiness.reason !== undefined) {
      io.stderr(`${readiness.reason}\n`);
    }
    printLink();
  }

  const complete = await pollForKey(api, started.poll_secret, started.expires_in, {
    ...(io.sleep === undefined ? {} : { sleep: io.sleep }),
  });
  const key = complete.agent_key;
  const match = AGENT_KEY.exec(key);
  if (match?.[1] === undefined) {
    throw new CliError(
      "unexpected_response",
      "The server returned an agent key in an unknown form.",
    );
  }

  // Save in the system store; fall back to the file when it refuses.
  let store: KeyStore = ctx.file;
  const system = ctx.system();
  if (system !== undefined) {
    try {
      await system.set(ctx.slot, key);
      store = system;
    } catch (error) {
      if (!(error instanceof StoreUnavailableError)) {
        throw error;
      }
      io.stderr(`${error.message}\nSaving the agent key to a file instead.\n`);
    }
  }
  if (store === ctx.file) {
    await ctx.file.set(ctx.slot, key);
  } else {
    // A file copy from an earlier fallback is stale now (the new sign-in revoked it); remove it.
    await ctx.file.delete(ctx.slot);
  }
  const account: Account = {
    agent: { sub: complete.agent.sub, email: complete.agent.email, name: complete.agent.name },
    owner_email: complete.agent.owner_email,
    ...(complete.client === undefined ? {} : { client: complete.client }),
    key_id: match[1],
    key_expires_at: complete.key_expires_at ?? null,
    store: store.name,
    saved_at: new Date().toISOString(),
  };
  await ctx.config.saveAccount(ctx.slot, account);

  if (asJson) {
    io.stdout(
      json({
        base_url: ctx.origin,
        agent: account.agent,
        owner_email: account.owner_email,
        client: account.client ?? null,
        key_id: account.key_id,
        key_expires_at: account.key_expires_at,
        store: account.store,
      }),
    );
    return;
  }
  const expiry =
    account.key_expires_at === null ? "" : ` It expires on ${account.key_expires_at.slice(0, 10)}.`;
  io.stdout(
    `Signed in to ${ctx.origin} as ${account.agent.email}${account.client === undefined ? "" : ` (client ${account.client})`} for ${account.owner_email}.\n` +
      `The agent key is saved in ${store.label}.${expiry}\n`,
  );
}

async function logout(ctx: Context): Promise<void> {
  let removed = false;
  const system = ctx.system();
  if (system !== undefined) {
    try {
      removed = (await system.delete(ctx.slot)) || removed;
    } catch (error) {
      if (!(error instanceof StoreUnavailableError)) {
        throw error;
      }
      ctx.io.stderr(`${error.message}\n`);
    }
  }
  removed = (await ctx.file.delete(ctx.slot)) || removed;
  removed = (await ctx.config.removeAccount(ctx.slot)) || removed;
  ctx.io.stdout(
    removed
      ? `Removed the agent key for ${ctx.where} from this computer. The key itself stays valid until it expires or this tool signs in again.\n`
      : `This computer had no agent key for ${ctx.where}.\n`,
  );
}

async function list(
  ctx: Context,
  values: { "not-built"?: boolean; status?: string; tag?: string; search?: string; json?: boolean },
): Promise<void> {
  const query = new URLSearchParams();
  if (values["not-built"] === true) {
    query.set("not_built", "true");
  }
  if (values.status !== undefined) {
    query.set("status", parseStatus(values.status));
  }
  if (values.tag !== undefined) {
    query.set("tag", values.tag);
  }
  if (values.search !== undefined) {
    query.set("q", values.search);
  }
  const { body, ideas } = await ctx.api(await ctx.agentKey()).listIdeas(query);
  if (values.json === true) {
    ctx.io.stdout(json(body));
    return;
  }
  if (ideas.length === 0) {
    ctx.io.stdout("No ideas.\n");
    return;
  }
  for (const idea of ideas) {
    ctx.io.stdout(ideaLine(idea));
  }
}

async function add(
  ctx: Context,
  title: string,
  values: {
    pitch?: string;
    status?: string;
    tag?: string[];
    "next-step"?: string;
    notes?: string;
    link?: string[];
    json?: boolean;
  },
): Promise<void> {
  const fields: Record<string, unknown> = { title };
  if (values.pitch !== undefined) fields["pitch"] = values.pitch;
  if (values.status !== undefined) fields["status"] = parseStatus(values.status);
  if (values.tag !== undefined) fields["tags"] = values.tag;
  if (values["next-step"] !== undefined) fields["next_step"] = values["next-step"];
  if (values.notes !== undefined) fields["notes"] = values.notes;
  if (values.link !== undefined) fields["links"] = values.link.map(parseLink);
  const { body, idea } = await ctx.api(await ctx.agentKey()).createIdea(fields);
  ctx.io.stdout(values.json === true ? json(body) : `Added ${idea.id}  ${idea.title}\n`);
}

async function set(
  ctx: Context,
  id: string,
  values: {
    status?: string;
    title?: string;
    pitch?: string;
    "next-step"?: string;
    notes?: string;
    json?: boolean;
  },
): Promise<void> {
  const fields: Record<string, unknown> = {};
  if (values.status !== undefined) fields["status"] = parseStatus(values.status);
  if (values.title !== undefined) fields["title"] = values.title;
  if (values.pitch !== undefined) fields["pitch"] = values.pitch;
  if (values["next-step"] !== undefined) fields["next_step"] = values["next-step"];
  if (values.notes !== undefined) fields["notes"] = values.notes;
  if (Object.keys(fields).length === 0) {
    throw new UsageError("Say what to change, for example: aideas set <id> --status done");
  }
  const { body, idea } = await ctx.api(await ctx.agentKey()).updateIdea(id, fields);
  ctx.io.stdout(
    values.json === true ? json(body) : `${idea.id} is now ${idea.status}: ${idea.title}\n`,
  );
}

async function skill(ctx: Context): Promise<void> {
  let text: string;
  try {
    text = await ctx.api().text("/agent.md");
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      throw new CliError("not_found", `${ctx.origin} has no agent guide at /agent.md.`);
    }
    throw error;
  }
  ctx.io.stdout(text.endsWith("\n") ? text : `${text}\n`);
}

// --- Entry ------------------------------------------------------------------------------------

/** Runs one command. Returns the exit code: 0 done, 1 failed, 2 wrong usage. */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  const [first, ...rest] = argv;
  const help = helpText();
  if (first === undefined || first === "--help" || first === "-h" || first === "help") {
    io.stdout(help);
    return first === undefined ? 2 : 0;
  }
  if (first === "--version" || first === "-v" || first === "version") {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  try {
    if (!isCommand(first)) {
      throw new UsageError(`Unknown command "${first}". Run aideas --help.`);
    }
    const parsed = parseCommand(first, rest);
    if (parsed.help) {
      io.stdout(help);
      return 0;
    }
    const ctx = new Context(io, parsed.baseUrl, parsed.client);
    await parsed.run(ctx);
    return 0;
  } catch (error) {
    return report(error, io);
  }
}

interface Parsed {
  help: boolean;
  baseUrl: string | undefined;
  client: string | undefined;
  run: (ctx: Context) => Promise<void>;
}

function parse<const O extends ParseArgsOptionsConfig>(args: string[], options: O) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

function parseCommand(command: Command, args: string[]): Parsed {
  const common = (values: { help?: boolean; "base-url"?: string; client?: string }) => ({
    help: values.help === true,
    baseUrl: values["base-url"],
    client: values.client,
  });
  const noPositionals = (positionals: string[]) => {
    if (positionals.length > 0) {
      throw new UsageError(`aideas ${command} takes no arguments; got "${positionals.join(" ")}".`);
    }
  };
  switch (command) {
    case "login": {
      const { values, positionals } = parse(args, OPTIONS.login);
      noPositionals(positionals);
      return { ...common(values), run: (ctx) => login(ctx, values.inbox, values.json === true) };
    }
    case "logout": {
      const { values, positionals } = parse(args, OPTIONS.logout);
      noPositionals(positionals);
      return { ...common(values), run: logout };
    }
    case "list": {
      const { values, positionals } = parse(args, OPTIONS.list);
      noPositionals(positionals);
      return { ...common(values), run: (ctx) => list(ctx, values) };
    }
    case "add": {
      const { values, positionals } = parse(args, OPTIONS.add);
      const title = positionals.join(" ").trim();
      if (title === "" && values.help !== true) {
        throw new UsageError('Give the idea a title: aideas add "My idea"');
      }
      return { ...common(values), run: (ctx) => add(ctx, title, values) };
    }
    case "set": {
      const { values, positionals } = parse(args, OPTIONS.set);
      const [id, ...extra] = positionals;
      if ((id === undefined || extra.length > 0) && values.help !== true) {
        throw new UsageError("Name exactly one idea: aideas set <id> --status <status>");
      }
      return { ...common(values), run: (ctx) => set(ctx, id ?? "", values) };
    }
    case "skill": {
      const { values, positionals } = parse(args, OPTIONS.skill);
      noPositionals(positionals);
      return { ...common(values), run: skill };
    }
  }
}

function report(error: unknown, io: Io): number {
  if (error instanceof UsageError) {
    io.stderr(`aideas: ${error.message}\n`);
    return 2;
  }
  if (error instanceof ApiError) {
    const hint = error.status === 401 ? " Run aideas login to sign in again." : "";
    io.stderr(`aideas: ${error.message} (${error.code})${hint}\n`);
    return 1;
  }
  if (error instanceof CliError || error instanceof LoginError) {
    io.stderr(`aideas: ${error.message}\n`);
    return 1;
  }
  if (error instanceof StoreUnavailableError) {
    io.stderr(`aideas: ${error.message}\n`);
    return 1;
  }
  io.stderr(`aideas: ${error instanceof Error ? error.message : String(error)}\n`);
  return 1;
}
