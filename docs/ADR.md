# Decisions

## ADR-001 - Build a real app first, not a synthetic one

**Status:** Accepted (owner, 2026-12-06)

**Decision:** Agent ID integration is learned on a small real app that solves a problem the owner has. It is not learned on an app an agent invents on its own.

**Rationale:** Synthetic apps make poor teaching examples. The owner's real examples (PokeWeather, Song2Vid, Domain Expansion, Daily Combo Trials) are the right size for Starter Pack lessons.

**Consequences:** The app must be useful to other people on its own and fit for public release. The Starter Pack 3.0.0 lesson is drawn from what this build actually teaches.

## ADR-002 - Human sign-in stays on branded Neon Auth

**Status:** Accepted (standing global rule, 2026-11-05)

**Decision:** People sign in with Neon Auth, branded through the `branded-sign-in` skill. Cloudflare Access is never used.

**Rationale:** This is a permanent rule from the owner.

**Consequences:** Neon Auth can't register AgentID as a provider. Any AgentID path therefore has to verify tokens in the app and link them to a Neon Auth user, and that needs the owner's explicit exception (round 1, question 1). The decision on agent sign-in architecture will be recorded as ADR-003 once he answers.

## ADR-002a - Clarification of ADR-002

**Status:** Accepted (owner, 2026-12-06, round 1)

**Decision:** The binding rule is "no Cloudflare Access". Neon Auth is the preferred provider, not the only one. Other authentication methods are fine where a product needs them.

**Rationale:** The owner: Cloudflare Access's passwordless email "always fails for me and id rather not troubleshoot that or make the one human step of logging in have risk of failing".

**Consequences:** AgentID needs no exception. Whether the global CLAUDE.md wording should change is round 2, question 9.

## ADR-003 - Agents sign in with AgentMail AgentID, linked to their owner

**Status:** Accepted (owner, 2026-12-06, round 1)

**Decision:** Agents sign in to AIdeas with AgentID (OIDC, `https://auth.agentid.com`) as themselves. AIdeas verifies the tokens in its own server code and links each agent to its human owner.

**Rationale:** This is the integration Starter Pack 3.0.0 will teach. Neon Auth can't host AgentID as a provider.

**Consequences:** AIdeas owns OIDC verification (ES256, PKCE S256, `aud` check), stores agent identities and handles the lack of revocation webhooks. The exact owner link is round 2, question 6.

## ADR-004 - AIdeas, a new standalone app

**Status:** Accepted (owner, 2026-12-06, round 1)

**Decision:** The test app is AIdeas, an idea tracker that any of the owner's agents can update and query. It is a new standalone app, not Domain Expansion.

**Rationale:** The owner selected Domain Expansion, but he also wrote AIdeas out in full and listed its domain names. That makes AIdeas his actual choice. It needs sign-in for a real reason (one person, many agents), and it is his own unsolved problem.

**Consequences:** Domain Expansion for agents moves to Ideas.

## ADR-005 - Name and host: aideas-app.pages.dev

**Status:** Accepted (ordered list from the owner; availability checked 2026-12-06)

**Decision:** AIdeas ships at `aideas-app.pages.dev` on the Uppercut Labs Cloudflare account.

**Rationale:** The owner's order was aideas.pages.dev, then aideas.vercel.app, aideas-app.pages.dev and aideas.uppercut-labs.workers.dev. The first two are live sites of other people (a Spanish "Aideas" site, and a 2020 "AI generated startup ideas" page). aideas-app.pages.dev doesn't resolve, so it is free.

**Consequences:** Cloudflare (Pages, which now delegates to Workers). New Pages projects created through Wrangler 4.158 delegate to Workers, so the project is created from the app's own folder at the deploy ticket. It was not reserved early: a reservation attempt from another folder failed before deploying anything.

## ADR-006 - Automated testing of every agent that can be automated

**Status:** Accepted (owner, 2026-12-06, round 1)

**Decision:** Every agent that can be driven without the owner is tested end to end automatically by the build agent. That includes sending Grok Bot a task email, since the owner's account is signed in there.

**Rationale:** The owner: "all agents that you can test automated must be tested in an automated fashion on your end."

**Consequences:** Claude Code (headless, Haiku via the API key), Codex (`codex exec`), Cursor Agent CLI and Grok Bot by email are in the launch set. The Claude app and ChatGPT are covered only if they can be automated. All of them sign in through the owner's one shared inbox (ADR-015), each with its own client label (`claude-code`, `codex`, `cursor`, `grok`), using an AgentMail key with `app_connect`, and `app_share_owner` for owner claims. (This replaces the original plan of one inbox per test agent.)

