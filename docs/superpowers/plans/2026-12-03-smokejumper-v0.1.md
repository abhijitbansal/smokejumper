> Historical record of the v0.1 design and plan; where the code differs, docs/DECISIONS.md explains why.

# smokejumper v0.1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build smokejumper v0.1 per `docs/PLAN.md` milestones M0 to M7: a CLI, GitHub Action and Claude Code skill that crawls or spec-runs a web app, gates on code checks, uses a model only for cache misses and advisory judgments, and selects specs from the diff.

**Architecture:** pnpm monorepo with six private libraries that export TypeScript source and one built CLI (`smokejumper`) that bundles them. The core runner takes checks, a flow executor and a judge by injection, so `core` and `checks` never depend on `ai`.

**Tech Stack:** TypeScript 6.0.3 strict, Node >= 22.18, pnpm 12.23.0 via corepack, Playwright 1.64.1 (Chromium), axe-core, zod 4, yaml, picomatch, commander, openai SDK, vitest 5, tsup 9, changesets; fixture on Next.js 16 + React 19.

**Spec:** `docs/superpowers/specs/2026-12-03-smokejumper-v0.1-design.md` (interfaces, rules, fixture table). Product spec: `docs/PLAN.md`. Decisions: `docs/DECISIONS.md`.

## Global Constraints

- Every rule under "Global constraints" in the design doc applies to every task.
- Exact versions only, from DECISIONS.md D6. A new dependency needs a new DECISIONS.md entry first.
- `corepack pnpm …` with `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`.
- TDD: a failing test first, seen failing, then the code.
- Commits: conventional (`feat:`, `test:`, `chore:` …), one logical change each, named files staged (never `git add -A`), trailer exactly:
  ```
  Generated with [Devin](https://devin.ai)

  Co-Authored-By: Devin <158243242+devin-ai-integration[bot]@users.noreply.github.com>
  ```
- Never push. Never touch `main`.
- Browser runs: `pgrep -fl chrome-headless-shell` before a browser test run. Browser tests connect to the one browser server launched in vitest `globalSetup`; never launch a browser per test.

## Review Focus

1. **Pages that never go network-idle** (polling, websockets, analytics beacons): the page pass must continue after the bounded 5 s wait with a warning, not hang or fail. Test in Task 1.6 (a page that fetches every 200 ms).
2. **Crawl through redirects**: a same-origin redirect (for example `/account` to `/login`) is tested at its final URL and counted once. A cross-origin redirect (SSO) is not followed and is reported as a warning. Test in Task 1.6.
3. **Spec files written on other machines**: a CRLF line ending, a UTF-8 BOM, or a tab in YAML must give a clear error with a line number, or parse, never crash. Test in Task 0.2.
4. **Huge pages**: overflow examines at most 5000 elements, axe has a 15 s timeout, and the page pass carries on past either with a warning. Test in Task 1.2 (a 20,000-element page finishes and reports the cap).
5. **Git edge cases**: an unknown base, a shallow history, file names with spaces or non-ASCII characters (parse `-z` output), and renames all fail open with a reason, never return "nothing affected". Test in Task 5.1.

---

## Lanes

- **Lane A (main line, `feat/v0.1`)**: M0, M1, M2, Task 3.2, M4, Task 5.4, M6, M7.
- **Lane B (worker `wt/impact`)**: Tasks 5.1 to 5.3, starting after M0 lands.
- **Lane C (worker `wt/ai-core`)**: Task 3.1, starting after M0 lands.

Lanes B and C never launch a browser and never edit files outside their package (plus its test fixtures). They add no dependencies.

---

## M0: Scaffold

### Task 0.1: Workspace, guardrails, package skeletons

**Files:** `package.json`, `pnpm-workspace.yaml` (`packages/*`, `fixtures/*`), `tsconfig.base.json`, `vitest.config.ts`, `vitest.setup.ts`, `test/boundaries.test.ts`, `test/network-guard.test.ts`, `.gitignore`, `LICENSE` (Apache-2.0 full text), `AGENTS.md`, `CLAUDE.md` (`@AGENTS.md`), `README.md` (stub), `.changeset/config.json`, `.github/workflows/ci.yml`, `packages/*/package.json|tsconfig.json|src/index.ts`.

