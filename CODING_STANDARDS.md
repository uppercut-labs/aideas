# Coding standards

The rules every change in this repository follows. `npm run check` enforces the mechanical ones; review enforces the rest.

## TypeScript

- Strict mode with the extra checks in `tsconfig.json` (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature` and the rest). Don't loosen them.
- Erasable syntax only (`erasableSyntaxOnly`): no `enum`, `namespace` or constructor parameter properties. Use union types and `as const` objects. This lets Node run `scripts/` directly.
- Relative imports carry the `.ts` extension (`import { sql } from "./db.ts"`). Type-only imports use `import type`.
- No `any`, no non-null assertions (`!`) and no `as` casts on data from outside. Parse and check untrusted input at the edge, then pass typed values inward. `as unknown as` is for test doubles only.
- `src/` runs on Cloudflare Workers: web-standard APIs (`fetch`, `Request`, `crypto.subtle`) plus Node built-ins under `nodejs_compat` when a kit needs them. Nothing in `src/` reads `process.env`; configuration comes from `env`.

## Errors

- A request error is an `ApiError(status, code, message, field?)` from `src/errors.ts`. The app turns it into `{ "error": { "code", "message" } }` (SPEC rule 10). A new code goes into the `ErrorCode` union first.
- Another owner's resource is 404 `not_found`, never 403 (SPEC rule 8).
- Never swallow an error. A `catch` either handles a specific, expected failure or rethrows. An empty `catch` needs a comment saying why nothing can go wrong.
- Unexpected errors reach the app's error handler, which logs one JSON line and answers 500 `internal_error` without internal details.

## Data

- SQL goes through the Neon driver's tagged template (`sql(env)\`... where id = ${id}\``) or parameterised `query(text, params)`. Never build SQL by joining strings with values.
- Every query on owner data filters by the caller's `owner_id`.
- A Change is written in the same transaction as the edit it records (`sql(env).transaction([...])`).
- Schema changes are new numbered files in `migrations/`. Database checks (`check (...)`) back up the limits in SPEC rule 6; the app validates first and returns `invalid_field`.
- Store hashes of secrets, never the secrets (agent keys, poll secrets).

## Security

- Every response passes through the security-headers middleware in `src/app.ts`. A page that needs more (a script, an image host) extends the policy with `extendCsp` from `@uppercut-labs/security-headers`, for that route only.
- Cookies are `__Host-`, `Secure`, `HttpOnly`, `SameSite=Lax`. State-changing web routes check `Origin`. Redirect targets are exact; there are no open redirects (SPEC section 8).
- Request bodies are read with `@uppercut-labs/read-body-with-size-limit`; rate limits use `@uppercut-labs/fixed-window-limit`.
- Never log secrets, agent keys, tokens, cookies or request bodies.

## Tests

- Unit tests live in `test/` as `*.test.ts` and run with `npm run test`. Name each test for the behaviour it proves, and reference the SPEC rule or acceptance criterion where one applies.
- Route tests call `createApp().request(path, init, testEnv(...))` (see `test/helpers.ts`); no network.
- Tests that need a database run against a temporary Neon branch via `withTemporaryDatabase` (`scripts/lib/neon.ts`), never against `main` or `preview`.
- No skipped, focused or commented-out tests in a commit. An obsolete test is deleted with the reason in the commit message.

## Dependencies

- Exact versions only (`save-exact` in `.npmrc`); commit `package-lock.json`.
- A kit package before any new dependency or hand-written helper (AGENTS.md, "Kits first").
- Small, standard, maintained packages only. Say in the pull request why a new dependency is needed.

## Copy

- Headings name what the section is in plain words ("AIdeas", "Agents", "Connect your agent"). No slogans: no "Sentence one. Sentence two." pairs, no parallel triads, no "X, not Y" taglines, no headline split into two colours.
- No eyebrows: no small uppercase, letter-spaced or monospace label above a heading. If the label carries information, put it in the heading or the body.
- Body copy says what the thing does in ordinary sentences. Never describe shipped work as experimental, alpha, early or pre-1.0.
- Use the glossary's terms (Idea, Owner, Agent, Status, Link, Change, Agent key, Agent login) and avoid the words it lists under "Avoid".

## Formatting

Biome formats and orders imports: two spaces, 100 columns, double quotes, semicolons, LF line endings (`.gitattributes`). Run `npm run fix` rather than formatting by hand.
