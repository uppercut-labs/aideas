# AGENTS.md

How to work in the AIdeas repository. Every agent (Claude Code, Codex, Cursor and the rest) follows this file. `CLAUDE.md` only points here.

AIdeas keeps a person's ideas, and any of that person's agents can sign in with AgentID as itself to read and change them. The product contract is in [docs/](docs/):

- [docs/SPEC.md](docs/SPEC.md): the implementation contract. When sources disagree, trust the ticket's scope and criteria first, then SPEC and the [glossary](docs/GLOSSARY.md), then [ADRs](docs/ADR.md), then this file, then existing code.
- [CODING_STANDARDS.md](CODING_STANDARDS.md): how the code is written.
- [RELEASING.md](RELEASING.md): how a release goes out, and [CHANGELOG.md](CHANGELOG.md).

The development repository is private and also keeps the planning documents and the owner's operating notes, which never go public (RELEASING.md, "The public copy"): `docs/tickets/` (AID-001 to AID-009, in build order, each also a GitHub issue, AID-00N is issue #N), `docs/PREREQUISITES.md`, `docs/LEFTOVERS.md`, `docs/PROJECT.md`, `docs/LESSONS.md` and `docs/OPERATIONS.md` (where secrets live, the shared inbox, repository access, the Grok Bot leg). When you work there, read `docs/OPERATIONS.md` too.

## Layout