**Interfaces:** Produces the root scripts `build`, `typecheck`, `test`, `eval`, `fixture:build`, `fixture:start`; every library `exports` `./src/index.ts`; dependencies exactly as below.

| package | dependencies |
| --- | --- |
| `@smokejumper/spec` | zod, yaml, picomatch (+ dev @types/picomatch) |
| `@smokejumper/core` | spec, zod, playwright |
| `@smokejumper/checks` | core, spec, axe-core, playwright |
| `@smokejumper/ai` | core, spec, zod, openai, playwright |
| `@smokejumper/impact` | spec, typescript, picomatch |
| `@smokejumper/report` | core |
| `smokejumper` (cli) | workspace libs as devDependencies; commander, playwright, axe-core, zod, yaml, picomatch, openai, typescript as dependencies; dev tsup |
| root (dev) | typescript, vitest, @types/node, @changesets/cli |
| `buggy-shop` | next, react, react-dom; dev typescript, @types/react, @types/react-dom, @types/node, smokejumper (`workspace:*`) |

AGENTS.md contents: what the repo is, the package graph (D14) and "checks never import ai", the report schema rule, "every check ships with a fixture page that triggers it and one that must not", no network in unit tests, never weaken a planted trap, one browser at a time, the commands (`corepack pnpm install|typecheck|test|build|eval`), the commit trailer, and a pointer to DECISIONS.md.

- [ ] Write `test/network-guard.test.ts`: `fetch('https://example.com')` rejects with a message naming the host; `fetch` to a loopback server started in the test succeeds. See it fail (no setup yet), then add `vitest.setup.ts`.
- [ ] Write `test/boundaries.test.ts` around an exported pure `checkBoundaries(packages: {name, deps: string[], imports: string[]}[])` (in `test/boundaries.ts`) with the allowed edges from D14. Tests: the real workspace passes; a synthetic `@smokejumper/checks` importing `@smokejumper/ai` fails naming both; an import of an undeclared workspace package fails. The real-workspace test collects imports by scanning `packages/*/src/**/*.ts` for `from '@smokejumper/…'` and `import('@smokejumper/…')`.
- [ ] `.github/workflows/ci.yml`: `on: { pull_request: {}, push: { branches: [main] } }`; Node 24; corepack; install; `npx playwright install --with-deps chromium`; typecheck; test; build; eval.
- [ ] Verify: `corepack pnpm install` (no lockfile churn beyond the new lock), `corepack pnpm typecheck`, `corepack pnpm test`. All green.
- [ ] Commit `chore: scaffold pnpm workspace and guardrails`.

### Task 0.2: Spec and config package

**Files:** `packages/spec/src/{schema,parse,load,serialize,routes,patterns,config,errors,index}.ts`, `packages/spec/test/*.test.ts`, `packages/spec/test/fixtures/*`.

**Interfaces:** Produces everything under `@smokejumper/spec` in the design doc.

- [ ] Tests first, then implement until green:
  - `parseSpec accepts the PLAN.md example`: the frontmatter block from PLAN.md "Page spec format" copied verbatim into `test/fixtures/plan-example.md` parses; `status` is `approved`; `checks.overflow.ignore[0].pattern` is `.order-summary-table`; `body.trim()` equals the notes line; one warning per suppression without a reason (3).
  - `lines map keys to file lines`: in the PLAN.md example, `lines.route === 2`, `lines['flows.0.steps.2'] === 15`, `lines['invariants.1'] === 19`, `lines['checks.console.ignore.0'] === 23`.
  - `rejects unknown keys and lists accepted ones`: `checks: { overflw: {} }` throws a `SpecError` whose message contains `overflw` and `overflow, duplicate-requests, console, failed-requests, a11y, broken-links`, and whose `line` is the key's line.
  - `rejects blanket suppressions`: `*`, `body`, `GET /**`, `/.*/` each throw with the D28 reason.
  - `dynamic route needs url`: `route: /products/[id]` without `url` throws.
  - `duplicate flow ids throw`; `status defaults to draft`; `CRLF, BOM and tab input` (Review Focus 3): CRLF and BOM parse with the same lines; a tab indentation error reports a line.
  - `serializeSpec round-trips`: `parseSpec(serializeSpec(fm, body))` deep-equals `fm`.
  - `routeMatches`: `/products/[id]` vs `/products/42` true, vs `/products/42/reviews` false; `/docs/[...slug]` vs `/docs/a/b` true; `/[[...slug]]` vs `/` true.
  - `specFileName`: `/` → `index.md`, `/products/[id]` → `products-id.md`, a collision → `products-id-2.md`.
  - `parseRequestPattern` and `matchesRequestPattern`: `GET /api/orders 401` matches a GET `http://x/api/orders?u=1` with 401 and not one with 500; `/api/cart/*` matches `/api/cart/poll`.
  - `matchesTextPattern`: `/ResizeObserver loop/` regex; `/abc/i` flags; plain substring.
  - `resolveConfig`: defaults (viewports `[375,768,1440]`, budget 0.5 and 10, maxPages 50, concurrency 4); `framework: 'nextjs-pages'` is accepted with a warning; `framework: 'nextjs'` throws listing the five accepted values; unknown top-level key throws listing the accepted keys.
  - `loadConfig finds and resolves a config`: in a temp dir, `smokejumper.config.ts`, `.mjs` and `.js` each load (inside vitest); no config returns null; `explicitFile` that does not exist throws `ConfigError`. Node's own type stripping (outside vitest's transform) is proven by the CLI child-process test in Task 1.8.
