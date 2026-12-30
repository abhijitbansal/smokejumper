# Releasing smokejumper

One package is published: `smokejumper`, from `packages/cli`. The six `@smokejumper/*` libraries are private and bundled into it (D13), so they are never published.

This is the procedure for every release, with 0.2.0 as the worked example. For a later release, put its number where 0.2.0 stands, and its changeset files where the 0.2 ones are named.

From 0.7.0 a release ships CI support: `init --ci` writes a workflow that references the Action at the plain release tag of the installed version (`v0.7.0`), so that tag (step 6) must be pushed before the version is on npm. From that release on, the tag is one that projects reference; what step 6 says of the tags holds up to `v0.6.0`. The `action` job of CI runs the Action from the release branch before it is tagged.

## The owner goes first

Publishing needs the owner. The name `smokejumper` is registered: `smokejumper@0.1.0` has been on npm since 2026-12-13 (P2 in `docs/decisions-pending.md`).

- **Timing.** The owner decides when a release goes out.
- **npm account.** The account that publishes needs two-factor authentication. Log in on your own machine with `npm login`. An agent never logs in to npm, and never publishes or pushes a release tag on its own.
- **The rest of P1** (the `@smokejumper` npm scope, the GitHub org, a domain, a trademark search) is still listed in `docs/decisions-pending.md`. None of it is needed to publish the unscoped `smokejumper`: the scope would hold the library names (P7), and those libraries are private and never published.

## Publishing by a tag

From 0.7.0, pushing the tag `v<version>` publishes that version to npm: `.github/workflows/release.yml` (D637). **So the tag is the release.** Only the owner pushes one, or an agent the owner has told to push this one.

1. The job `package` stops unless the tag names the version of `packages/cli/package.json`, `main` holds the commit and no changeset is pending. It waits for the `ci` run of `main` for that commit, which must pass, packs with pnpm, and installs and starts the packed file.
2. The job `publish` uploads that file with npm. It runs nothing else, because it alone may publish.

**Once, before the first tag (the owner, on npmjs.com):** open `https://www.npmjs.com/package/smokejumper/access`, section "Trusted Publisher", GitHub Actions: user `abhijitbansal`, repository `smokejumper`, workflow filename `release.yml`, no environment, and allow `npm publish`. There is no token to make or to store. npm trusts the file by its name, so a renamed file cannot publish.

**When it fails, nothing is on npm.** Read it with `gh run list --workflow release.yml`, then `gh run view <id> --log-failed`.

- The `ci` run of `main` failed: look at why. When it was no fault of the code, run it again, then `gh run rerun <id> --failed` on the release.
- `publish` says it is not authorized: the entry on npmjs.com is missing or differs. Correct it there, then rerun.
- The tag was wrong: do not move it once the version is on npm. Before that, the owner deletes it and tags again.
- Publishing by hand (steps 7 and 8 below) still works, and is the way out when GitHub is down.

## What the package contains

| Path | What it is |
| --- | --- |
| `dist/cli.js` | the `smokejumper` command |
| `dist/main-*.js` | the CLI proper: `dist/cli.js` checks the Node version, then imports it |
| `dist/index.js`, `dist/chunk-*.js` | the package entry and the code the two entry points share |
| `dist/index.d.ts` | the exported types, inlined: the file imports no `@smokejumper/*` package (D55) |
| `config.schema.json` | the JSON Schema of the config file, for editor help |
| `skills/smokejumper/SKILL.md` | the skill, copied from `skills/` by the build |
| `skills/smokejumper/references/*.md` | the ten reference files of the skill (D234, D242, D269), copied the same way; `commands.md` is generated from the CLI's `--help` (`npx -y pnpm@12.23.0 gen:skill-commands`) |
| `agents/reader.md` | the Claude Code agent that reads the files of a review, copied from `agents/` at the repo root by the build. `skills install` writes it to `.claude/agents/smokejumper-reader.md`; the plugin has it too. |
| `commands/*.md` | the six Claude Code commands (`ai-review`, `compare`, `crawl`, `qa`, `setup`, `specs`), copied from `commands/` at the repo root by the build. They sit beside `skills/`, not inside it, so `npx skills add` and the skill copy never carry them. `skills install` writes them to `.claude/commands/smokejumper-<name>.md`. |
| `LICENSE` | Apache-2.0, copied from the repo root by the build |
| `README.md` | the repository README, copied from the repo root by the build |
| `package.json` | the manifest as pnpm packs it |

