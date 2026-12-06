# Releasing smokejumper

One package is published: `smokejumper`, from `packages/cli`. The six `@smokejumper/*` libraries are private and bundled into it (D13), so they are never published.

## The owner goes first

Publishing needs the owner, and nothing is registered yet (`docs/decisions-pending.md`):

- **P1, names.** Register the npm name `smokejumper` and the `@smokejumper` npm scope (an npm organization), the GitHub org and a domain, and run a trademark search, or pick another name. The CLI publishes unscoped; the scope keeps the library names (P7).
- **P2, timing.** Decide whether 0.1.0 goes out now or after tuning on your apps.
- **npm account.** The account that publishes needs two-factor authentication. Log in on your own machine with `npm login`. An agent never logs in to npm and never publishes.

## What the package contains

| Path | What it is |
| --- | --- |
| `dist/cli.js` | the `smokejumper` command |
| `dist/index.js`, `dist/chunk-*.js` | `defineConfig` and the code the two entry points share |
| `dist/index.d.ts` | the config types, inlined: the file imports no `@smokejumper/*` package (D55) |
| `skills/smokejumper/SKILL.md` | the Claude Code skill, copied from `skills/` by the build |
| `LICENSE` | Apache-2.0, copied from the repo root by the build |
| `README.md` | the repository README, copied from the repo root by the build |
| `package.json` | the manifest as pnpm packs it |

Three things to know before you publish:

- **Publish with pnpm, never npm.** In the repo, `exports["."].types` points at `src/index.ts`; `publishConfig.exports` replaces it with `dist/index.d.ts`. pnpm applies `publishConfig` when it packs or publishes. npm does not, so an `npm publish` would point the types at a file the package does not contain.
- **Every pack builds.** The `prepack` script runs `tsup`, so `pack` and `publish` ship a fresh `dist/`, `skills/`, `LICENSE` and `README.md` even from a clean checkout. pnpm drops the script from the published manifest.
- **The version is bundled.** `dist/cli.js` reads `package.json` at build time for `--version`, so build after `changeset version`, never before.

pnpm 12.11 and later lists a dependency that ships `skills/` as awaiting approval. After `pnpm approve smokejumper`, pnpm links the skill into the project's agent skill directories, such as `.claude/skills`. In this workspace the fixture depends on `smokejumper`, so after a build `pnpm install` lists it too. The notice never fails an install.

## Steps

Run these from the repo root, on `main`, with a clean tree, after `feat/v0.1` is merged.

1. **Gate.** Every command must pass.

   ```sh
   npx -y pnpm@12.23.0 install --frozen-lockfile
   npx -y pnpm@12.23.0 typecheck
   npx -y pnpm@12.23.0 test
   npx -y pnpm@12.23.0 build
   npx -y pnpm@12.23.0 eval
   ```

2. **Check the release plan.** `npx -y pnpm@12.23.0 changeset status --verbose` must print `smokejumper -> 0.1.0` from `.changeset/v0-1-0.md`. Read the changeset again: it lists flows, the judge and `plan`, so edit it if any of them did not land.

3. **Set the version.** `npx -y pnpm@12.23.0 changeset version` sets `packages/cli/package.json` to `0.1.0`, writes `packages/cli/CHANGELOG.md` and deletes the changeset. `.claude-plugin/plugin.json` already says `0.1.0`; in later releases, bump it by hand to match. Review the changelog, then commit the three paths (no attribution trailer):

   ```sh
   git add packages/cli/package.json packages/cli/CHANGELOG.md .changeset/v0-1-0.md
   git commit
   ```

   Use the message `chore(release): smokejumper 0.1.0`.

4. **Build.** `npx -y pnpm@12.23.0 build`, then `node packages/cli/dist/cli.js --version` must print `0.1.0`.