- [ ] Verify `corepack pnpm vitest run packages/spec`, then `corepack pnpm typecheck`.
- [ ] Commit `feat(spec): spec parser, zod schema and config loader`.

### Task 0.3: Core types, report schema, fingerprints

**Files:** `packages/core/src/{types,findings,report-schema,index}.ts`, `packages/core/test/findings.test.ts`, `docs/report-schema.md`.

- [ ] Tests first: `normalizeTarget` strips the origin, replaces `[0-9a-f]{8,}` path segments and CSS-module hashes (`card_title__a1B2c` → `card_title`), replaces digit runs in messages with `N` and query values with `*`; `fingerprint` is stable for equal inputs, differs by route, ignores viewport (no viewport input); `ReportSchema` accepts a minimal valid report and rejects `schemaVersion: 2`.
- [ ] `docs/report-schema.md`: field list for schema v1 plus an empty "Migration notes" section.
- [ ] Commit `feat(core): finding fingerprints and versioned report schema`.

### Task 0.4: Fixture app skeleton

**Files:** `fixtures/buggy-shop/{package.json,next.config.ts,tsconfig.json,app/**,lib/**,public/**,smokejumper.config.ts}`.

- [ ] Every route from the design doc's fixture table exists with clean, accessible content (lang, landmarks, one h1, labelled controls, sufficient contrast), no bugs yet. API routes: `/api/products`, `/api/cart`, `/api/cart/poll`, `/api/orders` (401 without the `session` cookie), `/api/me` (401 without it). `/login` sets `session=test-user` and redirects to `/account`; `/account` redirects to `/login` without the cookie.
- [ ] `smokejumper.config.ts`: `baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3100'`, `framework: 'nextjs-app'`, `auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } }`.
- [ ] Verify: `corepack pnpm --filter buggy-shop build`, start on 3100 in the background, `curl -sf http://localhost:3100/` and `/products` return 200, stop the server.
- [ ] Commit `feat(fixture): buggy-shop skeleton`.

**M0 done when:** `corepack pnpm test` green, the PLAN.md sample spec validates, the fixture builds and serves.

---

## M1: Crawl, code checks, JSON and HTML report

### Task 1.1: Browser test harness and check fixture pages (before any check)

**Files:** `test/browser-server.ts` (vitest globalSetup: `chromium.launchServer()`, `provide('wsEndpoint')`), `packages/core/test/helpers/{static-server,browser}.ts` (a loopback http server serving a directory plus scripted routes: status codes, delays, JSON, cookies; `connectBrowser()`), `packages/checks/test/fixtures/pages/<check>/{trigger-*.html,clean-*.html}`.

