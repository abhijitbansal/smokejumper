# smokejumper: rules for every agent session

smokejumper is a QA agent for web apps (CLI, Claude Code skill and GitHub Action). It crawls or spec-runs an app, gates on code checks, uses a model only for cache misses and advisory judgments, and selects specs from the diff. Product spec: `docs/PLAN.md`. Design and interfaces: `docs/superpowers/specs/2026-12-03-smokejumper-v0.1-design.md`. Plan: `docs/superpowers/plans/2026-12-03-smokejumper-v0.1.md` (its commit-trailer instruction is superseded by Commits below and D170: no trailer). Every judgment call is in `docs/DECISIONS.md` (binding; read it first).

## Package graph (D14)
- `@smokejumper/spec` (spec parser, config) <- `core` (runner, findings, report schema) <- `checks`.
- `ai` and `report` depend on `core`; `impact` depends only on `spec`.
- `smokejumper` (packages/cli) depends on all six libraries and is the only built package. `fixtures/buggy-shop` and `fixtures/held-out-vite` depend on `smokejumper` only.
- **`checks` never imports `ai`.** `core` imports none of checks, ai, impact, report. `test/boundaries.test.ts` fails on any edge outside this graph and on an undeclared workspace import.
- Libraries export TypeScript source (`"exports": "./src/index.ts"`) and have no build.

## Rules
- The report schema is versioned (`schemaVersion: 1`). Any change to it needs a migration note in `docs/report-schema.md`.
- Every check ships with a fixture page that triggers it and one that must not.
- Never weaken a planted-trap expectation to make a test pass; fix the check.
- No network in unit tests: `vitest.setup.ts` blocks `fetch` to any non-loopback host, and test browser contexts abort non-loopback requests.
- At most five browser runs at a time on this machine (owner, 2026-12-20; was one): each browser test run connects to one browser server from vitest `globalSetup`, and a test file that attaches a second client to a browser (Lighthouse, `connectOverCDP`) starts its own with `launchOwnBrowser`, never on the shared one (D697), so one run shows as one to four browsers; check `pgrep -fl chrome-headless-shell` and count the browsers (processes without `--type=`) before a browser run. Two `eval` runs at once need different `FIXTURE_PORT` values.
- Agent-facing CLI: unknown flags, commands and config keys are errors that list the accepted ones (exit 2). No prompts.
- Exact dependency versions (D6); a new dependency needs a DECISIONS.md entry first. Install scripts stay off (D41).
- TDD: a failing test first, seen failing, then the code.
- **Tests follow `.agents/skills/test-quality/SKILL.md`** (mandatory for every test you write or change; the lead owns that file). Behaviour over structure, strong oracles, a failing run seen first, deterministic and parallel-safe (own loopback servers on port 0, no wall-clock margins under 1 s).
- `test/docs.test.ts` is a guardrail: every `smokejumper <command> --flag` written in README, CONTRIBUTING, `docs/*.md` or `skills/**/*.md` must exist in the CLI. Change a command or flag, change the docs in the same commit. `skills/smokejumper/references/commands.md` is generated: after changing a command, a flag or a help text, add or edit its line in `scripts/skill-commands.ts` and run `npx -y pnpm@12.23.0 gen:skill-commands`.
- **The README tells users what each release changed (owner, 2026-12-21).** `README.md` has one block per release, newest first: what is new, the problems a user could see that are fixed, and what behaves differently. A pull request with a user-visible change adds its line to a changeset in `.changeset/`; the pull request that sets the version adds the README block with it, in words for a user, not a developer. When you finish user-visible work and one of the two is missing, say so and propose the line; do not leave it for the owner to notice.
- `eval` is a gate: recall 100 percent and 0 false positives in both modes against the planted bugs and traps of `fixtures/buggy-shop` and `fixtures/held-out-vite`, and 0 model calls. Fix the check, never the expectation.
- `eval` scores `perf` in its own section, on `fixtures/buggy-shop` only: recall 100 percent and 0 false positives against the `check: perf` items of its manifest; a perf finding need not gate to count.
- `eval` scores `security` in its own section, on `fixtures/buggy-shop` only: recall 100 percent and 0 false positives against the `check: security` items of its manifest; a security finding never gates.
- `eval` scores `layout` in its own section, on both fixtures: recall 100 percent and 0 false positives against the `check: layout` items of their manifests; a layout finding never gates.
- **A release is scored with `bench/`: rubric 3 is the headline, the totals of rubric 1 and 2 are always given beside it for both builds, and only the owner changes a rubric (D525, D554, D657).** `bench/README.md` has the steps, `bench/PROTOCOL.md` the rules, fixed before the first crawl. Site names, faults of real sites, lists and labels stay in the private folder outside this repository (D450).
- **CI runs only what a pull request needs, and everything when in doubt (D524).** `scripts/ci-plan.ts` picks the jobs, `verify` is the one required check, a pull request into another branch than `main` runs everything, and `main` runs the tests and the `eval` on both Node versions: after a merge, look at that run, and fix a failure there at once. Never add a retry, a longer limit or `continue-on-error` to get a green run. A new job goes into the `needs` of `verify`. No test is removed before the owner has said yes to a list that names the other test which catches the same fault.
- **One release, one branch (owner, 2026-12-27).** A plan has one branch from `main` (`feat/v<version>`) and one pull request. Each session or part branches from it (`step/v<version>-<N>`, never pushed) and merges back into it by itself. Only the owner merges into `main`.
- Parallel workers use git worktrees under `../smokejumper.worktrees/` on `wt/*` branches; only the lead merges them. At most five browser-heavy commands at a time.

## Commands
Run every command as `npx -y pnpm@12.23.0 <cmd>`; corepack cannot run pnpm 12 (D43). Root scripts never call `pnpm` by name (D42).
- `npx -y pnpm@12.23.0 install`
- `npx -y pnpm@12.23.0 typecheck`
- `npx -y pnpm@12.23.0 test`
- `npx -y pnpm@12.23.0 test:changed`: every unit test, and the browser tests your branch needs (CI picks by the same rule). Use it while you work; run `eval` beside it after a change of code.
- `npx -y pnpm@12.23.0 build`
- `npx -y pnpm@12.23.0 eval`
- `npx -y pnpm@12.23.0 mutate`: StrykerJS mutation testing of the pure modules, on the unit tests of their packages only (`vitest.mutation.config.ts`, D698; incremental; outputs in `.stryker-tmp/`, ignored). Survivors are triaged, not chased to 100 percent.
- The showcase site in `site/` is outside the workspace (D375): the commands above never reach it. In `site/`, run `npx -y pnpm@12.23.0 install --ignore-workspace --frozen-lockfile`, then `npm run build`, `npm run check:commands` (every command and prompt on its two pages against `docs/cli.md`, `docs/review.md` and the skill) and `npm run check:build` (after the build). The `site` workflow runs the same on a pull request that touches `site/`, and then the Action on the built site (`site/smokejumper.config.yaml`, gate on); `pages` deploys it from `main`.

## Commits
Conventional messages, one logical change each, named files staged (never `git add -A`). No attribution trailer: no `Generated with ...` line and no agent `Co-Authored-By:` line. Never push to `main`.