Three things to know before you publish:

- **Publish with pnpm, never npm.** In the repo, `exports["."].types` points at `src/index.ts`; `publishConfig.exports` replaces it with `dist/index.d.ts`. pnpm applies `publishConfig` when it packs or publishes. npm does not, so an `npm publish` would point the types at a file the package does not contain. The `prepublishOnly` script (`scripts/prepublish-guard.mjs`) stops a plain `npm publish` of `packages/cli` and names the right command. It runs before a publish only, never on an install or a pack, and `--ignore-scripts` skips it.
- **Every pack builds.** The `prepack` script runs `tsup`, so `pack` and `publish` ship a fresh `dist/`, `skills/`, `commands/`, `LICENSE` and `README.md` even from a clean checkout. pnpm drops the script from the published manifest.
- **The version is bundled.** `dist/cli.js` reads `package.json` at build time for `--version`, so build after `changeset version`, never before.

pnpm 12.11 and later lists a dependency that ships `skills/` as awaiting approval. After `pnpm approve smokejumper`, pnpm links the skill into the project's agent skill directories, such as `.claude/skills`. In this workspace the fixture depends on `smokejumper`, so after a build `pnpm install` lists it too. The notice never fails an install.

## Merge and release together

The skill pins the CLI version (D235), and the pins move only at release (step 3). The skill of a new version can route to commands that the published CLI does not have: the 0.2.0 skill routes to `skills status`, `skills install`, `auth`, `routes`, `analyze`, `runs`, `--run-id` and YAML specs, none of which 0.1.0 has. Between the merge to `main` and the publish, a user who installs the skill from git (the Claude Code plugin, a copy from GitHub, and `npx skills add` once the repository is public) gets that skill, and when the CLI is missing it installs the older pinned version, where those commands fail with exit 2. So merge the release pull request to `main` and publish within the same sitting: do not leave the merged `main` unreleased, and do not merge a skill change that needs a newer CLI before that CLI is on npm.

## The 0.8.2 release: what is already done

The version, the changelog and the pins of 0.8.2 are set in one pull request from the branch `worktree-skill-audit-captures`, the way 0.3.0 to 0.8.1 did it (D383, D400). `<PR>` below is its number (`gh pr list --head worktree-skill-audit-captures` prints it). The release commit `chore(release): smokejumper 0.8.2` ran `changeset version` and moved the other pins, and the gate, the build and the package check of steps 1 to 5 below passed on that branch. So steps 2 to 5 are done there, and the worked example below (0.2.0) is the pattern, not a to-do list. What is left for the owner is, in this order:

1. Squash merge pull request `<PR>` (step 6 below: the `verify` check must be green, then `gh pr merge <PR> --squash --admin`). Check that the merged tree is the branch's (`git switch main && git pull --ff-only`, then `git diff --quiet origin/worktree-skill-audit-captures main` exits 0), as step 6 says for `release/v0.2.0`. On any other exit code do not tag. Look at `git diff origin/worktree-skill-audit-captures main`: when the only difference is another pull request that landed first, run steps 1, 4 and 5 on `main` and tag when they pass; otherwise stop and fix it in a new pull request from `main`. Do not rebase the branch, because `main` already holds it as one commit. The merge deploys the site, because the pull request changes `site/`.
2. Tag the merge: `git tag v0.8.2`, then `git push origin v0.8.2` (step 6). This also starts the publish. The tag comes first because the workflow that `init --ci` of 0.8.2 writes names the Action at this tag, so without the tag it fails in every project. CI ran the Action of this branch for real (the `action` job).
3. The tag publishes the version ("Publishing by a tag" above; the entry on npmjs.com must be there first). Watch it: `gh run list --workflow release.yml --limit 1`, then `gh run watch <id> --exit-status`. It waits for the `ci` run of `main`, so it takes about 15 minutes after a merge (estimated).
4. Push no second tag: earlier releases also had one named `smokejumper@<version>`, made by `changeset publish`, which is no longer run.
5. Verify (step 9, with 0.8.2 for 0.2.0): `npm view smokejumper@0.8.2 version` prints `0.8.2`, `npm view smokejumper@0.8.2 maintainers` names only the owner, `npm view smokejumper@0.8.2 gitHead`, when it prints a commit, prints the one `v0.8.2` names, and in an empty directory `npx -y smokejumper@0.8.2 --version` prints `0.8.2`. A publish that says it skipped `smokejumper` is a failure, not a release (step 9). Then open `https://abhijitbansal.github.io/smokejumper/` and its Try it page, `try.html`: the pin on them is `0.8.2`. Add the day to `released` in `site/src/changelog-content.ts` with the next change of the site: until then the Changelog page shows 0.8.2 without one.
6. Create the GitHub release for the tag `v0.8.2` ("After the release" below).
7. Try the released Action once in another repository: `npx smokejumper init --ci`, and one pull request there ("After the release" below).

Merge and publish in one sitting (the section above): until the publish, the skill and the Try it page on `main` name a version that npm does not have.

## Steps

Run these from the repo root, with a clean tree, on the release branch `release/v0.2.0`. Start it from `origin/main`, or, when the release's work is not on `main` yet, from the branch that holds it, so the work and the new version land in one pull request. Nobody pushes to `main`: steps 1 to 5 land through a pull request that step 6 opens, and the rest of step 6 and steps 7 to 9 run on `main` after it is merged.

1. **Gate.** Every command must pass.

   ```sh
   npx -y pnpm@12.23.0 install --frozen-lockfile
   npx -y pnpm@12.23.0 typecheck
   npx -y pnpm@12.23.0 test
   npx -y pnpm@12.23.0 build
   npx -y pnpm@12.23.0 eval
   ```

2. **Check the release plan.** `npx -y pnpm@12.23.0 changeset status --verbose` must print `smokejumper -> 0.2.0` and list the changesets in `.changeset/`. For 0.2.0 they are:

   - `v0-2-analyze.md`: `analyze` and its pack
   - `v0-2-auth-from-chrome.md`: `auth from-chrome` and `auth login`
   - `v0-2-browser-ws-error.md`: a failed `SMOKEJUMPER_BROWSER_WS` connection prints no address
   - `v0-2-compact-specs.md`: YAML specs, `routes` and `plan --pack` for several routes
   - `v0-2-named-runs.md`: `--run-id` and `runs`
   - `v0-2-packaging.md`: `skills install`, `skills status` and the one skill
   - `v0-2-perf-capture.md`: the `perf` check, budgets, full-page screenshots and Lighthouse
   - `v0-2-report.md`: the tabbed `report.html`
   - `v0-2-security-check.md`: the advisory `security` check
   - `v0-2-stalled-pages.md`: pages that stop answering, and the 10,000-character cut of report strings

   Read each one again against what landed, and edit one that names something that did not.