- [ ] Pages per check: overflow (clipped name at 375, sideways table; must-not: ellipsis, line-clamp, sr-only, carousel, pre scroll, scroll container, hidden overflow on body); console (console.error, throw, unhandled rejection; must-not: ResizeObserver loop, failed-resource line, extension-sourced error); failed-requests (404 image, 500 fetch, failed script, CORS; must-not: allowed 401, aborted request, favicon 404 non-gating); duplicate-requests (double fetch; must-not: polling at 300 ms, prefetch link + fetch, retry after 503); a11y (unlabelled input, image without alt; must-not: clean form); broken-links (404 link, 500 link; must-not: mailto, tel, hash, logout excluded); vitals (any page reports `lcpMs`).
- [ ] A harness self-test: the static server serves a page and a scripted 404; a test context aborts a request to a non-loopback host.

### Task 1.2 to 1.5: The seven checks

**Files:** `packages/checks/src/{overflow,console,failed-requests,duplicate-requests,a11y,broken-links,vitals,css-path,index}.ts`, `packages/checks/test/*.browser.test.ts`, `packages/checks/test/duplicate-evaluator.test.ts`.

**Interfaces:** Consumes `CheckPlugin`, `CheckContext`, `RawFinding` from core and `Suppression`/pattern helpers from spec. Produces `defaultChecks` and one export per check, rules per the design doc.

- [ ] For each check, the browser test asserts the exact findings on its trigger pages (check id, severity, gating, target substring, selector) and zero findings on its clean pages, then the check is implemented. Use a tiny test runner helper that does what the page pass does (setup, goto, bounded network idle, settle, collect, evaluate) so checks are testable before Task 1.6.
- [ ] `findDuplicateRequests` unit tests on synthetic logs: two within 1000 ms → one finding; 1500 ms apart → none; polling every 300 ms ×5 → none; jittered polling within ±20% → none; prefetch header → none; retry after 503 → none; allow pattern → finding with `suppressedBy`.
- [ ] Overflow: re-check drops a transient overflow that disappears after 600 ms (page animates); the 20,000-element page completes and reports the 5000-element cap in `details` (Review Focus 4).
- [ ] Suppressions: one test per check that a spec entry marks the finding suppressed (present, `gating: false`).
- [ ] Commit per check or per pair (`feat(checks): overflow`, …).

### Task 1.6: Runner, crawl, link cache, auth

**Files:** `packages/core/src/{browser,viewport,page-pass,run,crawl,link-status,auth,artifacts,aria,report-builder,baseline,index}.ts`, tests `packages/core/test/*.browser.test.ts` and `report-builder.test.ts`.

**Interfaces:** Produces `executeRun`, `createLinkStatusCache`, `createRunDir`, `captureAriaSnapshot`, `buildReport`, `exitCodeFor`, `readBaseline`, `writeBaseline`, AuthStates implementation `createAuthStates(config)`.

- [ ] Tests: run mode on two static pages × two viewports gives four `PageResult`s, evidence files exist (screenshot, request log; trace only for the page with a finding); crawl from an index page reaches linked pages, never enqueues a 404 link or a `/logout` link, respects `maxPages`, follows a same-origin redirect once and warns on a cross-origin redirect (Review Focus 2); a never-idle page finishes with a warning (Review Focus 1); concurrency 2 runs faster than 1 on four slow pages; auth: a storage-state cookie reaches the page; a missing state file runs the setup script (a temp `.ts` exporting `async ({ page, baseURL }) => …`).
- [ ] `buildReport` unit tests: same fingerprint at 375 and 1440 merges into one finding with `viewports: [375, 1440]`; draft spec finding never gates; suppressed finding never gates; `exitCodeFor` follows D20.
- [ ] Commit `feat(core): page pass, crawl and run orchestration`.

### Task 1.7: JSON and HTML renderers

**Files:** `packages/report/src/{json,html,escape,index}.ts`, tests.

- [ ] Tests: `renderJson` output parses with `ReportSchema`; `renderHtml` escapes a finding message `<script>alert(1)</script>` and an attribute-breaking selector, has no `http` resource references, lists every finding, links screenshots relatively; a browser test runs the a11y check on a rendered report and gets zero serious or critical violations.
- [ ] Commit `feat(report): json and html renderers`.

### Task 1.8: CLI skeleton, `crawl` and `run` (checks only)

**Files:** `packages/cli/src/{bin,program,index,io,run-dir}.ts`, `packages/cli/src/commands/{crawl,run}.ts`, `packages/cli/tsup.config.ts`, tests `packages/cli/test/*.test.ts`.