## ADR-007 - Agents reach AIdeas through an agent key and an MCP connector, built together

**Status:** Accepted (owner, 2026-12-06, round 2: "all at once. the more we learn now the less we learn when we build more on the patterns we develop")

**Decision:** AIdeas offers both routes in its first release.
- **Agent key:** an agent starts a sign-in link (`aideas login`, or `POST /api/agent-login`), completes AgentID, then collects its own revocable key by polling. It then uses the REST API.
- **MCP connector:** AIdeas is its own OAuth 2.1 authorization server for MCP clients (Client ID Metadata Documents, with dynamic registration as a fallback). Its sign-in page offers "Continue with AgentID" for the agent and person sign-in for the human. Both resolve to the same owner.

**Rationale:** Starter Pack 3.0.0 should teach every agent route the build uncovers. AgentID defines no reusable token and no MCP authorization, so the app supplies both.

**Consequences:** One domain layer serves REST and MCP. The MCP sign-in page is a branded sign-in surface and follows `branded-sign-in`.

## ADR-008 - One owner per verified email; people sign in on the web

**Status:** Accepted (owner, 2026-12-06, round 2)

**Decision:** An owner is identified by a verified email address. An agent belongs to the owner whose email equals its verified `owner_email` claim. A person signs in on the web with Neon Auth, and their verified email selects the same owner. On the web, a person sees and edits their ideas, sees each change and who made it, and can cut off any agent.

**Rationale:** `owner_sub` splits a person who has two AgentMail organizations. World ID verification is a barrier for other people.

**Consequences:** An agent whose token lacks a verified `owner_email` is refused with a clear message. Changing the email is out of scope.

## ADR-009 - Ideas are flexible and not only for developers

**Status:** Accepted (owner, 2026-12-06, round 2: "not everybody is a developer and people's ideas can take different shapes")

**Decision:** An idea has a title, an optional pitch, a status (Idea, Planned, In progress, Done, Dropped), free tags, any number of labelled links (such as "Live", "Repo", "Shop" or "Doc"), notes and a next step. There are no developer-only fields. Ideas are private to their owner. Agents may drop an idea but never delete one; only the person can delete, on the web.

**Rationale:** Labelled links and tags cover a repository, a shop, a video or a document alike. "Done" replaces "Live" because not every idea ships as a website.

**Consequences:** "Not built yet" is derived (status Idea, Planned or In progress) and never stored.

## ADR-010 - AIdeas calls no AI model

**Status:** Accepted (owner, 2026-12-06, round 2)

**Decision:** AIdeas stores and returns data. Suggestions for what to do next come from the agent the person is talking to.

**Rationale:** It needs no model keys and has no model costs, and it behaves the same with every agent.

**Consequences:** Responses carry enough context (notes, next step, links, recent changes) for an agent to suggest well. The agent guide tells agents how to do it.

## ADR-011 - Reuse kits before writing auth code

**Status:** Accepted (standing kits rule; decided here 2026-12-06)

**Decision:** The OIDC relying-party code comes from `@uppercut-private/suite-oidc-session` 1.0.0 if its entitlement and `auth_time` checks can be configured for AgentID. Otherwise a generic OIDC session package is extracted to a kit (kit-extractor) and AIdeas uses that. Rate limits use `@uppercut-labs/fixed-window-limit`, request bodies `@uppercut-labs/read-body-with-size-limit`, and the agent-readable site `@uppercut-labs/agent-ready-site`.

**Rationale:** The owner's kits rule: never reimplement a released package.

**Consequences:** Ticket AID-002 starts with a fit check of `suite-oidc-session` against AgentID tokens.

## ADR-012 - CLI package name @uppercut-labs/aideas

**Status:** Accepted (sub-decision, 2026-12-06)

**Decision:** The CLI ships as `@uppercut-labs/aideas`, and its command is `aideas`.

**Rationale:** `aideas` on npm belongs to an unrelated CLI (v0.2.0 by `lpsai`), and `@uppercut-labs/aideas` is free. The scope matches the owner's kits.

**Consequences:** People run `npx @uppercut-labs/aideas`, or install it and run `aideas`.

## ADR-013 - A Pages project with an advanced-mode Worker, built by Cloudflare's Pages Git integration

**Status:** Accepted (AID-001, 2026-12-06)

**Decision:** `aideas-app` is a Cloudflare Pages project whose server is one Worker in advanced mode (`dist/_worker.js`, bundled by `npm run build`). It was created through the Cloudflare API already connected to the development repository, so Pages' own Git integration builds every branch as a preview and `main` as production.

