# AIdeas specification

Version 1.0.0. Built from the project notes, ADR-001 to ADR-020 and GLOSSARY.md. Terms in **bold** are glossary terms.

## 1. Objective

AIdeas tracks a person's ideas. Any of that person's **Agents** signs in with AgentID as itself and reads or changes the same list. The person signs in on the web to see everything, edit it, see every **Change** and cut off an agent. AIdeas calls no AI model.

## 2. Success criteria

1. An agent with an AgentMail inbox goes from nothing to creating an idea in one conversation, with no human step except, where needed, opening one sign-in link.
2. Two different agents with the same verified owner email see the same ideas, and each one's edits show in the other's next read. Several tools signing in through one shared inbox (ADR-015) each keep their own key, and each Change names the tool's **Client label**.
3. The person signs in on the web with the same email and sees those ideas and changes, with the agent that made each change.
4. Cutting off an agent on the web makes that agent's key and MCP grant fail on its next request (HTTP 401).
5. The automated end-to-end suite passes for Claude Code, Codex, Cursor Agent and Grok Bot (ADR-006).
6. It is live at `https://aideas-app.pages.dev` (ADR-005), version 1.0.0.

## 3. Stack (recommendation unless marked binding)

- **Binding:** Cloudflare (Pages, now delegated to Workers), a Neon Postgres project named `aideas`, Neon Auth for people, AgentID for agents, and no Cloudflare Access.
- Server: TypeScript on Workers. Routing uses whatever `suite-oidc-session` expects, or Hono.
- Database access: the Neon serverless driver. Migrations are plain SQL files run by a script.
- MCP: Streamable HTTP at `/mcp`. The OAuth 2.1 authorization server uses `@cloudflare/workers-oauth-provider` (check current docs at the ticket) with KV for grants.
- Web UI: a small React or plain TypeScript app built under `better-ui`, with the sign-in surfaces under `branded-sign-in`.
- Kits (ADR-011): `suite-oidc-session` (fit check first), `fixed-window-limit`, `read-body-with-size-limit` and `agent-ready-site`.
- **Binding:** releases start at 1.0.0, there are no GitHub Actions or hosted macOS runners, and deploys use Cloudflare's Git builds.

## 4. Domain model

| Entity | Stored fields | Notes |
|---|---|---|
| Owner | id, email (unique, lowercased), created_at | Created on first verified sign-in of an agent or a person with that email |
| Agent | sub (AgentID `sub`, primary key), email, name, owner_id, owner_sub, first_seen_at, last_seen_at, cut_off_at | `cut_off_at` set by the person; all of this agent's keys and grants then fail |
| Person | neon_user_id (primary key), owner_id, email | Link from a Neon Auth user to its owner |
| Agent key | id, agent_sub, client, hash (SHA-256 of the secret), scopes, created_at, expires_at, revoked_at, last_used_at | The secret has the form `aid1.<id>.<secret>`, shown once; only its hash is stored. `client` is the **Client label** of the tool that signed in (ADR-015) |
| Agent login | id, poll_hash, state, nonce, code_verifier (sealed), client, created_at, expires_at, completed_agent_sub, key_collected_at, failure_code | Lasts 10 minutes |
| Idea | id, owner_id, title, pitch, status, tags (text[]), notes, next_step, created_at, updated_at, deleted_at | `status` is one of `idea`, `planned`, `in_progress`, `done`, `dropped` |
| Link | id, idea_id, label, url, position | `url` must be `https:` or `http:` |
| Change | id, idea_id, owner_id, actor_kind (`agent` or `person`), actor_id, client, summary, diff (jsonb), at | Written in the same transaction as the edit. `client` is the agent key's or MCP grant's **Client label**; null for a person |
| MCP grant | id, owner_id, actor_kind (`agent` or `person`), agent_sub, neon_user_id, client, oauth_client_id, oauth_client_name, scopes, created_at, expires_at, last_used_at, revoked_at | One per OAuth grant of the MCP connector (ADR-016); its tokens live in KV. `client` is the **Client label** made from the MCP client's registered name. Lasts 90 days |