3. **Set the version.** `npx -y pnpm@12.23.0 changeset version` sets `packages/cli/package.json` to `0.2.0`, adds the 0.2.0 entry to `packages/cli/CHANGELOG.md` and deletes the changeset files. Then move the other pins by hand (D235):

   - `.claude-plugin/plugin.json`: `version`.
   - `skills/smokejumper/SKILL.md`, in "Check the CLI is there": the three `smokejumper@` install commands, and the words "pinned to version 0.2.0". No test reads those words, so check them yourself. The sentence about a copy made by hand from 0.1.0 names an old skill, not a pin: leave it.
   - `docs/review.md`: the `smokejumper@` install command. Its note that 0.1.0 had no size limit is history: leave it.
   - `README.md`: a block for the new version at the top of its list of releases: what is new, the user-facing problems that are fixed, what behaves differently (`AGENTS.md`). A test fails while the version of the package has none.
   - `packages/cli/src/skills/releases.ts`: the skill of the release **before** this one (D401), so that a copy `npx skills add` made of it is updated and not called edited. For 0.7.0 that is 0.6.0: `mkdir packages/cli/test/fixtures/skill-0.6.0`, then `git archive "v0.6.0:skills/smokejumper" | tar -x -C packages/cli/test/fixtures/skill-0.6.0` (keep the quotes: zsh changes an unquoted `$tag:s`), and add its hash and paths. `skills-release-copies.test.ts` fails until both are there, for each version of the changelog.
   - The site's Changelog page is built from the README block, so it needs no text of its own. In `site/src/changelog-content.ts` add the day the release **before** this one came to npm, when it is not there.
   - The site: `PIN` in `site/src/try-content.ts`, the titles of `site/index.html` and `site/try.html`, `HOW_PIN` in `site/src/how-content.ts` and the title of `site/how.html`, `site/src/content.ts` (`site.version`, `kicker`; `badge` and `badgeBefore` name the release a part came with, so they stay) and `site/package.json` (`version`, `description`). `npm run check:commands` in `site/` fails on a pin that differs from `SKILL.md`; it does not read the titles.

   The `playwright@` pins move only when the `playwright` dependency of the package does. Run `npx -y pnpm@12.23.0 test` again, because step 1 ran on the old version: the tests fail until `plugin.json` and the `smokejumper@` pins name the new one. Review the changelog, then commit:

   ```sh
   git add packages/cli/package.json packages/cli/CHANGELOG.md .claude-plugin/plugin.json README.md skills/smokejumper/SKILL.md docs/review.md packages/cli/src/skills/releases.ts packages/cli/test/fixtures/skill-<the release before> site/src/try-content.ts site/src/how-content.ts site/how.html site/index.html site/try.html site/src/content.ts site/package.json
   git add -u .changeset
   git commit
   ```

   Use the message `chore(release): smokejumper 0.2.0`, with no attribution trailer.

   `openai` is bundled into `dist/` (D403), so `npm audit` in a user's project does not see it. Before a release, look for a security fix of it (`npm view openai version` and its advisories) and take it into the build.

4. **Build.** `npx -y pnpm@12.23.0 build`, then `node packages/cli/dist/cli.js --version` must print `0.2.0`.

5. **Check the package.**

   - Run the packaging tests: `npx -y pnpm@12.23.0 vitest run --project unit packages/cli/test/packaging.test.ts`. They check the inlined types with `tsc`, the skill and license copies, the `npm pack` file list and the manifest.
   - Pack what pnpm will publish, and read the manifest it packed:

     ```sh
     out="$(mktemp -d)"
     (cd packages/cli && npx -y pnpm@12.23.0 pack --pack-destination "$out")
     tar -xzf "$out/smokejumper-0.2.0.tgz" -C "$out"
     cat "$out/package/package.json"
     echo "$out"
     ```

     Note the directory `echo` prints: the optional install below uses `smokejumper-0.2.0.tgz` from it.

     The tarball holds exactly `dist/chunk-*.js`, `dist/main-*.js`, `dist/cli.js`, `dist/index.d.ts`, `dist/index.js`, `dist/THIRD-PARTY-LICENSES.txt`, `config.schema.json`, `LICENSE`, `README.md`, `package.json`, `skills/smokejumper/SKILL.md`, `skills/smokejumper/references/analyze.md`, `skills/smokejumper/references/answer.md`, `skills/smokejumper/references/bootstrap-specs.md`, `skills/smokejumper/references/checklist.md`, `skills/smokejumper/references/ci.md`, `skills/smokejumper/references/commands.md`, `skills/smokejumper/references/levels.md`, `skills/smokejumper/references/qa-change.md`, `skills/smokejumper/references/refresh-specs.md` and `skills/smokejumper/references/review.md` (the eleven skill files), then `agents/reader.md` (the reader agent), `commands/ai-review.md`, `commands/compare.md`, `commands/crawl.md`, `commands/qa.md`, `commands/setup.md` and `commands/specs.md` (the six commands). In its `package.json`, `version` is the one set in step 3 (`0.4.0` for 0.4.0; the file names in this step keep 0.2.0, the worked example), `exports["."].types` is `./dist/index.d.ts`, there is no `publishConfig`, and no `dependencies` entry uses `workspace:`.
   - Optional, and it needs the network: install the tarball in an empty directory and try it. `npm init -y` writes `"type": "commonjs"`, so `init` writes `smokejumper.config.yaml` and `smokejumper/auth.setup.mts`.

     ```sh
     cd "$(mktemp -d)"
     npm init -y
     npm install "$out/smokejumper-0.2.0.tgz"
     npx smokejumper --version
     npx smokejumper init
     ```