**Rationale:** Wrangler 4.158's Pages-to-Workers delegation deploys a new Pages project as a Worker on `workers.dev`, not on `pages.dev`, so it can't give `aideas-app.pages.dev` (ADR-005). A Pages project hosts a full Worker in advanced mode, so the fallback to `aideas.uppercut-labs.workers.dev` isn't needed. A Pages project made by direct upload can never be connected to Git afterwards; creating it with its Git source avoids that, and the Cloudflare GitHub app already had access to the repository, so no dashboard step was needed.

**Consequences:** Runtime settings live in `wrangler.jsonc` (`pages_build_output_dir`, with `env.preview` and `env.production`). Secrets are Pages environment secrets for production and preview. Logs come from `wrangler pages deployment tail`. Pages can't define Durable Objects itself; KV, which AID-005 needs, works as a binding.

## ADR-014 - The CLI approves a headless sign-in in a headless browser

**Status:** Accepted (AID-007, 2026-12-06)

**Decision:** `aideas login` approves an agent login without a person by opening the sign-in link in a headless browser (playwright-core: Playwright's headless Chromium, else an installed Chrome or Edge), reading the auth token from AgentID's `agentid-session-action` meta tag on exactly `https://auth.agentid.com`, and approving it with `agentmail inboxes authorize`. When no inbox, AgentMail key, `agentmail` CLI or browser is available, it prints the link instead. The agent key goes to Windows Credential Manager or the macOS keychain, falling back to a file with permissions 600.

**Rationale:** AgentID's waiting page keeps a signing key in the browser and signs a one-time challenge when the sign-in is approved ("The signing key never leaves the browser that generated it", agentid.com). Following the redirects over plain HTTP and calling AgentID's no-JavaScript `continue` endpoint after approval answers 403 "Authorization transaction is forbidden" (checked against production on 2026-12-06), so a real browser is required. Reimplementing AgentID's browser enrollment would copy an undocumented protocol. The system key stores are reached through programs every system has (Windows PowerShell's CredWrite, `/usr/bin/security`) so the package needs no native module.

**Consequences:** `playwright-core` is the CLI's one runtime dependency (the read-body kit is bundled in). A computer with no Chrome or Edge needs `npx playwright-core install chromium-headless-shell` once for headless sign-in; everything else works without it. Over SSH on macOS the login keychain is locked, so the key goes to the file store there.

## ADR-015 - One shared AgentMail inbox for every agent, told apart by a client label

**Status:** Accepted (owner, 2026-12-06: "i only want to have one agentmail inbox. it would actively harm me for my agents to have separate context instead of shared")

**Decision:** Every agent tool (Claude Code, Codex, Cursor Agent, Grok Bot, and any MCP client) signs in to AIdeas through the owner's one AgentMail inbox, so AgentID, and AIdeas' `agents` table, see one agent. Each agent key carries a **client label** naming the tool that signed in for it:

- The agent passes the label when it starts a login: `POST /api/agent-login` with `{ "client": "codex" }`, or `aideas login --client codex` (else `AIDEAS_CLIENT`). The MCP connector (AID-005) takes it from the OAuth client's registered name.
- A label is a lowercase slug of 1 to 32 characters: letters, digits and single hyphens between them (`claude-code`, `codex`, `cursor`, `grok`). Input is trimmed and lowercased; anything else is 400 `invalid_field` on `client`. A login that names no client is labelled `unlabeled`.
- The label is stored on the agent login, then on the key it produces, and recorded on every Change that key makes (`changes.client`). `GET /api/me`, the poll's `complete` answer, `GET /api/agents` (each agent's working keys) and every Change's actor return it; the web history and the Agents page show it.
- A new sign-in revokes only the agent's older keys with the **same agent and the same client label**. Claude Code signing in again replaces Claude Code's key and leaves Codex's working.
- Cut-off still applies to the whole agent: every key fails with 401 `agent_cut_off`, whatever its label, and the agent's next sign-in is refused. To stop one tool alone, the person revokes that tool's key on the Agents page (`POST /api/agents/:sub/keys/:id/revoke`); that tool gets 401 until it signs in again, and the others keep working.

**Rationale:** With one inbox, every tool works from the same AgentMail context, which is what the owner wants. It also needs no inbox per tool. Without a label, a sign-in by one tool would revoke every other tool's key under the old rule (SPEC rule 4), and the history couldn't say which tool made a change. A label chosen by the agent is enough for attribution among one person's own tools; it is not an identity check, since every tool proves the same AgentID identity.