- [ ] Tests against the built `dist/cli.js` in a child process: `--bogus` exits 2 and lists accepted flags; unknown command exits 2 and lists commands; `crawl <static url>` writes `report.json` and `report.html` under `.smokejumper/runs/<id>/`, `latest.txt` names it, exit 1 with a gating finding and 0 without; `run` with no config exits 2 naming `smokejumper init`; `run --spec 'nomatch*'` exits 2 listing spec ids; a `.ts` config loads through Node (no vitest transform).
- [ ] Commit `feat(cli): crawl and run commands`.

### Task 1.9: Planted bugs, traps, manifest, specs, eval

**Files:** `fixtures/buggy-shop/app/**` (bugs and traps per the table), `fixtures/buggy-shop/manifest.json`, `fixtures/buggy-shop/smokejumper/specs/*.md` (approved, one per route), `fixtures/buggy-shop/smokejumper/auth.setup.ts`, `scripts/eval.ts`, `scripts/eval-score.ts` (pure scorer) with `test/eval-score.test.ts`.

- [ ] Scorer tests first: a finding matching a bug item counts toward recall; a finding matching a trap item is a false positive; an unmatched finding is a false positive; an item outside the mode is not counted; `requiresModel` items are skipped with no model; gate fails on recall < 100% or FP > 0 (guardrail proof).
- [ ] Planted items in the app; the only spec suppression is the 401 allow on `orders.md`.
- [ ] `pnpm eval`: build CLI, build fixture, start on `FIXTURE_PORT` (3100), wait for 200, `run` (all specs) and `crawl http://localhost:3100/`, score both, print a table (mode, recall, FPs, wall time, model calls), stop the server, exit 0 only on the gate.
- [ ] Verify `corepack pnpm eval`: recall 100%, FP 0 in crawl mode and in run mode (flow-only items are counted from M4 on).
- [ ] Commit `feat(fixture): planted bugs and traps with eval gate`.

**M1 done when:** `corepack pnpm eval` shows crawl finds every planted load-time bug with zero false positives.

---

## M2: Baseline, suppressions, JUnit, PR Markdown

### Task 2.1: Baseline

- [ ] Tests (browser, static server with a toggle): `baseline` writes `smokejumper/baseline.json` (sorted, stable) and exits 0; `run` afterwards exits 0 with the old findings marked `baseline`; turning on a new bug makes `run` exit 1 with only that finding `new`.
- [ ] `baseline` command (`--spec`, `--crawl <url>`). Commit `feat: baseline mode`.

### Task 2.2: JUnit, Markdown, `report` command

- [ ] Tests: JUnit has one testsuite per route, a failure per gating finding, skipped for skipped flows, survives `&<>"'` and a `\u0001` in messages; Markdown starts with `COMMENT_MARKER`, shows FAIL with gating findings and PASS without, escapes `|` and `<img>`, caps rows at 20 with "and N more", stays under 60000 chars for 5000 findings.
- [ ] CLI writes `junit.xml` and `summary.md` every run; `report latest --print` prints the html path; `report` with no TTY prints instead of opening.
- [ ] Commit `feat(report): junit and pr markdown`.

---

## M3: Planner

### Task 3.1 (Lane C): AI core without a browser

**Files:** `packages/ai/src/{provider,openai-provider,pricing,budget,llm-log,model-client,json,schemas,cache,rules,prompts/{planner,resolver,judge}.ts,index}.ts`, tests.

- [ ] Tests: `estimateInputTokens`; `priceFor` (known model, localhost → 0, unknown → $3/$15 with a warning, override wins); `Budget` refuses a call whose estimate would exceed `maxUsd`, flips to `time` after the deadline (injected clock); `createModelClient` with a fake provider: valid JSON in a ```json fence parses; invalid output retries once with the zod error in the second request, then returns `invalid`; a budget refusal makes no provider call and returns `budget`; every call appends one JSONL entry with images as `{ref, sha256, bytes}` and no base64; `createOpenAICompatibleProvider` against a loopback fake OpenAI server sends `model`, `max_tokens`, and an image as a `data:` URL, and maps usage; `ActionCache` save writes sorted keys, returns false when unchanged, round-trips; `cacheKey` stable; `ActionSchema` rejects `goto` to `https://evil.example/` and `wait` over 5000; `parseStepRule` and `parseExpectRule` table tests (each D33 phrasing, plus "Fill shipping address with fixture data" → null); prompt builders include "untrusted" and the schema description and truncate snapshots to the limit.
- [ ] Commit on `wt/ai-core`: `feat(ai): provider, budget, model client, cache and rule parsing`.

