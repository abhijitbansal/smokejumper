# Releasing smokejumper

One package is published: `smokejumper`, from `packages/cli`. The six `@smokejumper/*` libraries are private and bundled into it (D13), so they are never published.

0.1.0 ships without CI support (D196): the GitHub Action and the workflow `init` used to write are not part of the release, so nothing here runs or checks them.

## The owner goes first

Publishing needs the owner, and nothing is registered yet (`docs/decisions-pending.md`):

- **P1, names.** Register the npm name `smokejumper` and the `@smokejumper` npm scope (an npm organization), the GitHub org and a domain, and run a trademark search, or pick another name. The CLI publishes unscoped; the scope keeps the library names (P7).
- **P2, timing.** Decide whether 0.1.0 goes out now or after tuning on your apps.
- **npm account.** The account that publishes needs two-factor authentication. Log in on your own machine with `npm login`. An agent never logs in to npm and never publishes.

## What the package contains

| Path | What it is |
| --- | --- |
| `dist/cli.js` | the `smokejumper` command |
| `dist/main-*.js` | the CLI proper: `dist/cli.js` checks the Node version, then imports it |
| `dist/index.js`, `dist/chunk-*.js` | `defineConfig` and the code the two entry points share |
| `dist/index.d.ts` | the config types, inlined: the file imports no `@smokejumper/*` package (D55) |
| `skills/smokejumper/SKILL.md` | the skill, copied from `skills/` by the build |
| `skills/smokejumper/references/*.md` | the seven reference files of the skill (D234, D242, D269), copied the same way; `commands.md` is generated from the CLI's `--help` (`npx -y pnpm@12.23.0 gen:skill-commands`) |
| `LICENSE` | Apache-2.0, copied from the repo root by the build |
| `README.md` | the repository README, copied from the repo root by the build |
| `package.json` | the manifest as pnpm packs it |

Three things to know before you publish:

- **Publish with pnpm, never npm.** In the repo, `exports["."].types` points at `src/index.ts`; `publishConfig.exports` replaces it with `dist/index.d.ts`. pnpm applies `publishConfig` when it packs or publishes. npm does not, so an `npm publish` would point the types at a file the package does not contain.
- **Every pack builds.** The `prepack` script runs `tsup`, so `pack` and `publish` ship a fresh `dist/`, `skills/`, `LICENSE` and `README.md` even from a clean checkout. pnpm drops the script from the published manifest.
- **The version is bundled.** `dist/cli.js` reads `package.json` at build time for `--version`, so build after `changeset version`, never before.

pnpm 12.11 and later lists a dependency that ships `skills/` as awaiting approval. After `pnpm approve smokejumper`, pnpm links the skill into the project's agent skill directories, such as `.claude/skills`. In this workspace the fixture depends on `smokejumper`, so after a build `pnpm install` lists it too. The notice never fails an install.

## Merge and release together

The skill pins the CLI version (D235), and the pins move only at release (step 3). The skill of a 0.2 branch routes to commands that 0.1.0 does not have (`skills status`, `skills install`, `routes`, `analyze`, `runs`, `--run-id`, YAML specs). Between the merge to `main` and the publish of 0.2.0, a user who installs the skill from git (the Claude Code plugin, a copy from GitHub) gets this skill, and when the CLI is missing it installs `smokejumper@0.1.0`, where those commands fail with exit 2. So merge the release pull request to `main` and publish within the same sitting: do not leave the merged `main` unreleased, and do not merge a skill change that needs a newer CLI before that CLI is on npm.

## Steps

Run these from the repo root, with a clean tree, on a release branch off `origin/main` (for example `release/v0.1.0`). Nobody pushes to `main`: steps 1 to 5 land through a pull request that step 6 opens, and the rest of step 6 and steps 7 to 9 run on `main` after it is merged.

On the branch `release/v0.1.0` steps 2 and 3 are already done: its release commit (`.changeset/v0-1-0.md` deleted, `packages/cli/package.json` at `0.1.0`, `packages/cli/CHANGELOG.md` written) is in the history, so the changeset file that step 2 looks for no longer exists. Re-run step 1, read the changelog, and go on at step 4. Steps 2 and 3 as written are for a branch that has not made the release commit, and for later releases.

1. **Gate.** Every command must pass.

   ```sh
   npx -y pnpm@12.23.0 install --frozen-lockfile
   npx -y pnpm@12.23.0 typecheck
   npx -y pnpm@12.23.0 test
   npx -y pnpm@12.23.0 build
   npx -y pnpm@12.23.0 eval
   ```

