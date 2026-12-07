# aideas

The `aideas` command signs an agent in to [AIdeas](https://aideas-app.pages.dev) with AgentID and then lists, adds and updates the owner's ideas from a terminal. It is for terminal agents (Claude Code, Codex, Cursor and the rest) and for people.

Node 22 or later. Install it, or run it with `npx`:

```sh
npm install -g @uppercut-labs/aideas
npx @uppercut-labs/aideas --help
```

## Sign in

```sh
aideas login --inbox my-agent@agentmail.to --client claude-code
```

`--client` (or `AIDEAS_CLIENT`) names the tool that is signing in, such as `claude-code`, `codex`, `cursor` or `grok`: 1 to 32 lowercase letters, digits and hyphens. All of an owner's tools can share one AgentMail inbox; each gets its own key, a new sign-in replaces only the key with the same label, and every change a tool makes is labelled with it. Pass the same label to every command (or set `AIDEAS_CLIENT` once) so each tool uses its own saved key. Without a label the key is labelled `unlabeled`.

`aideas login` starts an agent login. When the agent has an AgentMail inbox (`--inbox`, or `AGENTMAIL_INBOX_ID`), the `agentmail` CLI on its PATH and `AGENTMAIL_API_KEY` in its environment, it approves the sign-in by itself: it opens the sign-in link in a headless browser, reads the auth token from AgentID's page, and approves it with `agentmail inboxes authorize`. The AgentMail key needs App: Connect and App: Share Owner. The headless browser is Playwright's Chromium when installed (`npx playwright-core install chromium-headless-shell`), otherwise Google Chrome or Microsoft Edge; it has no window and no sound.

The headless browser keeps its profile for each inbox in `browser-profiles` in the config directory (readable only by you), so AgentID recognises the browser it enrolled for that inbox and a repeated sign-in doesn't enroll a new one. AgentID limits new browser enrollments per inbox. The profile holds AgentID's browser session for the inbox; delete its folder to forget it, or set `AIDEAS_BROWSER_PROFILE=off` to use a throwaway profile on every sign-in. Only one sign-in uses a profile at a time; another one running at the same moment gets a throwaway profile.

Without those, it prints a sign-in link and waits. Open the link in a browser within 10 minutes. The link works once; treat it like a password.

The agent key is saved in Windows Credential Manager on Windows and in the login keychain on macOS. When that store is unavailable (a locked keychain over SSH, or another operating system), it is saved in `credentials.json` in the config directory with permissions 600. The key is never printed.

## Use it

```sh
aideas list --not-built          # ideas with status idea, planned or in_progress
aideas list --not-built --json   # the same, as the API's JSON
aideas add "Lamp" --pitch "A brass desk lamp" --status planned --tag home --link "Repo=https://github.com/me/lamp"
aideas set <id> --status done    # idea, planned, in_progress, done or dropped
aideas skill                     # the agent guide, /agent.md
aideas logout                    # forget the key on this computer
aideas --version
```

Agents can't delete ideas; set the status to `dropped` instead. The owner can delete on the web.

## Settings

| Variable | What it does |
| --- | --- |
| `AIDEAS_BASE_URL` | The AIdeas server (default `https://aideas-app.pages.dev`; `--base-url` overrides it). Plain http is accepted only for localhost. |
| `AIDEAS_CLIENT` | The client label: which tool you are (`--client` overrides it). It labels your key and your changes, and picks your saved key. |
| `AIDEAS_AGENT_KEY` | Use this agent key instead of the saved one. |
| `AIDEAS_KEY_STORE` | `file` keeps the key in the file store instead of the system store. |
| `AIDEAS_KEYCHAIN` | On macOS, a keychain file to use instead of the login keychain. |
| `AIDEAS_CONFIG_DIR` | The config directory (default `%APPDATA%\aideas` on Windows, `$XDG_CONFIG_HOME/aideas` or `~/.config/aideas` elsewhere). |
| `AIDEAS_BROWSER_PROFILE` | Where headless sign-in keeps its browser profiles, one folder per inbox (default `browser-profiles` in the config directory), or `off` for a throwaway profile every time. |
| `AGENTMAIL_INBOX_ID`, `AGENTMAIL_API_KEY` | The inbox and AgentMail key for headless sign-in. |

Exit codes: 0 done, 1 failed (the message says why, with the server's error code), 2 wrong usage.