5. **Check the package.**

   - Run the packaging tests: `npx -y pnpm@12.23.0 vitest run --project unit packages/cli/test/packaging.test.ts`. They check the inlined types with `tsc`, the skill and license copies, the `npm pack` file list and the manifest.
   - Pack what pnpm will publish, and read the manifest it packed:

     ```sh
     out="$(mktemp -d)"
     (cd packages/cli && npx -y pnpm@12.23.0 pack --pack-destination "$out")
     tar -xzf "$out/smokejumper-0.1.0.tgz" -C "$out"
     cat "$out/package/package.json"
     echo "$out"
     ```

     Note the directory `echo` prints: step 6 installs `smokejumper-0.1.0.tgz` from it.

     The tarball holds exactly `dist/chunk-*.js`, `dist/main-*.js`, `dist/cli.js`, `dist/index.d.ts`, `dist/index.js`, `LICENSE`, `README.md`, `package.json` and `skills/smokejumper/SKILL.md`. In its `package.json`, `version` is `0.1.0`, `exports["."].types` is `./dist/index.d.ts`, there is no `publishConfig`, and no `dependencies` entry uses `workspace:`.
   - Optional, and it needs the network: install the tarball in an empty directory and try it. `npm init -y` writes `"type": "commonjs"`, so `init` writes `smokejumper.config.mts`.

     ```sh
     cd "$(mktemp -d)"
     npm init -y
     npm install "$out/smokejumper-0.1.0.tgz"
     npx smokejumper --version
     npx smokejumper init
     ```

6. **Run the Action once on a runner (the owner, a release blocker: `docs/decisions-pending.md` P15).** The Action and the workflow `init` writes have never run on GitHub Actions: the plan's Task 6.4 was skipped, because it needs a repository on GitHub and an agent creates none. Do it once on a throwaway repository, with one pull request, and write down what you saw.

   The package is not on npm yet, and the Action runs `npx --no-install smokejumper`, so install the tarball from step 5 instead of the registry. In the throwaway repository (copy `action/` and a small app, or `fixtures/held-out-vite`, into it, and call the Action as `uses: ./action`):

   ```sh
   cp "<the directory step 5 printed>/smokejumper-0.1.0.tgz" .
   npm i -D ./smokejumper-0.1.0.tgz
   git add smokejumper-0.1.0.tgz package.json package-lock.json
   ```

   Commit those three paths with the rest. The workflow must check out the repository, set up Node, run `npm ci` and then the Action, so that `node_modules/.bin/smokejumper` exists when the run step starts. These are the things no test can show:

   - `set -m` with a background job (the start step) leaves the app running after its step ends, and the stop step's `kill -- -pid` ends it with its children.
   - Chromium installs without `--with-deps` on `ubuntu-latest` (the install step passes none).
   - The artifact listing has no `traces/` folder: the `!.../traces/**` exclusion in the upload step is the only thing that keeps traces, which hold the bypass header, out of the artifact. Open the artifact and list it.
   - A run with gating findings posts the one pull request comment. Then drop `smokejumper` from `package.json`, rerun, and the job ends in exit 2 with the named "not installed" error.

   The repository must also be public for other repositories to call the Action. Record the result in `docs/DECISIONS.md` (a new D entry) and commit it. A failure here is a fix, not a note: commit the fix, then rerun steps 1, 4 and 5 (the gate, the build and the package check) so they see the tree you will tag, and repack the tarball.

7. **Tag the Action reference, then push the release commit and the tag.** `init` writes `uses: abhijitbansal/smokejumper/action@v0.1.0` (`packages/cli/src/init/templates.ts`), and that reference resolves only when the repository has a git tag `v0.1.0`. Tag HEAD, after every commit step 3 and step 6 made, so the tag names the tree the gate, the build and the Action run saw. The tag the publish step creates (`smokejumper@0.1.0`) has another name, so the tag goes first, before anything is on npm: otherwise every workflow `init` generates fails at job setup with "unable to resolve action".

   ```sh
   git tag v0.1.0
   git push origin main v0.1.0
   ```

8. **Publish (the owner, logged in to npm).** `npx -y pnpm@12.23.0 changeset publish`. In this workspace changesets publishes through pnpm: it runs `pnpm publish --access public --tag latest --no-git-checks` in `packages/cli` (where `prepack` builds first), skips a version the registry already has, and creates the git tag `smokejumper@0.1.0`. Add `--otp <code>` when npm asks for a one-time password.

9. **Push the publish tag:** `git push origin smokejumper@0.1.0`.

10. **Verify.** `npm view smokejumper@0.1.0 version` prints `0.1.0`, and in an empty directory `npx -y smokejumper@0.1.0 --version` prints it too. Then check the Action reference resolves: a workflow with `uses: abhijitbansal/smokejumper/action@v0.1.0` gets past job setup.

## After the release

- A later release changes the Action reference in `packages/cli/src/init/templates.ts` and the docs to its own tag, and tags it before it publishes (step 7).
- Every later user-visible change to `smokejumper` gets a changeset: `npx -y pnpm@12.23.0 changeset`.
