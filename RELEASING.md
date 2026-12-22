# Releasing

The app (https://aideas-app.pages.dev) and the `aideas` command (`@uppercut-labs/aideas` on npm) share one version, set in `package.json`, `web/package.json`, `cli/package.json` and `src/version.ts` (a test checks they match). Nothing ships below 1.0.0. Fixes bump the patch number, additions the minor number and breaking changes the major number, each with a CHANGELOG.md entry.

## The public copy

The development repository is private. It keeps the planning documents, the owner's operating notes and a history (and pull requests) that contain them, so it is never made public: GitHub keeps every pull request's commits and diffs reachable even after a history rewrite.

The public repository, https://github.com/uppercut-labs/aideas, gets a fresh history instead. `npm run export:public` writes the files of one commit without the private paths listed in `scripts/public-export.ts` (`PRIVATE_PATHS`), drops the npm scripts that run them, and fails when any file it would publish contains a secret in a known form, a home folder, a plan or spending detail, or one of the owner's own terms (names, inboxes, machines, channels, private repositories; a private file lists them). `--secrets-from <env file>` also fails on any value from that file. Each release is one commit on the public repository's `main`, tagged `v<version>`.

Cloudflare Pages keeps building production from the development repository.

## Before a release

Run these from the development repository at the commit to release, with the release merged to `main`:

```sh
npm run check
npm run test:integration          # NEON_API_KEY
npm run agentid:doctor            # AGENTID_CLIENT_ID, AGENTID_CLIENT_SECRET
npm run e2e:agents -- --target production --evidence ../aideas-e2e-production
npm run release -- preflight      # versions, license, the package, the public copy, the npm name
```

The pages are also checked at phone and desktop width, and the sign-in surfaces against the branded sign-in rules, before the first release.

## Going public (owner approval first)

Making the repository public needs the owner's approval. With it, from the development repository:

1. Make the CLI publishable (the one-line flip) and merge that commit to `main`, so the public copy and npm get the same `cli/package.json`:

   ```sh
   npm pkg delete private --prefix cli
   git commit -am "Release 1.0.0: publish the aideas command"
   ```

2. On `main` with that commit, export the release into a new folder outside the repository, checking every value in the owner's env file:

   ```sh
   npm run export:public -- --out ../aideas-public --secrets-from <env file>
   ```

3. Create the public repository and push the export as its first commit, with the project's commit identity (the private operating notes say which):

   ```sh
   GH_TOKEN=<token for uppercut-labs> gh repo create uppercut-labs/aideas --public \
     --description "Your ideas, kept up to date by any of your AI agents signed in with AgentID" \
     --homepage https://aideas-app.pages.dev
   cd ../aideas-public
   git init -b main
   git add -A
   git commit -m "AIdeas 1.0.0"
   git tag v1.0.0
   git remote add origin https://github.com/uppercut-labs/aideas.git
   git push -u origin main v1.0.0
   ```

4. Publish to npm from the public repository, as in "Publishing to npm" below. The export carries `.github/workflows/publish.yml`, so the public repository already has the workflow. npm must trust that repository and workflow (package settings on npmjs.com, Trusted Publisher: GitHub Actions, `uppercut-labs/aideas`, workflow `publish.yml`).

5. Check everything from outside:

   ```sh
   npm run release -- verify
   ```

   It checks that npm has the version, that `npx @uppercut-labs/aideas --version` prints it, that the public repository is public and holds no private file, and that production reports the version.

## Publishing to npm

npm takes the CLI from a GitHub release of the public repository, through trusted publishing (OIDC). No npm token exists and nobody approves the upload. `.github/workflows/publish.yml` does one thing: when a release is published, it uploads the `uppercut-labs-*.tgz` attached to it. It builds and tests nothing, so the tarball is built and checked here first.

1. From the exported public folder (see "Later releases"), pack the CLI and check what `aideas --version` prints:

   ```sh
   npm ci
   npm pack ./cli --pack-destination ..
   ```

   `prepack` builds the CLI first. The tarball is `uppercut-labs-aideas-<version>.tgz`; install it in an empty folder and check that `aideas --version` prints `<version>`.

2. Publish a release of the public repository with the tarball attached. Its tag is the version with a leading `v`, and the workflow refuses a tarball whose version does not match the tag:

   ```sh
   GH_TOKEN=<token for uppercut-labs> gh release create v<version> ../uppercut-labs-aideas-<version>.tgz \
     --repo uppercut-labs/aideas --title "AIdeas <version>" --notes "See CHANGELOG.md."
   ```

3. Wait for the "Publish to npm" run to finish, then check that npm serves the same bytes as the attached tarball:

   ```sh
   npm view @uppercut-labs/aideas@<version> dist.integrity
   echo "sha512-$(openssl dgst -sha512 -binary ../uppercut-labs-aideas-<version>.tgz | openssl base64 -A)"
   ```

   The two lines match. Then run `npm run release -- verify`.

## Later releases

Bump the version in the four places and add a CHANGELOG.md entry in the pull request. After it merges and the checks above pass, export into a clone of the public repository (replace its files with the export, keeping `.git`), commit "AIdeas <version>", tag `v<version>`, push both, and publish to npm as in "Publishing to npm".