| Path | What it holds |
| --- | --- |
| `src/worker.ts` | The Worker entry point (Pages advanced mode). Bundled to `dist/_worker.js` |
| `src/app.ts` | The Hono app: routes, security headers, the JSON error handler, `GET /api/me` |
| `src/env.ts` | The `Env` type: plain variables (generated) and secrets (listed by hand) |
| `src/errors.ts` | `ApiError` and the error codes from SPEC rule 10 |
| `src/db.ts` | `sql(env)`, the Neon HTTP client for a request |
| `src/agent-login.ts` | Agent login (SPEC rule 3): start (with the optional client label), the redirect to AgentID, the callback and the poll |
| `src/client-label.ts` | Client labels (ADR-015): the tool that signed in for a key, its slug rule and the `unlabeled` default |
| `src/agentid.ts` | AgentID's issuer, scopes and claim rules (SPEC rule 1) |
| `src/oidc.ts` | A generic OIDC relying party on `jose`: discovery, PKCE S256, code exchange, ID token checks (SPEC rule 2) |
| `src/keys.ts` | Agent keys (SPEC rule 4) and `requireAgentKey` (the middleware for agent-only routes, which also takes the per-key rate limit) |
| `src/callers.ts` | `requireCaller` (an agent by its key, or a person by their Neon Auth session, with the Origin check and rate limit), `requirePerson`, `requireScope` and person-to-owner linking |
| `src/person-auth.ts` | People's sign-in with Neon Auth by email link (ADR-002): the `/api/auth/*` allowlist through `@neon/auth/server`, the sign-in link's verifier exchange, and the `PersonAuth` interface tests fake |
| `src/landing.ts` | The landing page, with "Connect your agent" (the MCP URL and the `aideas login` steps) |
| `src/agent-guide.ts` | The agent guide (AID-006): how an agent signs in (the `aideas` command, HTTP, MCP) with its client label, every REST route and MCP tool with an example, `not_built` and next steps, the safety rules. Document every new agent-facing route here; a unit test fails otherwise |
| `src/agent-site.ts` | The agent-readable site on `@uppercut-labs/agent-ready-site`, rendered per request for the origin asked: `/agent`, `/agent.md`, `/index.md`, `/llms.txt`, `/llms-full.txt`, `/preload-for-agents` |
| `src/site-page.ts` | The public pages' shell: the kit's head tags (canonical, `describedby`, Markdown alternate, JSON-LD), the share image and Twitter card tags, the icons, header and `<main>`; `codeBlock` (focusable, named, with the Copy button from `public/site.js`) |
| `src/not-found.ts` | The HTML 404 page for an unknown address (`app.ts` serves it when the static assets have nothing; unknown `/api/` paths stay JSON) |
| `src/csp.ts` | The content security policies: the base policy of every response and the public pages' policy (the base plus `script-src 'self'` for `public/site.js`). No inline script or style |
| `src/web-app.ts` | Serves the web app shell at `/sign-in`, `/ideas`, `/ideas/:id` and `/agents`, behind Neon Auth's page gate |
| `src/agents.ts` | `GET /api/agents` (each agent's working keys and MCP grants by client label, and the person's own MCP grants), `POST /api/agents/:sub/cut-off`, `POST /api/agents/:sub/keys/:id/revoke` and `POST /api/grants/:id/revoke`, for the person only |
| `src/ideas.ts` | The ideas domain layer for REST and MCP (SPEC rules 6 to 8): validation, owner-scoped queries, and writes that record a Change in the same transaction |
| `src/mcp-oauth.ts` | The MCP connector (SPEC rule 5, ADR-016): the OAuth 2.1 authorization server and the `/mcp` resource on `@cloudflare/workers-oauth-provider` (one per origin), the `/authorize` page's choices, and the AgentID branch's callback |
| `src/mcp-grants.ts` | MCP grants in Postgres (`mcp_grants`): who each grant acts for, its client label, and the per-request check that refuses revoked grants and cut-off agents |
| `src/mcp-tools.ts` | The MCP server (Streamable HTTP, stateless): `list_ideas`, `get_idea`, `create_idea`, `update_idea`, `list_changes` on the ideas domain layer |
| `src/mcp-pages.ts` | The branded MCP authorization page and its error page (`branded-sign-in`, neutral treatment for every client) |
| `src/ideas-routes.ts` | The ideas REST API for agents and the person: `GET/POST /api/ideas`, `GET/PATCH /api/ideas/:id`, `GET /api/ideas/:id/changes`, and `DELETE /api/ideas/:id` (the person's soft delete; 403 for agents) |
| `src/crypto.ts` | Random tokens, SHA-256, constant-time comparison, sealing under `SEALING_KEY` |
| `src/rate-limit.ts` | `enforceLimit` and the SPEC rule 9 policies, on `@uppercut-labs/fixed-window-limit` with counters in Neon |
| `src/worker-configuration.d.ts` | Generated by `npm run types` from `wrangler.jsonc`. Don't edit it |
| `public/` | Static files, copied into `dist/`: the server-rendered pages' `styles.css` and `site.js` (the Copy buttons, loaded from its own file because the policy allows no inline script), the favicon (`favicon.svg`, `favicon.ico`), `apple-touch-icon.png`, the share image `og-image.png`, and AgentID's marks in `brand/` (docs/BRAND-ASSETS.md) |
| `web/` | The people's web app (Vite, React, Tailwind, shadcn on Radix; built under `better-ui`). Its own npm package and lockfile; `npm run build` installs it and builds it into `dist/app/` |
| `migrations/` | Plain SQL migrations, `0001_name.sql` onwards. Append only |
| `scripts/` | Build, dev server, migrations, Neon branches, preview deploys, the real sign-in checks (`agent-login-e2e.ts`, `mcp-e2e.ts`), the agent suite (`agents-e2e.ts`, `e2e-report.ts`, `grok-leg.ts`), the agent guide's drift check (`check-agent-guide.ts`), `web-fixture.ts` (the web app with a synthetic API, for browser checks), and the release tools: `agentid-doctor.ts`, `public-export.ts` (the public copy and its check) and `release.ts` (preflight and verify; RELEASING.md) (TypeScript run by Node directly). `scripts/lib/` holds what they share: Neon branches, migrations, the headless sign-in browser with the kept profile per inbox (`signin-browser.ts`), the MCP sign-in through AgentID (`mcp-agentid.ts`), the agent runners (`agent-runners.ts`), the local server on a temporary branch (`local-aideas.ts`) and the person's view (`person-view.ts`) |
| `test/` | Unit tests (Vitest). `test/fake-agentid.ts` is a local AgentID that signs real ES256 tokens, `test/fake-kv.ts` an in-memory KV namespace, `test/mcp-client.ts` a scripted MCP client (registration, PKCE, tokens, tool calls), and `test/stubs/` stands in for Workers-only modules |
| `test/integration/` | Integration tests on a temporary Neon branch (`npm run test:integration`) |
| `cli/` | The `aideas` command, package `@uppercut-labs/aideas` (ADR-012, ADR-014): `src/` (commands, API client, login, key stores), `test/` (Vitest, with a fake AIdeas and AgentID), `scripts/` (build, packed-tarball test, real login check) |
| `docs/` | SPEC, ADRs, glossary and brand assets; in the private development repository also the planning documents and operating notes |

## Setup

Node 24 LTS is required (`.nvmrc`, `engines`, and `engine-strict` in `.npmrc`). npm refuses to install under another major.

```sh
fnm use        # or: nvm use. Reads .nvmrc
npm ci
```

npm 12 asks before running install scripts. `esbuild` and `workerd` are approved in `package.json` (`allowScripts`); when a dependency upgrade changes their versions, approve the new ones with `npm install-scripts approve <name>`.

## The gate: `npm run check`

```sh
npm run check
```

It runs, in order: `typecheck` (tsc, strict), `lint` (Biome lint, format and import order, failing on warnings), `test` (Vitest unit tests, including `cli/test/`), `build` and `test:cli-pack` (packs the CLI, installs the tarball and runs it against a local fake). Every commit you hand over passes it. `npm run fix` applies Biome's safe fixes and formatting.

`npm run test:integration` runs `test/integration/` against a temporary Neon branch (made and deleted by the run, about 20 seconds). It needs `NEON_API_KEY` (`.env.local`), so it isn't part of `check`; run it before every push that touches routes, SQL or migrations.

Don't weaken the gate to get green: no skipped or deleted valid tests, no `biome-ignore` or `@ts-expect-error` without a one-line reason next to it, and no loosened `tsconfig.json` or `biome.json`.

## Running locally

```sh
cp .dev.vars.example .dev.vars   # once; fill in the values
npm run dev                      # http://localhost:8787
```

`npm run dev` rebuilds on every change (the Worker and `web/`) and serves `dist/` with `wrangler pages dev` on port 8787, the port AgentID's local callback (`http://localhost:8787/auth/agentid/callback`) is registered for. It prints its own process ID, wrangler's and the web build's. Stop it with Ctrl+C, or by those exact PIDs (`taskkill /PID <pid> /T /F` on Windows, `kill <pid>` elsewhere). Never stop processes by name.

## Database (Neon)

Neon project `aideas` (ID `shy-wave-37404480`, org Uppercut Labs, AWS us-east-2, Postgres 18). Its branches:

| Branch | Used by |
| --- | --- |
| `main` | Production (`https://aideas-app.pages.dev`) |
| `preview` | Every preview deployment |
| `check-migrations-<time>` and the like | Temporary; scripts and tests make and delete them |

The database scripts need `NEON_API_KEY`: copy `.env.example` to `.env.local` and fill it in (or export it in the shell for one command). Never print it.

```sh
npm run db:check                         # fresh branch, empty database: apply all migrations twice, check every SPEC table, delete the branch
npm run db:migrate -- --branch preview   # apply pending migrations to a branch
npm run db:migrate -- --branch main      # production: only after the migration is merged to main
```

To change the schema, add the next numbered file in `migrations/`. Never edit an applied migration: `db:migrate` records each file's checksum and fails when one changed. Run `npm run db:check` before you push. Then apply the migration to `preview` for your preview deploy, and to `main` after the merge.

Integration tests that need a real database use `withTemporaryDatabase(prefix, fn)` from `scripts/lib/neon.ts`, or `createBranch(temporaryBranchName(prefix))` with `deleteBranch` in `afterAll`. It makes a branch of `main` with an empty database, hands `fn` its direct and pooled connection strings, and deletes the branch afterwards, even on failure. Apply the migrations inside `fn` with `applyMigrations(directUri)`.

Temporary branches are deleted in every case: `createBranch` deletes a branch whose setup failed after Neon made it, `deleteBranch` retries network errors, 423, 429 and 5xx and treats a missing branch as deleted, and `npm run test:integration` stamps its run (`test/integration-setup.ts`) so every branch it makes is named `<prefix>-<run>` and its global teardown deletes any that a test left behind. Name a new test's branch with `temporaryBranchName`, never a bare timestamp.

## Deploying

Cloudflare Pages project `aideas-app` on the Uppercut Labs account, connected to this repository through Cloudflare's own Git integration (never GitHub Actions):

- **Preview:** every push to a branch other than `main` builds a preview. It is served at `https://<branch>.aideas-app.pages.dev` (the branch name lowercased, other characters turned into `-`) and at a per-commit URL. Cloudflare comments on the pull request with both.
- **Production:** a push to `main` (a merged pull request) builds and replaces `https://aideas-app.pages.dev`.
- **Build:** `npm run build` writes `dist/`; Cloudflare reads `wrangler.jsonc` for the compatibility date, flags and variables.
- **By hand:** `npm run deploy:preview` uploads your working tree as a preview of the current branch, when you can't wait for the Git build. It refuses `main`. Never deploy production by hand.

Check a deployment with curl, for example `curl -s https://aideas-app.pages.dev/health`.

## Agent sign-in end to end (real AgentID)

`npm run e2e:agent-login` drives a real AgentID agent login headlessly against a running AIdeas: it starts a login, opens `login_url` in headless Chromium, reads the `auth_token` from AgentID's waiting page (only from `https://auth.agentid.com`), approves it with `agentmail inboxes authorize`, then polls for the key and calls `GET /api/me`. With `--client` labels it signs in through one shared inbox once per label (ADR-015) and checks every label's key still works afterwards, that they are one agent, and that each Change names its client (it leaves one idea with status `dropped`, so point it at a database you can throw away). With several `--inbox` values and no labels it checks they share one owner; `--check-expiry` also waits out a login and expects 404.

```sh
npm run dev   # in another terminal, with AGENTID_*, SEALING_KEY and DATABASE_URL in .dev.vars
npm run e2e:agent-login -- --inbox my-agents@agentmail.to --client claude-code --client codex
```

It needs `AGENTMAIL_API_KEY` (an AgentMail key with App: Connect and App: Share Owner) in `.env.local` or the environment, the `agentmail` CLI on PATH (`npm install -g agentmail-cli` on macOS and Linux; on Windows 11 x64 the release's `agentmail-cli-x86_64-pc-windows-msvc.zip`, because npm ships no Windows binary), and Playwright's headless Chromium (`npx playwright-core install chromium-headless-shell`). AgentID only redirects to registered callbacks, which are production and `http://localhost:8787`; preview deployments can't complete a sign-in.

Every agent signs in through the owner's one shared inbox (ADR-015), each tool with its own client label (`claude-code`, `codex`, `cursor`, `grok`). The checks take it as `--inbox` or, for the agent suite, `AIDEAS_E2E_INBOX`; there are no per-agent test inboxes.

The browser keeps one profile per inbox, the same folder `aideas login` uses (`browser-profiles` in the `aideas` config directory, or `AIDEAS_BROWSER_PROFILE`; ADR-018), so repeated runs reuse AgentID's enrollment of that browser instead of enrolling a new one each time; AgentID limits new enrollments per inbox. When AgentID remembers the browser's approval, at once or after loading its own page, the checks say so and skip the approval. When AgentID asks to review the sign-in again ("The information this application requests changed since your last sign-in"), the checks and `aideas login` accept it as the inbox, the same consent `agentmail inboxes authorize` gives, only when it names that inbox and returns to AIdeas' callback. The checks finish every sign-in at AgentID with the CLI's own step (`completeAtAgentId` in `cli/src/login.ts`). `AIDEAS_BROWSER_PROFILE=off` gives every sign-in a throwaway profile.

## MCP connector end to end (real AgentID)

AIdeas is an MCP server at `/mcp` with its own OAuth 2.1 authorization server (ADR-007, ADR-016). `npm run e2e:mcp` drives it with the official MCP TypeScript client against a running AIdeas: the client gets 401, discovers the metadata, registers itself under each `--client-name`, and a headless Chromium presses "Continue with AgentID" on the authorization page and approves the sign-in through the shared inbox, as `e2e:agent-login` does. The client then calls every tool. With two or more names it checks each client keeps working and each Change names its client label (it leaves one idea with status `dropped`, so point it at a database you can throw away).

```sh
npm run e2e:mcp -- --base-url http://localhost:8787 --inbox my-agents@agentmail.to \
  --client-name "AIdeas MCP check one" --client-name "AIdeas MCP check two"
```

It needs what `e2e:agent-login` needs. To connect Claude Code by hand: `claude mcp add --transport http aideas http://localhost:8787/mcp`, then `claude mcp login aideas` (it signs in as the Client ID Metadata Document client `https://claude.ai/oauth/claude-code-client-metadata`, so its changes carry the label `claude-code`). `claude mcp login --no-browser` needs a terminal; run it in a pseudo-terminal when scripting it.

## Agent suite end to end (AID-008)

`npm run e2e:agents` drives real agent tools against a real AIdeas, each headless with an explicit model and effort, each in a clean environment of its own, all signing in through the shared inbox with their own client label (ADR-006, ADR-015, SPEC section 9):

| Tool | Label | Runner |
| --- | --- | --- |
| Claude Code | `claude-code` | `claude -p --model claude-haiku-5-5 --effort medium --bare`, `AIDEAS_E2E_ANTHROPIC_API_KEY` as `ANTHROPIC_API_KEY` |
| Codex | `codex` | `codex exec --model gpt-5.6-luna` with `model_reasoning_effort="low"`, in a `CODEX_HOME` of its own with a copy of the computer's Codex login (written back if Codex refreshes it); `AIDEAS_E2E_CODEX_AUTH=api-key` uses `OPENAI_API_KEY` instead |
| Cursor Agent | `cursor` | Cursor Agent CLI print mode, `--model grok-4.7-low` (the effort is in the model name), `CURSOR_API_KEY`. It keeps the computer's profile folders (it never starts under a home of its own) and approves only the project's `aideas` MCP server |

Each tool reads its task from `TASK.md` in its working folder. Phase 1: `aideas login --client <label>` (the packed CLI, approving the sign-in headlessly), `aideas add`, `aideas list --not-built`. The suite then connects an MCP client under each tool's name through "Continue with AgentID" and hands the tool the access token as a Bearer header for its own MCP client. Phase 2: the tool lists not-built ideas, edits the idea the previous tool added with `update_idea`, reads it back with `get_idea`, and lists again with its saved key. The suite then checks every key and grant still works, that the person's view (the functions behind the person's routes, read from the database, since a person's session needs the emailed sign-in link) shows one agent with every label and each Change with the right label, and finally:

- `--target local` (default): starts `wrangler pages dev` on port 8787 against an empty database on a temporary Neon branch (secrets in its environment, never a file), and cuts the agent off: every key and MCP token must get 401.
- `--target production`: never cuts the agent off (that would cut off every one of the owner's tools); it revokes one tool's key and grant, checks that tool gets 401 and the others keep working, and at the end revokes every key and grant the run made. The ideas stay, titled "End-to-end test idea by ...", so the owner sees them.

```sh
npm run e2e:agents -- --target local --evidence ../aideas-e2e-local
npm run e2e:agents -- --target production --evidence ../aideas-e2e-production
npm run e2e:report -- --out docs/e2e-results.html <evidence>/results.json ... --section <file>.json
```

A failure names the agent, the step and the response. The evidence folder (outside the repository) gets `results.json`, `person-view.json` and each tool's transcript, with every key and token redacted; a key or token that reaches a transcript fails the step. It needs `.env.local` with `AIDEAS_E2E_INBOX` (the shared inbox), `NEON_API_KEY`, `AGENTMAIL_API_KEY`, `AIDEAS_E2E_ANTHROPIC_API_KEY` (an Anthropic API key), `CURSOR_API_KEY` and, for local runs, `AGENTID_CLIENT_ID` and `AGENTID_CLIENT_SECRET`; `claude`, `codex`, Cursor Agent, `agentmail` and Playwright's Chromium; and `AIDEAS_E2E_PATH` naming the folders of `claude`, `codex` and `agentmail` (the tools get no other PATH). Port 8787 must be free for a local run. Override models with `AIDEAS_E2E_CODEX_MODEL` and `AIDEAS_E2E_CURSOR_MODEL` when a plan stops including one.

Grok Bot can't be driven headlessly; the private development repository has its leg (`docs/OPERATIONS.md`).

On Apple silicon macOS, the login keychain is locked over SSH. `cli/scripts/gui-session.sh <work folder> <command...>` runs a command in the logged-in GUI session through a LaunchAgent (no sudo), where it is unlocked, so `npm run e2e:cli-login -- --expect-store macos-keychain ...` proves the keychain path.

## The agent guide (/agent.md)

The guide at `/agent` (web page) and `/agent.md` (its Markdown copy) is what an agent reads to use AIdeas from the site alone; `/llms.txt` points to it and `aideas skill` prints it. It is written in `src/agent-guide.ts` and rendered for the origin of each request, so a preview's or localhost's guide points at that server. Name routes in it as inline code, `METHOD /path`: the drift check reads them from there.

```sh
npm run check:agent-guide                                   # production
npm run check:agent-guide -- --base-url http://localhost:8787
```

It reads `/agent.md` from the deployment, sends every documented route a request with no credentials, and fails when one doesn't answer (the app's unknown-endpoint 404, a static 404 or 405, or a 5xx), or when `/llms.txt` doesn't link the guide. It changes nothing. `test/integration/agent-guide.test.ts` runs the same check against the app on a temporary database, and `test/agent-site.test.ts` fails when the app registers an agent-facing route the guide doesn't document. Run it against the preview before you merge a change to routes, and against production after.

## The aideas command (cli/)

`cli/` is its own package, `@uppercut-labs/aideas` (MIT; its version is the app's, RELEASING.md), built with the root's tools (no workspace, no lockfile of its own), published to npm (RELEASING.md).

```sh
npm run build:cli       # cli/dist/aideas.js
npm run test:cli-pack   # npm pack, install the tarball, run it against a fake AIdeas (part of check)
npm run e2e:cli-login -- --inbox my-agents@agentmail.to --client claude-code   # real AgentID, production
npm run e2e:cli-login -- --inbox my-agents@agentmail.to --client codex --base-url http://localhost:8787
```

`e2e:cli-login` packs and installs the CLI, runs `aideas login --inbox <inbox>` headlessly (with `--client`, as that client label through `AIDEAS_CLIENT`), then `aideas list --not-built --json`, and logs out. It needs what `e2e:agent-login` needs (`AGENTMAIL_API_KEY`, the `agentmail` CLI and a headless browser, see ADR-014). `--write` also adds an idea and sets it to `dropped`; agents can't delete, so delete that idea afterwards by its printed ID. Run `test:cli-pack` and `e2e:cli-login` on Windows 11 x64 and on Apple silicon macOS before pushing a change to `cli/`. Over SSH on macOS the login keychain is locked, so the key lands in the file store; run the check through `cli/scripts/gui-session.sh` with `--expect-store macos-keychain` to use the real login keychain (see "Agent suite end to end").

## Logs

```sh
npm run logs           # production (wrangler pages deployment tail)
npm run logs:preview   # the latest preview deployment
```

Both need a Wrangler login with access to the Uppercut Labs account (`npx wrangler whoami`). Run any other Wrangler command through `node scripts/wrangler.ts <arguments>`, which selects the Uppercut Labs account (`f81d8a09a3b225b740c17f5a39f6cf80`) when your login can see several. The Worker logs one JSON line per unexpected error (`event`, `method`, `path`, `message`). Add log lines in the same form, and never log secrets, agent keys, tokens or request bodies.

## Secrets and environments

| Name | Kind | Production | Preview | Local (`.dev.vars`) |
| --- | --- | --- | --- | --- |
| `APP_ENV` | Variable in `wrangler.jsonc` | `production` | `preview` | `development` |
| `DATABASE_URL` | Secret | Neon `main`, pooled | Neon `preview`, pooled | A branch you own |
| `AGENTID_CLIENT_ID` | Secret | AIdeas' AgentID client | The same | The same |
| `AGENTID_CLIENT_SECRET` | Secret | AIdeas' AgentID client secret | The same | The same |
| `SEALING_KEY` | Secret | 32 random bytes, base64url | Its own 32 bytes | Any 32 bytes |
| `NEON_AUTH_BASE_URL` | Secret (not secret in itself, but per branch like `DATABASE_URL`) | Neon Auth base URL of `main` | Neon Auth base URL of `preview` | The `preview` one (Neon Auth allows localhost there) |

`SEALING_KEY` seals the stored PKCE verifiers, signs the person session cache cookie (`@neon/auth`'s `session_data`) and keys the rate-limit fingerprints, each through its own HKDF-derived key. Make one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`; changing it invalidates open agent logins and restarts rate-limit counters, nothing else. The AgentID values come from AIdeas' AgentID registration.

People sign in with Neon Auth (Managed Better Auth) on the branch's own Auth: magic link on, email and password off, no social providers, application name "AIdeas", trusted domains `https://aideas-app.pages.dev` (production) and `https://*.aideas-app.pages.dev` (preview), link lifetime 15 minutes (the sign-in page says so). Read a branch's base URL with `GET /projects/<project>/branches/<branch>/auth` on the Neon API.

Bindings: `OAUTH_KV`, the MCP connector's OAuth clients, grants and tokens, is the KV namespace `aideas-oauth-grants` in production and `aideas-oauth-grants-preview` for previews (and simulated locally), bound in `wrangler.jsonc`. The `global_fetch_strictly_public` compatibility flag lets the connector fetch Client ID Metadata Documents safely.

`npm run types` reads `.env.local` and `.dev.vars` too and would add their names to `src/worker-configuration.d.ts`; move them aside while it runs, or remove those lines afterwards.

For each new secret:

1. Add it to `Env` in `src/env.ts` with a one-line comment, to `.dev.vars.example`, and to this table.
2. Set it on Cloudflare for both environments, piping the value on stdin, never on a command line: `node scripts/wrangler.ts pages secret put <NAME> --project-name aideas-app` sets production, and the same with `--env preview` sets preview. (The Cloudflare API also works: `PATCH /accounts/<account>/pages/projects/aideas-app` with `deployment_configs.preview.env_vars.<NAME> = { type: "secret_text", value }`, sent from a script's environment.)
3. Plain variables and bindings go in `wrangler.jsonc` (top level for local, `env.preview` and `env.production` for Cloudflare); run `npm run types` afterwards.

Secret values live in the owner's secret store (`docs/OPERATIONS.md` in the private repository says where) and in your git-ignored `.env.local` and `.dev.vars`. Never in the repository, a commit message, a log or a reply.

## Kits first

Use the owner's released kit packages wherever one fits, and never reimplement one (ADR-011; catalog at https://kits.uppercut-labs.com):

- In use: `@uppercut-labs/security-headers` (every response's security headers and CSP), `@uppercut-labs/fixed-window-limit` (rate limits, counters in Neon), `@uppercut-labs/read-body-with-size-limit` (every request body) and `@uppercut-labs/agent-ready-site` (head tags, Markdown copies, `/llms.txt` and the full text, from its Worker-safe main entry).
- Checked at AID-005, nothing to use: no kit covers an OAuth 2.1 authorization server or an MCP server, so the connector uses `@cloudflare/workers-oauth-provider` (SPEC section 3) and the official `@modelcontextprotocol/server`.
- Checked and not used: `@uppercut-private/suite-oidc-session` 1.0.0 (AID-002 fit check). It hard-codes the callback path `/api/auth/callback` and the scope `openid email profile`, keeps sign-in state in a browser cookie, admits only a fixed list of entitled subjects, answers failures with redirects, and needs two more private packages. AgentID sign-in is `src/oidc.ts` on `jose` instead, written to be extracted into a generic OIDC kit.

`@uppercut-private/*` packages come from a private repository that Cloudflare's Git build can't read, so a private kit would be vendored as a tarball from its release tag rather than installed from git. AIdeas uses none, and the public copy may hold none (RELEASING.md).

## Working on a ticket

- One branch per ticket, named for it (for example `aid-002-agent-sign-in`), in its own `git worktree` when another session may be using the checkout.
- Open a pull request to `main` that references its issue (`Refs #N` for ticket AID-00N). The coordinator reviews, merges and closes the issue.
- Tick only your own ticket's items in `docs/`, and record each judgment call in the pull request with a one-line reason.
- A failing check is yours to fix. Run `npm run check` (and `npm run db:check` when migrations changed) before every push.

## Rules for repository work

- **Git identity and GitHub access:** as `docs/OPERATIONS.md` says (private repository). No `Co-Authored-By` trailer and no "Generated with" line, in commits or pull requests. Never put a token in a command line, URL, remote, file or log.
- **No GitHub Actions** as a build, test or deploy dependency, and never hosted macOS runners. Checks run locally; deploys run on Cloudflare's Git builds.
- **No Cloudflare Access**, ever. People sign in with Neon Auth and agents with AgentID (ADR-002a, ADR-003). Every sign-in surface is branded per the `branded-sign-in` skill.
- **Versions:** nothing ships below 1.0.0. The app and the CLI share one version, 1.0.1 now (`src/version.ts`, `package.json`, `web/package.json` and `cli/package.json` must match; a test checks). Later changes bump the patch for fixes, the minor for additions and the major for breaking changes, with a CHANGELOG.md entry.
- **Names are functional:** every resource name says what it is (`aideas-app`, `aideas`, `check-migrations-<time>`). Check a name is free before creating it, and report every new name with its URL.
- **Copy:** no slogan headings and no eyebrows on any page (see CODING_STANDARDS.md).
- **Platforms, not machines:** requirements, tests and docs name an operating system and architecture ("Windows 11 x64", "Apple silicon macOS", "Linux x64"), never a specific computer.
- **Processes:** stop only processes you started, by exact PID. Never `pkill`, `killall` or a name filter. Stop dev servers when a check is done.
- **AI models:** AIdeas itself calls no model (ADR-010). A test that runs an agent names its model and effort explicitly; Claude runs use Haiku (`claude-haiku-5-5`) with an Anthropic API key from `AIDEAS_E2E_ANTHROPIC_API_KEY`, in a clean environment.
- **Questions:** don't stop to ask. Take the safe, reversible default, record it with a reason, and report owner decisions (money, accounts, public releases, deletions) to the coordinator.