### Task 3.2: Planner and `plan`

- [ ] Tests (browser, static pages, scripted fake provider): `plan` drafts one valid `status: draft` spec per route without a spec; a page with an existing spec is skipped; editing a drafted spec then re-running `plan` leaves the edit intact; `--no-model` writes skeleton specs (purpose from the title, a `TODO` note, no flows) that validate; the planner prompt contains the aria snapshot and links.
- [ ] Commit `feat: planner and plan command`.

---

## M4: Flows, action cache, advisory judge

### Task 4.1: Flow executor

- [ ] Browser tests with a scripted fake provider on static pages (`flow.html`, `flow-renamed.html`): first run resolves by rules (0 calls) for plain steps and by the model for "Fill shipping address with fixture data" (1 call), and writes the cache; the second run makes 0 calls; the renamed-button variant heals in exactly 1 call, the step is `healed` and the cache entry has `healedFrom`; a failing cached assertion fails the flow, records `proposed`, and leaves the cache assertion unchanged; budget 0 gives `skipped-budget` and no calls; no client on a cache miss gives `skipped-no-model`; a step that fails once then passes on retry reports `attempts: 2`.
- [ ] Commit `feat(ai): flow executor with cached actions and healing`.

### Task 4.2: Flow pass, judge, wiring, fixture flows

- [ ] Core flow pass (design doc) and `createJudge` (one call per spec, verdict per invariant, advisory). CLI `run` wires the executor and judge (`--no-judge`, `--no-model`, `model.judge`).
- [ ] Tests: a failed flow on an approved spec gates (exit 1); on a draft spec it does not; judge output lands in `judgments` and never changes the exit code; `summary.modelCalls` and `costUsd` add up.
- [ ] Fixture: `place-order` and `apply-coupon` flows; generate `.smokejumper/cache/*.json` once with the scripted fake provider and commit it. `pnpm eval` run mode now counts the click-triggered rejection.
- [ ] Commit `feat: flow pass, advisory judge and fixture flows`.

**M4 done when:** second run of fixture flows makes 0 model calls; a renamed button heals in 1 call and is marked healed (Task 4.1 tests).

---

## M5: Impact map

### Task 5.1 (Lane B): Changed files

- [ ] Tests on temp git repos: committed change on a branch vs base; staged, unstaged and untracked files included by default and excluded with `workingTree: false`; a rename gives D old + A new; a file named `a b/ü.tsx` survives (`-z` parsing); an unknown base throws `GitError` (computeImpact turns it into an escalation).

### Task 5.2 (Lane B): Import graph

- [ ] Tests on `packages/impact/test/fixtures/next-app`: relative imports, a `@/` alias from tsconfig `paths`, `export * from`, a dynamic `import()`, a CSS module import, a JSON import, `require` in a `.js` file; `importersOf` is correct and external packages are absent.

### Task 5.3 (Lane B): Adapters and `computeImpact`, golden tests