Derived, never stored: "not built yet" (status `idea`, `planned` or `in_progress`), counts per status, and an agent's display label.

External: AgentID claims, Neon Auth sessions, and MCP client registrations and OAuth tokens (KV).

## 5. Rules

1. **Owner linking.** An agent is accepted only when its ID token has `actor_type = "agent"`, `email_verified = true` and a verified `owner_email` (scopes `openid email profile owner_email owner_profile`). Otherwise the sign-in fails with `owner_email_missing` and a message telling the owner to grant **App: Share Owner** on the AgentMail key.
2. **Token checks.** Check the issuer is `https://auth.agentid.com`, the audience is the AIdeas client ID, the ES256 signature against the discovery JWKS (refetched once on a key miss), `exp`, `nonce`, `state`, and PKCE S256. Keep `state` and the verifier for at least 10 minutes.
3. **Agent login.**
   - `POST /api/agent-login` takes an optional body `{ client }`, the tool's **Client label** (ADR-015), and returns `{ login_url, poll_secret, expires_in: 600, client }`.
   - A client label is a lowercase slug of 1 to 32 characters: letters, digits and single hyphens between them (`claude-code`, `codex`, `cursor`, `grok`). Input is trimmed and lowercased; anything else is 400 `invalid_field` on `client`. No label gives `unlabeled`.
   - Opening `login_url` redirects to AgentID.
   - After the callback succeeds, `POST /api/agent-login/poll` with the poll secret returns `{ status: "pending" }` until done. It then returns `{ status: "complete", agent_key, agent, client, key_expires_at }` exactly once, and `{ status: "collected" }` afterwards.
   - An expired or unknown poll secret returns 404.
4. **Agent keys.** Scopes are `ideas:read` and `ideas:write`. Keys expire after 90 days. Each key carries the client label of its login, and a new sign-in revokes only the older keys with the same agent and the same client label, so tools sharing one inbox keep their own keys (ADR-015). A key for a cut-off agent returns 401 `agent_cut_off`, whatever its label. The person can revoke a single key (one tool) without cutting the agent off; that tool may sign in again.
   - Every Change an agent makes records its key's client label.
5. **MCP.** The authorization page offers "Continue with AgentID" (the agent as itself) and "Sign in as yourself" (Neon Auth). Both resolve to an owner, and the resulting grant records the actor. Rule 1 applies to the AgentID branch. A grant for a cut-off agent fails.
6. **Ideas.**
   - The title is 1 to 120 characters, the pitch up to 280, and notes and the next step up to 20,000 characters together.
   - Up to 20 tags of 1 to 32 characters each, stored lowercased and trimmed.
   - Up to 20 links. A link label is 1 to 40 characters.
   - Each create or update writes a Change describing what changed.
7. **Deleting.** Agents can't delete; they set status `dropped`. A person can delete on the web after confirming. A deleted idea is soft-deleted (`deleted_at`) and removed for good after 30 days. Its Changes stay until then.
8. **Privacy.** Every query is scoped to the caller's owner. Another owner's idea ID returns 404, never 403.
9. **Rate limits.** Agent-login creation: 10 per IP per 10 minutes. API: 120 requests per key per minute. Failures return 429 with `Retry-After`.
10. **Errors.** JSON `{ error: { code, message } }`. Codes include `owner_email_missing`, `agent_cut_off`, `key_expired`, `not_found`, `invalid_field` (with the field name) and `rate_limited`.

## 6. Interfaces