2. **Check the release plan.** `npx -y pnpm@12.23.0 changeset status --verbose` must print `smokejumper -> 0.1.0` from `.changeset/v0-1-0.md`. Read the changeset again: it lists flows, the judge and `plan`, so edit it if any of them did not land.

3. **Set the version.** `npx -y pnpm@12.23.0 changeset version` sets `packages/cli/package.json` to `0.1.0`, writes `packages/cli/CHANGELOG.md` and deletes the changeset. `.claude-plugin/plugin.json` already says `0.1.0`; in later releases, bump it by hand to match, and change the pinned versions of the skill (in `skills/smokejumper/SKILL.md` and `docs/review.md`). The tests fail until all of them name the new version (D235). Review the changelog, then commit the four paths (no attribution trailer):

   ```sh
   git add packages/cli/package.json packages/cli/CHANGELOG.md .changeset/v0-1-0.md packages/cli/test/packaging.test.ts
   git commit
   ```

   Use the message `chore(release): smokejumper 0.1.0`. In a later release, also stage `.claude-plugin/plugin.json`, `skills/smokejumper/SKILL.md` and `docs/review.md` with their new pins, and name the new `.changeset/*.md` files instead.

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

     Note the directory `echo` prints: the optional install below uses `smokejumper-0.1.0.tgz` from it.

     The tarball holds exactly `dist/chunk-*.js`, `dist/main-*.js`, `dist/cli.js`, `dist/index.d.ts`, `dist/index.js`, `LICENSE`, `README.md`, `package.json`, `skills/smokejumper/SKILL.md`, `skills/smokejumper/references/analyze.md`, `skills/smokejumper/references/answer.md`, `skills/smokejumper/references/bootstrap-specs.md`, `skills/smokejumper/references/checklist.md`, `skills/smokejumper/references/commands.md`, `skills/smokejumper/references/qa-change.md` and `skills/smokejumper/references/review.md` (the eight skill files). In its `package.json`, `version` is `0.1.0`, `exports["."].types` is `./dist/index.d.ts`, there is no `publishConfig`, and no `dependencies` entry uses `workspace:`.
   - Optional, and it needs the network: install the tarball in an empty directory and try it. `npm init -y` writes `"type": "commonjs"`, so `init` writes `smokejumper.config.mts`.

     ```sh
     cd "$(mktemp -d)"
     npm init -y
     npm install "$out/smokejumper-0.1.0.tgz"
     npx smokejumper --version
     npx smokejumper init
     ```

6. **Merge, then tag the merge.** Push the release branch (`git push -u origin release/v0.1.0`), open a pull request and let the owner merge it (squash). Then `git switch main && git pull --ff-only`, check that `git diff --quiet origin/release/v0.1.0 main` exits 0 (the merged tree is the one the gate, the build and the package check saw) and tag that commit. If it exits 1 (another pull request landed first, or the branch changed in review), rebase the release branch on `origin/main`, run steps 1, 4 and 5 again and merge again. It is a plain release tag (`v0.1.0`). The `v0.1.0` tag holds the untested `action/` folder and must not be referenced as a GitHub action. The tag the publish step creates (`smokejumper@0.1.0`) has another name, so this tag goes first, before anything is on npm.

   ```sh
   git tag v0.1.0
   git push origin v0.1.0
   ```

7. **Publish (the owner, logged in to npm), from `main` at `v0.1.0` with a clean tree** (`prepack` builds whatever is checked out). `npx -y pnpm@12.23.0 changeset publish`. In this workspace changesets publishes through pnpm: it runs `pnpm publish --access public --tag latest --no-git-checks` in `packages/cli` (where `prepack` builds first), skips a version the registry already has, and creates the git tag `smokejumper@0.1.0`. Add `--otp <code>` when npm asks for a one-time password.

8. **Push the publish tag.** `git push origin smokejumper@0.1.0`.

9. **Verify.** `npm view smokejumper@0.1.0 version` prints `0.1.0`, `npm view smokejumper@0.1.0 maintainers` names only the owner's npm account, and `npm view smokejumper@0.1.0 gitHead` is the commit `v0.1.0` names; in an empty directory `npx -y smokejumper@0.1.0 --version` prints `0.1.0`. A publish that printed that it skipped `smokejumper` is a failure, not a release: someone else's `0.1.0` is on the registry. Stop and tell the owner (D235).

## After the release

- CI support (the Action and the workflow `init` writes) comes in a later release. D196 lists what that branch must verify on a real runner first.
- Every later user-visible change to `smokejumper` gets a changeset: `npx -y pnpm@12.23.0 changeset`.