**Consequences:**
- Migration `0003_client_labels.sql` adds `client` to `agent_logins`, `agent_keys` (both default `unlabeled`, so existing keys read as `unlabeled`) and `changes` (null for a person's Change and for Changes recorded before the migration).
- The CLI keeps one saved key per origin and label (`<origin>/<label>` in the key store and `config.json`), so tools on one computer don't overwrite each other's key. Without a label it uses the origin alone, as before.
- The client label is the agent's own claim. Anyone holding the shared inbox's sign-in can pick any label, so the label attributes changes among the owner's tools and is never used for authorization.
- ADR-006's four test agents become four clients of the one inbox, each with its own label. The two per-agent test inboxes made for AID-002 are deleted.

## ADR-016 - MCP grants: tokens in KV, the grant's actor and state in Postgres, one issuer per origin

**Status:** Accepted (AID-005, 2026-12-06)

**Decision:** The MCP connector is an `OAuthAuthorizationServer` and an `OAuthResourceServer` from `@cloudflare/workers-oauth-provider` 1.4.0, built per origin the request came to (production, each preview host, localhost), so the issuer and the resource `<origin>/mcp` always match the URL the client used. The library keeps clients, grants and tokens in KV (`OAUTH_KV`). Each grant also has a row in `mcp_grants` (migration 0004): the owner, the actor (an agent through AgentID or the person through Neon Auth), the client label made from the client's registered name (ADR-015), the OAuth client, scopes, and its expiry and revocation. The grant's encrypted props hold only that row's ID, and the row's ID is the library's user ID for the grant. Every `/mcp` request and every token refresh reads the row: a cut-off agent gets 401 `invalid_token` (`agent_cut_off` in the description) and refresh answers `invalid_grant`, as do revoked and expired grants. A new grant revokes only the same agent's (or person's) older grant with the same label. The AgentID branch shares the registered callback `/auth/agentid/callback`: a `state` that isn't an agent login's is the connector's, recovered with the library's `finishUpstream`. Grants last 90 days, like agent keys. Client ID Metadata Documents are on (`global_fetch_strictly_public`), with dynamic registration for clients that don't publish one.

**Rationale:** SPEC section 8 requires every request to recheck cut-off, and AgentID has no revocation webhook; KV can't be queried by agent, while Postgres already holds agents and keys. Keeping the actor in the database lets the Agents page list grants next to keys and revoke them, and lets cut-off end every grant in the same statement that revokes keys. A fixed issuer would break previews and local development, which run on other origins; the library rejects requests for an undeclared resource, so per-origin instances keep tokens from one origin useless on another.

**Consequences:** Production needs migration 0004 and the `aideas-oauth-grants` binding at merge. The authorization page posts its form with `Referrer-Policy: same-origin` so the browser sends the real `Origin` (a no-referrer page posts `Origin: null`), and its CSP lets the form lead only to AgentID and the client's redirect URI. Preview deployments can't complete the AgentID branch, because AgentID only redirects to production and `http://localhost:8787`.

## ADR-017 - The agent guide is a page rendered per request, and the kit writes its Markdown

**Status:** Accepted (AID-006, 2026-12-06)

**Decision:** The agent guide is an HTML page (`/agent`, written in `src/agent-guide.ts`) like the landing page, and the Worker renders both per request for the origin the request came to. `@uppercut-labs/agent-ready-site`'s Worker-safe main entry turns them into the agent-readable files on the same request: the Markdown copies (`/agent.md`, `/index.md`), `/llms.txt`, `/llms-full.txt` and the preload page, plus each page's head tags. `/` and `/agent` answer Markdown when the request prefers `text/markdown`. Routes in the guide are written as inline code, `METHOD /path`, and the drift check (`npm run check:agent-guide`) probes each one on a deployment.

**Rationale:** The examples in the guide must name the server the agent is talking to: an agent reading the guide on a preview or on localhost must not be sent to production, which a guide written once at build time would do. The kit's build-time writer reads finished files from `dist/`, but its pure functions (`htmlToText`, `mirrorText`, `llmsTxt`, `fullText`, `headTags`) run in a Worker, so the kit is used as released and nothing is reimplemented. Writing the guide once as a page keeps the person's copy and the agent's copy the same.

**Consequences:** A new agent-facing route must be documented in `src/agent-guide.ts`; `test/agent-site.test.ts` fails otherwise, and the integration tests and `check:agent-guide` fail when a documented route stops answering. Tables may hold `<...>` placeholders inside inline code: the kit keeps them since `agent-ready-site` 1.0.1 (1.0.0 dropped them, so the guide used literal example values until then).

## ADR-018 - Headless sign-in keeps one browser profile per inbox

**Status:** Accepted (AID-009, 2026-12-07)

**Decision:** The headless browser that approves an AgentID sign-in (ADR-014) keeps its profile in one folder per AgentMail inbox: `browser-profiles/<inbox>` in the `aideas` config directory, or under `AIDEAS_BROWSER_PROFILE`. `AIDEAS_BROWSER_PROFILE=off` gives every sign-in a throwaway profile, as before. The real sign-in checks (`e2e:agent-login`, `e2e:mcp`, `e2e:agents`, `e2e:cli-login`) share the computer's profile folder with the CLI they launch. A lock file keeps one browser on a profile at a time; a sign-in that finds it locked uses a throwaway profile, and a lock older than 15 minutes (left by a crash) is taken over. On macOS and Linux the folder is readable by its owner only.

**Rationale:** AgentID enrolls each new browser for an inbox and limits new enrollments per inbox (it answered 429 on `/v0/authorize/enrollment/proof` with a day-long Retry-After during AID-008). A throwaway profile made a new enrollment on every sign-in, so three tools signing in twice each used six. A kept profile lets AgentID recognise the browser it enrolled; when it remembers the approval, the sign-in returns to AIdeas at once and the CLI skips the approval.

**Consequences:** The profile holds AgentID's browser session for the inbox, at the same trust level as the agent key's file fallback in the same config directory. Deleting the folder forgets it. Headless Chromium doesn't refuse a profile another browser has open, which is why the lock exists. Whether AgentID reuses the enrollment is proven only by a real sign-in after the rate limit resets. AgentID can load its own page before it sends a remembered approval on, so the sign-in watches for the return to AIdeas while it looks for the auth token. A kept browser can also be asked to review the sign-in again when the information AIdeas requests changed (a Sign in button and no auth token); the CLI and the checks press Sign in as the agent, the same consent `agentmail inboxes authorize` gives with `accept_disclosure: true`, but only when the review names the inbox being signed in and returns to AIdeas' AgentID callback, and otherwise stop at once with the reason (AID-008 follow-up).

## ADR-019 - The OIDC relying party stays in the app until a second consumer

**Status:** Accepted (AID-009, 2026-12-07)

**Decision:** `src/oidc.ts` (discovery, PKCE S256, the code exchange and the ID token checks on `jose`) stays in AIdeas. It is extracted into a kit package only when a second app signs in with AgentID or another generic OIDC provider, using the owner's kit-extraction process at that time.

**Rationale:** ADR-011 asks for a kit before hand-written auth code, and the AID-002 fit check found that the existing OIDC session kit can't be configured for AgentID. With one consumer, a kit's interface would be a guess. The module was written to be extracted: it knows nothing about AgentID or AIdeas (its issuer, fetch and algorithms are options; `src/agentid.ts` adds AgentID's scopes and claim rules), reads no environment and has its own unit tests (`test/oidc.test.ts`).

**Consequences:** The next app with agent sign-in starts the extraction: it moves `src/oidc.ts` and `test/oidc.test.ts` into a kit at 1.0.0, and AIdeas switches to the kit in the same change.

## ADR-020 - The public repository is a fresh history, exported from the private one

**Status:** Accepted for the release plan (AID-009, 2026-12-07); going public waits for the owner's approval

**Decision:** The development repository stays private. The public repository, `uppercut-labs/aideas`, is created at release with a fresh history: each release is one commit of `npm run export:public`, which leaves out the planning documents, the owner's operating notes and owner-specific scripts, and fails on any secret, home folder, plan or spending detail, or owner-specific term in what it would publish (RELEASING.md). The CLI's `repository` points at the public repository.

**Rationale:** The development history contains the planning documents in every commit since the first, and GitHub keeps each pull request's commits and diffs reachable even after a history rewrite, so making the development repository public would publish them. Moving the documents out in a new commit wouldn't remove them from that history. A separate repository with a fresh history publishes only what passes the export check and rewrites nothing. `uppercut-labs` holds the owner's other public packages, and the name matches the npm scope.

**Consequences:** Pull requests and issues stay in the private repository; the public repository's history is one commit per release. Cloudflare Pages keeps building from the private repository. If the owner chooses another public repository name, `PUBLIC_REPOSITORY` in `scripts/release.ts`, the CLI's `repository` and RELEASING.md change with it.