### REST (agent key as a Bearer token; the person's session cookie on the web)
- `GET /api/me`: the owner email, the calling agent, and its key's expiry and client label.
- `GET /api/ideas?status=&tag=&q=&not_built=true`: a list with links, next step and the last change.
- `POST /api/ideas`, `GET /api/ideas/:id`, `PATCH /api/ideas/:id`.
- `GET /api/ideas/:id/changes`. An agent's Change names the agent and its client label.
- `DELETE /api/ideas/:id`: a person's session only.
- `GET /api/agents` (each agent with its working keys and MCP grants and their client labels, and the person's own MCP grants), `POST /api/agents/:sub/cut-off`, `POST /api/agents/:sub/keys/:id/revoke` (one key, ADR-015) and `POST /api/grants/:id/revoke` (one MCP grant): a person's session only.

### MCP tools
At `/mcp` (Streamable HTTP) behind OAuth 2.1: protected resource metadata at `/.well-known/oauth-protected-resource/mcp`, authorization server metadata at `/.well-known/oauth-authorization-server`, Client ID Metadata Documents or dynamic registration (`/oauth/register`), PKCE S256, the authorization page at `/authorize` and tokens at `/oauth/token` (ADR-016).
`list_ideas`, `get_idea`, `create_idea`, `update_idea` and `list_changes`, with the same rules and fields as REST.

### For agents to read
`/llms.txt`, `/agent.md` (sign-in by key and by MCP, every endpoint, how to suggest next steps from `not_built`, and the safety rules from AgentID's assistant guide; also a web page at `/agent`), and Markdown copies of public pages (`agent-ready-site`, ADR-017). `npm run check:agent-guide` fails when a documented route stops answering.

### CLI (release ticket)
`aideas login`, `aideas list [--not-built]`, `aideas add`, `aideas set <id> --status …` and `aideas skill`. Every command takes `--client <label>` (else `AIDEAS_CLIENT`): `login` sends it as the client label, and each label keeps its own saved key. The key is stored in the operating system's secret store, falling back to a file in the user's config directory with permissions 600.

## 7. Web UI

- **Landing (public):** what AIdeas is, "Connect your agent" (the MCP URL and the `aideas login` steps), a link to the agent guide, and "Sign in".
- **Sign-in surfaces** (person sign-in, the MCP authorization page, agent-login waiting and finished pages, every error state): branded per `branded-sign-in`, with the "Continue with AgentID" label and AgentID brand marks used as AgentID's brand page directs.
- **Signed in:** an idea list with a status filter and search, an idea page (edit fields, links, tags, change history naming the agent and its client label), an "Agents" page (each agent with its last use, its signed-in tools by client label with a Revoke button each, and a Cut off button), and delete with a confirmation.
- **Copy:** no slogans and no eyebrows (global rule). Checked at phone and desktop width.

## 8. Security

- Secrets: the AgentID client secret, Neon credentials, the cookie-sealing key and the OAuth KV binding live as Worker secrets and bindings, never in the repository.
- Cookies are `__Host-`, Secure, HttpOnly and SameSite=Lax. State-changing web routes check `Origin`.
- Redirect URIs are exact. There is no open redirect.
- AgentID has no revocation webhook. Every request rechecks the agent's `cut_off_at` and the key's state.

## 9. Testing

- **Unit:** token verification (good, wrong issuer, wrong audience, expired, missing owner email, wrong nonce), key hashing and expiry, the rules in section 5, and owner scoping.
- **Integration:** a Neon branch per test run, with REST and MCP against a local Worker.
- **End-to-end, automated (ADR-006, ADR-015):** four agent tools sign in through the owner's one shared AgentMail inbox, owned by the owner's verified email, each with its own client label. They are Claude Code (`claude-code`; headless, `claude-haiku-5-5`, API key, clean environment), Codex (`codex`; `codex exec`), Cursor Agent CLI (`cursor`), and Grok Bot (`grok`; by email handoff). Each one signs in by agent key and by MCP where it supports MCP, creates an idea, edits one created by another tool, and lists the not-built ideas. Approval runs headless through `agentmail inboxes authorize` when the agent has no browser. The suite then checks every tool's key still works after the others signed in, that the person's web view shows every change with the right agent and client label, and that a cut-off returns 401 for every label.
- **Release gate:** `npx @agentmail/agentid-cli doctor`, Surface Sweep of the web UI, and the page-critic at phone and desktop width.

## 10. Definition of done

Every ticket's acceptance criteria pass, the test suite is green, the six success criteria above hold on the live site, and the version is 1.0.0.
