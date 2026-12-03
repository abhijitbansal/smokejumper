# smokejumper: rules for every agent session

smokejumper is a QA agent for web apps (CLI, GitHub Action, Claude Code skill). It crawls or spec-runs an app, gates on code checks, uses a model only for cache misses and advisory judgments, and selects specs from the diff. Product spec: `docs/PLAN.md`. Design and interfaces: `docs/superpowers/specs/2026-12-03-smokejumper-v0.1-design.md`. Plan: `docs/superpowers/plans/2026-12-03-smokejumper-v0.1.md`. Every judgment call is in `docs/DECISIONS.md` (binding; read it first).

## Package graph (D14)
- `@smokejumper/spec` (spec parser, config) <- `core` (runner, findings, report schema) <- `checks`.
- `ai` and `report` depend on `core`; `impact` depends only on `spec`.
- `smokejumper` (packages/cli) depends on all six libraries and is the only built package. `fixtures/buggy-shop` depends on `smokejumper` only.
- **`checks` never imports `ai`.** `core` imports none of checks, ai, impact, report. `test/boundaries.test.ts` fails on any edge outside this graph and on an undeclared workspace import.
- Libraries export TypeScript source (`"exports": "./src/index.ts"`) and have no build.

## Rules
- The report schema is versioned (`schemaVersion: 1`). Any change to it needs a migration note in `docs/report-schema.md`.
- Every check ships with a fixture page that triggers it and one that must not.
- Never weaken a planted-trap expectation to make a test pass; fix the check.
- No network in unit tests: `vitest.setup.ts` blocks `fetch` to any non-loopback host, and test browser contexts abort non-loopback requests.
- One browser at a time: browser tests connect to one browser server from vitest `globalSetup`; check `pgrep -fl chrome-headless-shell` before a browser run.
- Agent-facing CLI: unknown flags, commands and config keys are errors that list the accepted ones (exit 2). No prompts.
- Exact dependency versions (D6); a new dependency needs a DECISIONS.md entry first. Install scripts stay off (D41).
- TDD: a failing test first, seen failing, then the code.

## Commands
Run every command as `npx -y pnpm@12.23.0 <cmd>`; corepack cannot run pnpm 12 (D43). Root scripts never call `pnpm` by name (D42).
- `npx -y pnpm@12.23.0 install`
- `npx -y pnpm@12.23.0 typecheck`
- `npx -y pnpm@12.23.0 test`
- `npx -y pnpm@12.23.0 build`
- `npx -y pnpm@12.23.0 eval`

## Commits
Conventional messages, one logical change each, named files staged (never `git add -A`). Every commit message ends with:

```
Generated with [Devin](https://devin.ai)

Co-Authored-By: Devin <158243242+devin-ai-integration[bot]@users.noreply.github.com>
```
Never push to `main`.
