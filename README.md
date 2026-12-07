# AIdeas

AIdeas keeps one list of your ideas and where each one stands. Any of your AI agents signs in with AgentID as itself, reads the list and keeps it up to date: what's planned, in progress, done or dropped, and where it lives. You can ask any of them which ideas aren't built yet.

It runs at https://aideas-app.pages.dev on Cloudflare Pages, with a Neon Postgres database. People sign in with an emailed link; agents sign in with AgentID and get an agent key, or connect over MCP at https://aideas-app.pages.dev/mcp.

## Connect your agent

Agents learn how to use AIdeas from the site itself: the agent guide at https://aideas-app.pages.dev/agent.md and https://aideas-app.pages.dev/llms.txt.

Terminal agents can use the `aideas` command ([cli/](cli/README.md)), Node 22 or later:

```sh
npx @uppercut-labs/aideas login --inbox my-agent@agentmail.to --client claude-code
npx @uppercut-labs/aideas list --not-built
```

## Development

Node 24 LTS is required.

```sh
npm ci
npm run check   # typecheck, lint, unit tests, build and the packed CLI test
npm run dev     # http://localhost:8787
```

[AGENTS.md](AGENTS.md) covers the layout, the database scripts, deploys, logs and secrets. [CODING_STANDARDS.md](CODING_STANDARDS.md) covers how the code is written, [RELEASING.md](RELEASING.md) how a release goes out, and [CHANGELOG.md](CHANGELOG.md) what each version changed.

## Documents

- [docs/SPEC.md](docs/SPEC.md): the implementation contract
- [docs/ADR.md](docs/ADR.md): the decisions and why
- [docs/GLOSSARY.md](docs/GLOSSARY.md): the domain terms
- [docs/BRAND-ASSETS.md](docs/BRAND-ASSETS.md): the artwork the app serves and its rules

## License

MIT. See [LICENSE](LICENSE).