- [ ] `nextjsAppAdapter.classify` tests: page, nested layout under a route group, root layout, `route.ts` as api, `opengraph-image.tsx` as metadata, `src/app` layout supported, `[id]` and `[...slug]` routes.
- [ ] Golden table `packages/impact/test/golden.test.ts`, each case a scripted commit on a temp copy of the fixture tree, expected `{ affected, escalated, rule? }`, at least 15 cases: edit one page; edit a component shared by two pages; edit a CSS module used by one component; edit global CSS; edit the root layout; edit a nested group layout; edit a util reached through the `@/` alias; edit a dynamically imported component; add an unmapped util (escalates, warning names it); edit package.json; edit the lockfile; edit `.env.example`; edit `middleware.ts`; edit a README (nothing affected, not escalated); edit a test file (nothing); edit a spec file (that spec); edit a cache file (that spec); edit an API route covered by a `sources` glob (that spec); edit an API route with no glob (escalates); delete a page (its spec); rename a component and update its importer (importer's pages); add a new page with no spec (`newRoutes`); uncommitted working-tree edit; unknown base (escalates `git-error`).
- [ ] Generic adapter: a source file matched by a `sources` glob selects that spec; an unmatched one escalates.
- [ ] Commits on `wt/impact`: `feat(impact): changed files`, `feat(impact): import graph`, `feat(impact): adapters and computeImpact with golden tests`.

### Task 5.4 (Lane A, after merging `wt/impact`): CLI `impact` and `run --changed`

- [ ] `smokejumper impact --base <ref> --json` prints the PLAN.md shape (`affected`, `reason`, `escalated`) plus the extra fields; table output otherwise. `run --changed --base <ref>` runs only affected specs, exits 0 fast when nothing is affected, puts `impact` and `newRoutes` in the report, and lists new routes in `summary.md`.
- [ ] A smaller golden set (5 cases) on a temp copy of `fixtures/buggy-shop`.
- [ ] Commit `feat(cli): impact command and changed-only runs`.

---

## M6: GitHub Action, `init`, Claude Code skill

### Task 6.1: PR comment upsert and `comment`

- [ ] Fake-fetch tests: no existing comment → POST; an existing comment with the marker on page 2 → PATCH that id; two calls in a row leave one comment (create then update); a 403 surfaces a clear error and exit 2; repo and PR read from `GITHUB_REPOSITORY` and a `GITHUB_EVENT_PATH` file.

### Task 6.2: `init`

- [ ] Tests in a temp dir: writes `smokejumper.config.ts` (framework detected as `nextjs-app` when `next` is a dependency and `app/` or `src/app/` exists, else `generic`), `smokejumper/specs/.gitkeep`, `smokejumper/auth.setup.ts`, `.github/workflows/smokejumper.yml` (checkout with `fetch-depth: 0`), appends `.smokejumper/runs/` and `.auth/` to `.gitignore` once; a second `init` overwrites nothing and lists what it skipped; the written config loads with `loadConfig`.

### Task 6.3: Action, skill, plugin, packaging

- [ ] `action/action.yml` composite: inputs `base-url` (required), `base-ref` (default `${{ github.base_ref }}`), `mode` (`changed`|`all`, default `changed`), `api-key`, `judge` (default `false`), `github-token` (default `${{ github.token }}`), `working-directory` (default `.`), `wait-timeout` (default `300`). Steps: restore `.smokejumper/cache` (actions/cache), wait for `base-url` to answer 2xx/3xx, install Chromium, run smokejumper and keep its exit code, upload the run dir (actions/upload-artifact), `smokejumper comment` on pull requests, exit with the saved code. Test: parse the YAML; every `inputs.X` referenced in steps is declared; `mode` values handled.
- [ ] `skills/smokejumper/SKILL.md` per PLAN.md (triggers, steps, rules) and `.claude-plugin/plugin.json`. The CLI build copies `skills/` into `packages/cli/skills/`; a test asserts the copy matches.
- [ ] `packages/cli/package.json` `files: ["dist", "skills"]`; `npm pack --dry-run` lists dist and skills and nothing from `src`.
- [ ] Commits `feat: github action`, `feat: init command`, `feat: claude code skill and plugin manifest`.

**M6 done when:** the upsert tests show one comment after repeated runs; following the skill's steps end to end against the fixture works (Lane A runs it and records the commands and output).

---

## M7: Docs, tuning, release prep

### Task 7.1: Docs and changesets

- [ ] `README.md` quickstart that works from zero (install, `npx playwright install chromium`, `init`, `crawl`, `run`); `docs/specs.md`, `docs/config.md`, `docs/checks.md` (each check's rules and false-positive rules), `docs/cli.md`, `docs/action.md`, `docs/report-schema.md`; a changeset for `smokejumper` 0.1.0.
- [ ] Commit `docs: v0.1 documentation`.

### Task 7.2: Tuning on real pages (lead-run, one browser)

- [ ] `crawl` two or three public test-practice sites with `--max-pages 20`; list every finding, sort true from false positives, fix each false positive in its check with a new must-not fixture page, and record the rate before and after in DECISIONS.md.

### Task 7.3: Final gate

- [ ] `corepack pnpm typecheck && corepack pnpm test && corepack pnpm build && corepack pnpm eval`, all green, with output recorded.