6. **Merge, then tag the merge.** Push the release branch (`git push -u origin release/v0.2.0`), open a pull request and let the owner merge it (squash). `main` is protected ([going-public.md](going-public.md)): the `verify` check must be green, and the owner merges their own pull request with `gh pr merge <n> --squash --admin`. Then `git switch main && git pull --ff-only`, check that `git diff --quiet origin/release/v0.2.0 main` exits 0 (the merged tree is the one the gate, the build and the package check saw) and tag that commit. If it exits 1 (another pull request landed first, or the branch changed in review), rebase the release branch on `origin/main`, run steps 1, 4 and 5 again and merge again. It is a plain release tag (`v0.2.0`). The `v0.2.0` tag holds the untested `action/` folder, as `v0.1.0` does: neither tag is tested CI support, and they must not be referenced as a GitHub action. The tag the publish step creates (`smokejumper@0.2.0`) has another name, so this tag goes first, before the version is on npm.

   ```sh
   git tag v0.2.0
   git push origin v0.2.0
   ```

   From 0.7.0 this push publishes ("Publishing by a tag" above), and steps 7 and 8 are only for a publish by hand.

7. **Publish (the owner, logged in to npm), from `main` at `v0.2.0` with a clean tree** (`prepack` builds whatever is checked out). `npx -y pnpm@12.23.0 changeset publish`. In this workspace changesets publishes through pnpm: it runs `pnpm publish --access public --tag latest --no-git-checks` in `packages/cli` (where `prepack` builds first), skips a version the registry already has, and creates the git tag `smokejumper@0.2.0`. Add `--otp <code>` when npm asks for a one-time password.

8. **Push the publish tag.** `git push origin smokejumper@0.2.0`.

9. **Verify.** `npm view smokejumper@0.2.0 version` prints `0.2.0`, and `npm view smokejumper@0.2.0 maintainers` names only the owner's npm account. When `npm view smokejumper@0.2.0 gitHead` prints a commit, it is the one `v0.2.0` names; the registry holds none for 0.1.0, so an empty answer is not a failure. In an empty directory `npx -y smokejumper@0.2.0 --version` prints `0.2.0`. A publish that printed that it skipped `smokejumper` is a failure, not a release: a `0.2.0` was already on the registry, and this run published nothing. Stop, check its maintainers and tell the owner (D235).

## After the release

- Create the GitHub release, with the owner's yes, once the version is on npm. Write the notes for a user, from the README block and the changelog entry of the version: new, fixed, changed, how to upgrade (the CLI, and the skill for both ways to install it), known issues. Then `gh release create v0.4.0 --verify-tag --title "smokejumper 0.4.0" --notes-file <file>` and `gh release view v0.4.0`. `--verify-tag` stops when the tag is not on GitHub, so the command never makes one. No workflow runs on a release event; look again before you create one (`grep -n 'release:' .github/workflows/*.yml`). No attribution line.
- From 0.7.0: with the owner's yes, once the version is on npm, run `npx smokejumper init --ci` in another repository and open one pull request there. CI of this repository tries the Action from a packed build, not from the registry and not from another repository.
- Every later user-visible change to `smokejumper` gets a changeset: `npx -y pnpm@12.23.0 changeset`.
