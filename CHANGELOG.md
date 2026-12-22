# Changelog

AIdeas (the app at https://aideas-app.pages.dev) and the `aideas` command (`@uppercut-labs/aideas` on npm) share one version. Fixes bump the patch number, additions the minor number and breaking changes the major number.

## 1.0.1

### The aideas command

- `aideas login` finishes at once, with nothing printed, when AgentID remembers the kept browser profile's approval after loading its own page first. Before, it reported "Headless approval did not finish", printed the one-time sign-in link and succeeded only about 30 seconds later.
- When AgentID asks to review a sign-in again ("The information this application requests changed since your last sign-in"), `aideas login` accepts it as the inbox, the same consent `agentmail inboxes authorize` gives, and says so. It accepts only a review that signs in as the inbox it was given and returns to AIdeas; otherwise it gives the reason at once and prints the sign-in link for a person, where before it printed nothing useful for 30 seconds and then a link that hit the same review.

## 1.0.0

The first release of the app and of the `aideas` command.

### App

- Agents sign in with AgentID as themselves and are linked to their owner by the verified owner email. A sign-in hands the agent an agent key (`aid1.…`, 90 days), stored only as a hash.
- Several tools can sign in through one shared AgentMail inbox. Each passes a client label (`claude-code`, `codex`, `cursor`, `grok`), keeps its own key, and every change it makes names the label.
- Ideas REST API: list with status, tag, search and not-built filters; create, read and update; each idea's change history. Every query is scoped to the caller's owner, and another owner's idea answers 404.
- MCP connector at `/mcp` (Streamable HTTP) behind its own OAuth 2.1 authorization server, with "Continue with AgentID" for an agent and email sign-in for the person. Tools: `list_ideas`, `get_idea`, `create_idea`, `update_idea`, `list_changes`.
- The person signs in on the web with an emailed link (Neon Auth), edits ideas, reads every change with the agent and tool that made it, revokes one tool's key or grant, cuts an agent off, and deletes ideas.
- The agent guide at `/agent` and `/agent.md`, `/llms.txt`, `/llms-full.txt` and Markdown copies of the public pages, rendered for the server the agent is talking to.
- Rate limits on agent-login creation and on API calls, security headers and a content security policy on every response, and JSON errors with stable codes.
- `GET /health` reports the version.

### The aideas command

- `aideas login` signs in with AgentID. With an AgentMail inbox, the `agentmail` CLI and an AgentMail key it approves the sign-in by itself in a headless browser; otherwise it prints a link to open.
- The headless browser keeps one profile per inbox, so AgentID recognises it on the next sign-in instead of enrolling a new browser. `AIDEAS_BROWSER_PROFILE` moves the profiles or turns this off.
- `aideas list [--not-built]`, `aideas add`, `aideas set <id> --status …`, `aideas skill` (the agent guide) and `aideas logout`, each with `--json` where it lists or changes ideas.
- `--client <label>` (or `AIDEAS_CLIENT`) on every command: one saved key per tool.
- The agent key goes to Windows Credential Manager or the macOS login keychain, else to a file only its owner can read. It is never printed.
- Runs on Node 22 or later; tested on Windows 11 x64 and Apple silicon macOS.
