# smokejumper `feat/v0.1` — Comprehensive First-Principles Review (Gemini 4 Neon High)

- **Date:** 2026-12-05
- **Reviewer model:** Gemini 4 Neon High
- **Branch reviewed:** `feat/v0.1` (126 commits ahead of `main`, 385 files changed, +37,168 lines)
- **Verification run in this session:**
  - `npx -y pnpm@12.23.0 typecheck`: **PASS** (0 errors)
  - `npx -y pnpm@12.23.0 exec vitest run --project unit`: **PASS** (52/52 test files, 900/900 tests, 14.30 s)
  - Browser tests & `eval`: **not executed** in this session because another session's `chrome-headless-shell` process was active (`pgrep -fl chrome-headless-shell` returned live PIDs; respected the single-browser rule).

---

## 1. Executive Summary

`smokejumper` has a sharp, differentiated thesis (`docs/PLAN.md`): **deterministic code checks gate CI, checked-in Markdown specs serve as human-reviewed memory, an impact map narrows PR runs while failing open, and an optional LLM is confined to cache misses, draft authoring, and advisory judgments.**

The implementation on `feat/v0.1` is unusually disciplined for a v0.1 codebase:
- Clean, acyclic 7-package monorepo enforced by `test/boundaries.test.ts` (`checks` cannot import `ai`; `core` imports none of `checks`/`ai`/`impact`/`report`).
- Thoughtful false-positive engineering across all 7 checks, grounded in a planted-bug/planted-trap Next.js fixture (`fixtures/buggy-shop`).
- Strong AI safety fundamentals: closed zod-validated action/assertion vocabularies, content-hashed `BEGIN/END UNTRUSTED PAGE CONTENT` delimiters, concurrency-safe budget reservations (`Budget.reserve`), and canonical atomic action-cache writes.
- Solid security hygiene in the GitHub Action (`env:`-only input passing enforced by `test/action.test.ts`, token redaction, markdown autolink/mention defanging).

However, a first-principles audit of every feature against `docs/PLAN.md`, real-world web apps, and the actual source code uncovered **15 concrete bugs/correctness defects**, **significant real-world adoption gaps** (especially preview-deploy protection headers, separate API origins, site-wide template finding noise, and HTML report usability), **7 security hardening issues**, and **6 stale/broken documentation spots**.

---

## 2. Plan vs. Implementation: Feature-by-Feature Scorecard

| Feature Area | `docs/PLAN.md` Intent | Current State on `feat/v0.1` | Verdict |
| --- | --- | --- | --- |
| **Zero-config crawl (`crawl`)** | Same-origin crawl with code checks, no specs required | Implemented (`packages/core/src/run.ts`, `packages/cli/src/commands/crawl.ts`); reads specs if present, BFS rounds, trailing slashes preserved | Strong, with minor edge cases (excluded start URL silent pass, no progress output) |
| **Code checks (7 plugins)** | `overflow`, `duplicate-requests`, `console`, `failed-requests`, `a11y`, `broken-links`, `vitals` | All 7 implemented in `packages/checks/src/*` with must-trigger and must-not fixtures | Strong core, but real bugs in `a11y` cap-before-suppression, `vitals` `inpMs` always `null`, cross-origin API blind spot, and concurrency burst |
| **Specs & Config (`@smokejumper/spec`)** | Markdown + YAML frontmatter validated with zod; per-route suppressions with reasons; TS config | Implemented in `packages/spec/src/*` with line-accurate `SpecError`, blanket rejection, `.ts`/`.mts` support | Solid; gaps in `model.baseURL` validation, empty `reason: ""`, missing `extraHTTPHeaders`, flat-only specs dir |
| **Runner, Auth, Baseline (`@smokejumper/core`)** | Multi-viewport passes, named `storageState` auth, baseline mode, evidence (crop, trace, requests, spec line) | Implemented in `packages/core/src/*`; 2-pass architecture (page + flow) | **Critical bug:** judge never runs when `flows` is empty; nav timeout can silently pass; auth never expires/refreshes |
| **AI: Flows & Action Cache (`@smokejumper/ai`)** | Plain-English steps -> cached Playwright actions, heal on miss, assertions never heal | Implemented with rule-first parser (`rules.ts`), canonical JSON cache (`cache.ts`), retry-once flow executor | Strong architecture; 5 s polling penalty on natural-language steps, double initial navigation, shared context across flows, click origin-escape gap |
| **AI: Planner (`plan` + new-route drafts)** | Draft specs from URL without overwriting human edits; auto-draft new routes on PRs | Implemented (`plan.ts`, `drafts.ts`, `draft-spec.ts`) | **Multiple bugs:** `plan` breaks `report latest`, ignores sub-path `baseURL`, fires unbounded parallel LLM calls, lacks auth support; PR comments drop draft text |
| **AI: Advisory Judge & Budget** | Judge checks purpose + invariants (advisory); hard USD/time budgets; `llm.jsonl` logging | Implemented (`judge.ts`, `budget.ts`, `model-client.ts`, `llm-log.ts`) | Clean budget reservations & logging; unreachable for flowless specs; screenshots captured before budget check |
| **Impact Map (`@smokejumper/impact`)** | Git diff -> TS import graph -> routes -> specs; fail open; Next.js App Router + generic | Implemented (`impact.ts`, `graph.ts`, `adapters.ts`, `routes.ts`, `git.ts`) | One of the strongest subsystems; minor monorepo & ignore-list friction (`baseline.json`, `.devin/`, linter/test configs) |
| **Reports (`@smokejumper/report`)** | JSON (v1 schema), HTML, JUnit XML, upserted PR Markdown comment | Implemented (`json.ts`, `html.ts`, `junit.ts`, `markdown.ts`, `github.ts`) | `comment.ts` drops `draftTexts`; `github.ts` marker match is spoofable; `html.ts` lacks thumbnails/filters/drafts/`expect.proposed` |
| **CLI (`smokejumper`)** | `init`, `crawl`, `plan`, `impact`, `run`, `baseline`, `report` (+ `comment`), exit codes 0/1/2/3 | All 8 commands implemented; bundled via `tsup` | `baseline` lacks `--base-url`/`--dev-server`/`--merge`; `init` workflow hangs on `npm start &`; no progress feedback |
| **GitHub Action (`action/`)** | Restore cache, wait for preview URL, run `--changed`, upload artifacts, upsert PR comment | Composite action (`action/action.yml`) + bash-level tests | Hardcodes `.smokejumper/cache`; no Chromium cache; uploads entire `runs-dir/` (including sensitive traces/logs); `origin/` double-prefix footgun |
| **Claude Code Skill (`skills/`)** | Trigger on UI QA, run `impact` + `run --changed`, fix gating findings, never weaken specs | `skills/smokejumper/SKILL.md` + `.claude-plugin/plugin.json` + automated test | Good guardrails; hardcoded `.smokejumper/runs/`, wastes tokens printing `--json` to stdout, misses dev-server cleanup |
| **Eval & Fixture (`fixtures/buggy-shop`)** | Planted bugs & traps, 100% recall / 0 FP gate, 0 model calls | Implemented (`scripts/eval.ts`, `scripts/eval-score.ts`) | Judge bug never auto-scored; `run` and `crawl` race on `latest.txt` in `eval.ts` |

---

## 3. Concrete Bugs & Correctness Defects

Every item below was verified directly in the source files on `feat/v0.1`.

### 3.1 High Severity

1. **Advisory judge never runs on specs that have `invariants` but no `flows`**
   - **Where:** `packages/core/src/run.ts:190-197`, `packages/core/src/flow-pass.ts:136`
   - **Cause:** `executeRun` constructs `flowJobs` with `.filter((t) => t.spec.frontmatter.flows.length > 0)`. Because `runFlowPass` is the only place `input.judge.judge(...)` is invoked, any spec that defines `invariants` (e.g., content/layout/business-logic invariants on a read-only page like `/pricing` or `/products/[id]`) with `flows: []` is silently skipped by the judge. This contradicts `docs/ai.md:30` and `docs/report-schema.md:27`.
   - **Fix:** Include specs where `t.spec.frontmatter.flows.length > 0 || (deps.judge !== undefined && t.spec.frontmatter.invariants.length > 0)` (and don't gate the job on `deps.flows` when only `deps.judge` is needed).

2. **`smokejumper comment` omits new-route draft spec text from GitHub PR comments**
   - **Where:** `packages/cli/src/commands/comment.ts:82`, `packages/cli/src/commands/shared.ts:241`, `packages/report/src/markdown.ts:235-244`
   - **Cause:** `shared.ts` passes `{ draftTexts }` when rendering `summary.md`, so `summary.md` contains the collapsed `<details><pre>...</pre></details>` draft spec. However, `comment.ts` re-renders Markdown from `report.json` with `renderMarkdown(report, runUrl === undefined ? {} : { runUrl })` — never loading `report.drafts[].file` from `dirname(reportPath)`. As a result, `markdown.ts:243` posts `"Adopt it: copy it into smokejumper/specs/..."` without rendering the draft spec text it refers to as "it".
   - **Fix:** In `comment.ts`, for each entry in `report.drafts ?? []`, safely resolve `draft.file` under `dirname(file)` (verifying no path traversal outside the run directory), read it if present, and pass `draftTexts` to `renderMarkdown`.

3. **`smokejumper plan` breaks `smokejumper report` (exit 2 on `latest`)**
   - **Where:** `packages/cli/src/commands/plan.ts:107`, `packages/core/src/run-dir.ts:12`, `packages/cli/src/commands/report.ts:48-56`
   - **Cause:** When a model is available, `plan` calls `createRunDir(...)` solely to get a directory for `llm.jsonl`. `createRunDir` unconditionally overwrites `<runsDir>/latest.txt` with the new run id. Because `plan` never writes `report.html`, the next `smokejumper report` (which defaults to `latest`) reads `latest.txt`, checks `recent.includes(id)` (which filters for `report.html`), and fails with exit 2 (`error: unknown run "<plan-run-id>"`).
   - **Fix:** Give `createRunDir` an option `{ updateLatest?: boolean }` (default `true`, `false` for `plan`), and/or have `report.ts` fall back to `recent[0]` when `latest.txt` points to a non-report directory.

4. **Navigation timeouts can silently pass CI (exit 0)**
   - **Where:** `packages/core/src/page-pass.ts:159-165`, `packages/core/src/flow-pass.ts:100-105`
   - **Cause:** When `page.goto` throws (for example, a 30 s `TimeoutError` against a hung SSR route), `runPagePass` only pushes a warning, skips `collect()`, and runs `evaluate()`. Unlike `ERR_CONNECTION_REFUSED`, a Playwright `TimeoutError` does not necessarily emit Chromium's `requestfailed` event before rejecting. With zero findings emitted, `smokejumper run` returns exit 0 (`PASS`) on a page that completely failed to load.
   - **Fix:** Record a high-severity gating finding (e.g., under `failed-requests` with `resourceType: 'document'` and `failure: 'navigation-timeout'`, or a dedicated navigation error) whenever `navigated === false` and no document failure was already captured by `failed-requests`.

5. **`a11y` slices to 10 nodes per rule *before* applying suppressions**
   - **Where:** `packages/checks/src/a11y.ts:113-114`
   - **Cause:** `for (const node of rule.nodes.slice(0, MAX_NODES_PER_RULE))` truncates the list before inspecting `node.suppressedIdx`. If a page has 12 violations for a rule and the first 10 are suppressed in the spec (e.g., a legacy component), the 2 brand-new unsuppressed violations at positions 11–12 are silently dropped and never gate.
   - **Fix:** Partition or sort unsuppressed nodes before suppressed nodes (or apply the cap to unsuppressed findings first, then include suppressed findings separately).

### 3.2 Medium Severity

6. **`smokejumper plan` strips sub-path prefixes from `baseURL`**
   - **Where:** `packages/cli/src/commands/plan.ts:30-35,115,117`
   - **Cause:** `plan` uses `new URL('/', baseURL)` and `new URL(routeArg, baseURL)` instead of `resolveSpecUrl(baseURL, ...)` (D120). Against `baseURL: 'https://host/app'`, `plan /checkout` navigates to `https://host/checkout` instead of `https://host/app/checkout`, and `plan --all` crawls `https://host/`.
   - **Fix:** Use `resolveSpecUrl` consistently in `plan.ts`, and preserve the base path boundary in `crawlAll`.

7. **`smokejumper plan --all` fires unbounded parallel LLM calls**
   - **Where:** `packages/cli/src/commands/plan.ts:129-143`, `packages/cli/src/commands/drafts.ts:26-44`
   - **Cause:** `crawlAll` carefully limits browser visits to `CONCURRENCY = 4`, but drafting calls `Promise.all(fresh.map(... draftSpec(...)))` across up to 50 pages simultaneously. This triggers provider HTTP 429 rate limits and causes budget reservations to reject later pages unnecessarily when earlier calls are still in flight. (`drafts.ts` also visits and drafts all new concrete routes without a concurrency bound.)
   - **Fix:** Run `draftSpec` (and `drafts.ts` visits) through a small concurrency pool (e.g., 3–4).

8. **`run --changed` with 0 affected specs + new routes skips reachability check, drops warnings/budget, and launches Chromium twice**
   - **Where:** `packages/cli/src/commands/shared.ts:164-165,198,204-218`
   - **Cause:**
     - When a PR only adds a new page (`targets.length === 0`, `newRoutes.length > 0`), `nothingToRun` is `true`, so `checkReachable(args.reachableURL)` is skipped before `draftNewRoutes` launches Chromium and fails silently to skeleton drafts.
     - `made.warnings` and `draftClient?.budget.exhausted` are never merged into `outcome.warnings` / `outcome.budgetExhausted` when `ai` is `null`.
     - When both `targets.length > 0` and concrete `newRoutes.length > 0`, `shared.ts` closes the first browser at line 198 and immediately launches a second Chromium at line 207.
   - **Fix:** Reuse the same browser instance within `buildRunReport`, run `checkReachable` whenever `targets.length > 0 || hasConcreteNewRoutes`, and merge `draftClient` warnings and `budget.exhausted`.

9. **`init`'s generated GitHub Actions workflow hangs on `npm start &`**
   - **Where:** `packages/cli/src/init/templates.ts:65`, `action/README.md:27`
   - **Cause:** `- run: npm run build && (npm start &)` leaves stdout/stderr file descriptors open on the backgrounded server process. GitHub Actions' runner waits for open stdio pipes to close before finishing a `run:` step, causing the workflow step to hang until job timeout.
   - **Fix:** Redirect stdio in the template and docs: `npm run build && nohup npm start >/tmp/app.log 2>&1 &`.

10. **`flow-pass` loads the spec URL twice before Flow 1**
    - **Where:** `packages/core/src/flow-pass.ts:101`, `packages/ai/src/flow-executor.ts:392`
    - **Cause:** `runFlowPass` loads `url` and runs `networkidle` + `settleMs`, then `flowExecutor.run` immediately calls `page.goto(startUrl)` again on attempt 1. Because listener checks (`console`, `failed-requests`, `duplicate-requests`) are attached before the first `goto`, Flow 1 incurs an extra full page load and can double-count initial load errors.
    - **Fix:** Either let `flow-pass` skip its initial `goto` when `flows.length > 0` (and load only when `flows.length === 0 && judge`), or skip the `goto` on Flow 1 attempt 1.

11. **Invalid `model.baseURL` bypasses `ConfigError` and crashes with an unhandled `TypeError`**
    - **Where:** `packages/spec/src/config.ts:111`, `packages/cli/src/commands/shared.ts:99,112`
    - **Cause:** `model.baseURL` is validated only as `z.string().min(1)`, not as an `http(s)` URL like `baseURL`. A typo like `'localhost:11434/v1'` passes config validation and crashes `new URL(config.model.baseURL)` inside `shared.ts` as `error: unexpected failure: Invalid URL`.
    - **Fix:** Reuse the same `http(s)` URL refinement from `baseURL` on `model.baseURL` in `ConfigSchema`.

### 3.3 Low Severity

12. **Multi-viewport `overflow` message contradicts `viewports[]`** (`packages/checks/src/overflow.ts:185`, `packages/core/src/report-builder.ts:55-56`): Merged finding with `viewports: [375, 768, 1440]` prints `"Page scrolls sideways at 375px: ..."`. Drop the hardcoded width from `message` (the report already carries `viewports`).
13. **Empty/whitespace `reason` bypasses suppression warning** (`packages/spec/src/parse.ts:217`): Change `if (s.reason === undefined)` to `if (s.reason === undefined || s.reason.trim() === '')`.
14. **Crawl with an excluded `startURL` exits 0 with 0 pages** (`packages/core/src/run.ts:221,246-248`): Throw `InfraError` when `isStart && matchesPathGlobs(...)` instead of returning `null`.
15. **JUnit XML drops time-skipped flow passes** (`packages/report/src/junit.ts:98`): Emit `<skipped/>` testcases for `p.kind === 'flows' && p.skipped === 'time'`.
16. **Merged finding evidence can come from a suppressed raw** (`packages/core/src/report-builder.ts:37,57`): Pick the first *non-suppressed* raw (if any) as the representative for `evidence`, `message`, `selector`, and `details`, so a trace/crop screenshot from an unsuppressed viewport isn't hidden by a suppressed one.
17. **Eval script race on `latest.txt`** (`scripts/eval.ts:163`): `run` and `crawl` execute in parallel in the same `fixtureDir`, racing on `fixtures/buggy-shop/.smokejumper/runs/latest.txt`. Give each mode a distinct temp `runsDir` or serialize `latest.txt` writes atomically.

---

## 4. First-Principles Improvements by Feature

### 4.1 Code Checks (`@smokejumper/checks`)

1. **First-class support for separate API origins (`apiOrigins` / `failed-requests`)**
   - **Problem:** `failed-requests.ts:79-82,99-102` ignores all cross-origin `fetch`/`xhr` responses. Modern web apps frequently serve the frontend from `app.example.com` (or `preview-123.vercel.app`) while calling `api.example.com` or `*.supabase.co`. Right now, a 500 from the app's own backend API on another subdomain is **silently ignored**.
   - **Recommendation:** Add `apiOrigins?: string[]` (or glob/origin patterns) to `SmokejumperConfig` so users can opt their backend origins into `failed-requests` (and optionally `duplicate-requests`), while keeping third-party analytics ignored by default.

2. **Site-wide / template finding grouping & configurable check noise controls (Resolves P11 & P12)**
   - **Problem:** Tuning on `books.toscrape` produced 650 findings across 60 pages — mostly the same header/footer contrast and WCAG 2.2 `target-size` defect repeated on every route (`docs/decisions-pending.md` P11, P12). A wall of 650 findings causes immediate alert fatigue, directly violating `docs/PLAN.md`'s #1 risk mitigation ("A tool that cries wolf gets switched off within a week").
   - **Recommendation:**
     - Keep per-route fingerprints in `report.json` (for precise baselining and diff-scoped CI), OR add a `groupKey = sha256(source, normalizedTarget)` field so `report.html` and `summary.md` collapse identical template findings across routes into `"color-contrast on footer a.nav (seen on 20 routes)"`.
     - Make axe rule tags and check gating configurable in `smokejumper.config.ts` (e.g., `checks: { a11y: { tags: [...], gatingImpacts: ['critical', 'serious'] } }`), and consider making `wcag22aa` `target-size` report-only by default until teams opt in.

3. **Bound total concurrent link probes & handle 429/403 gracefully**
   - **Problem:** `plan.concurrency` (up to 8) × `broken-links` `CONCURRENCY` (6) = up to **48 concurrent HTTP probes** (`packages/checks/src/broken-links.ts:6`), on top of active Chromium page loads. Small preview servers and rate-limited staging apps will answer `429 Too Many Requests` or drop connections, creating flaky gating failures.
   - **Recommendation:** Place a shared concurrency semaphore inside `createLinkStatusCache` (e.g., max 8–12 in-flight probes run-wide), and add backoff/retry on `429` (respecting `Retry-After`) or treat `429` as a warning rather than a broken link. Also consider documenting or configuring `403` handling (WAF/RBAC links).

4. **`overflow` performance, RTL/left-edge blind spot, and `html` suppression**
   - **Problem:**
     - `packages/checks/src/overflow.ts:34-57,118-129` calls `getComputedStyle(el)` uncached inside multiple nested ancestor loops (`O(N × depth)` per scan × 2 scans per page). Caching `Map<Element, CSSStyleDeclaration>` inside `scan()` will cut DOM inspection latency dramatically on real React/Next.js apps.
     - Line 78 checks only `r.right <= vw + 1`; RTL layouts or negative-margin elements overflowing past the left edge (`r.left < -1` when `scrollWidth > clientWidth`) are missed.
     - Line 115 checks `r.right > limit + 1` for text clipping, similarly assuming LTR; check `r.left < leftLimit - 1` for RTL elements (`getComputedStyle(el).direction === 'rtl'`).

5. **`duplicate-requests` false positives & GraphQL fingerprint collisions**
   - **Problem:**
     - `isPolling` (`packages/checks/src/duplicate-requests.ts:44`) requires `times.length >= 3`, but a page pass settles in ~1 s (`networkidle` + 500 ms). A legitimate 500–999 ms heartbeat/poller fires twice within 1 s, fails `times.length >= 3`, and triggers a false positive.
     - Line 139 prints `last - first` across the entire group even when two earlier/later requests were 5 s apart, producing confusing messages like `"requested 3 times within 5050 ms"`. Report the minimum offending gap instead.
     - Line 140 uses `target: "${g.method} ${path}"` without `bodyHash`, so two distinct duplicated `POST /api/graphql` operations collide to one fingerprint. Include a short body-hash suffix when `method` is `POST`/`PUT`/`PATCH` and a body is present.

6. **Allow suppressing CORS and scoping cross-origin script/style failures**
   - **Problem:** `failed-requests.ts:136` explicitly bypasses `allow` patterns for CORS findings, violating the plan principle *"Every check can be suppressed per route with a reason."* And cross-origin script/style failures (`line 64`) can't be scoped by host in `allow` because `parseRequestPattern` requires a leading `/`.
   - **Recommendation:** Allow optional origin/host prefix in request patterns (e.g., `GET https://cdn.example.com/widget.js 404` or `CORS https://api.example.com/**`).

7. **Make `vitals` `inpMs` real and add optional thresholds**
   - **Problem:** `vitals` (`packages/checks/src/vitals.ts:68`) has `listener: false`, so it never attaches during `flow-pass`, guaranteeing `inpMs === null` on every single run.
   - **Recommendation:** Attach `vitals` in `flow-pass` as well (or expose `metrics` on flow passes) so interactive flows populate `inpMs` and post-interaction `cls`. In v0.2, add optional `vitals` budget thresholds in config.

8. **Shadow DOM / iframe support in `a11y` suppressions and element crops**
   - **Where:** `packages/checks/src/a11y.ts:45-64`, `packages/core/src/page-pass.ts:95`
   - **Improvement:** Handle axe nested targets (`string[]` for shadow roots / iframes) using Playwright's piercing locator syntax (`>>`) for crops and recursive `shadowRoot.querySelector` for suppression matching.

---

### 4.2 Specs, Config, Auth & Runner (`@smokejumper/spec`, `@smokejumper/core`)

1. **Preview-deploy protection headers (`extraHTTPHeaders`) — Critical for real-world adoption**
   - **Problem:** `docs/PLAN.md` centers on preview URLs (Vercel, Netlify, Cloudflare Pages). Almost every production team protects preview deploys with Vercel Deployment Protection (`x-vercel-protection-bypass`), Cloudflare Access (`CF-Access-Client-Id` / `CF-Access-Client-Secret`), or Basic Auth. Today, smokejumper has **zero support** for custom HTTP headers in `SmokejumperConfig`, `checkReachable`, `APIRequestContext`, `BrowserContext`, `visit()`, or `action/action.yml`.
   - **Recommendation:** Add `extraHTTPHeaders?: Record<string, string>` (or `headers`) to `SmokejumperConfig` (with values sourced from `process.env`, never logged in `report.json` or `requests/*.json`), pass them to `fetch` in `checkReachable`, `pwRequest.newContext`, `browser.newContext`, and expose a secret-friendly input in `action/action.yml`.

2. **Auth state lifecycle & staleness handling**
   - **Problem:** `packages/core/src/auth.ts:25` blindly reuses `.auth/user.json` if it exists. Locally, session cookies expire overnight, causing confusing 401/redirect failures on the next run with no CLI way to force re-login.
   - **Recommendation:**
     - Add `--refresh-auth` to `run` / `crawl` / `plan` / `baseline` (or a `smokejumper auth [name]` subcommand).
     - Inspect saved cookie `expires` timestamps in `.auth/<name>.json` and automatically re-run `setup` (with a debug/info note) when all session cookies are expired.
     - Tighten file permissions to `0o600` (`chmod`) when writing storage state files.

3. **Per-spec `waitFor` / settle controls (eliminates 5 s `networkidle` stalls)**
   - **Problem:** As `docs/DECISIONS.md` D89 already observed on `buggy-shop`'s `/blog`, pages with polling, SSE, WebSockets, analytics beacons, or Next.js prefetch retries **never reach `networkidle`**, burning 5 s per viewport (15 s per route) and emitting noisy warnings.
   - **Recommendation:** Support optional `waitUntil` (`networkidle` | `load` | `domcontentloaded`), `waitForSelector`, and `settleMs` in config and spec frontmatter.

4. **Consistent `ConfigError` formatting for `auth.<name>` & cleaner `serializeSpec`**
   - **Where:** `packages/spec/src/config.ts:108`, `packages/spec/src/serialize.ts:18-30`
   - **Improvements:**
     - Validate unknown keys inside `auth.<name>` in the same pre-zod pass as `NESTED_KEYS` / `model.pricing` so it lists `accepted keys: storageState, setup`.
     - In `serializeSpec`, omit empty optional keys (`sources: []`, `flows: []`, `invariants: []`, `checks: {}`) so drafted specs are clean, idiomatic, and easy for humans to read and edit.
     - Support nested folders under `smokejumper/specs/` (e.g., `smokejumper/specs/dashboard/billing.md`) for large apps, and consider optional route-colocated specs (P5).

---

### 4.3 AI Layer: Flows, Action Cache, Planner & Judge (`@smokejumper/ai`)

1. **Resolve the Judge vs. Flow state tension cleanly**
   - **Where:** `packages/core/src/flow-pass.ts:136-154`
   - **Problem:** Commit `100679d` (D135) reloads `startUrl` after flows finish so the judge sees `/checkout` as loaded rather than `/checkout/confirmation`. While that fixed `buggy-shop`, it introduces two real-world bugs:
     1. In any stateful app where a flow mutates backend data (e.g., `place-order` empties the cart), reloading `/checkout` shows an *empty cart*, breaking page invariants!
     2. Invariants intended to verify post-flow state can never be judged.
   - **Recommendation:** Run the judge on the spec's loaded page **before** mutating flows run (or in the page pass / fresh read-only pass at widest viewport), and allow optional `invariants` on individual flows (or `when: load | after-flows`) when post-flow judgment is desired.

2. **Eliminate the 5-second rule-polling tax on uncached natural-language steps**
   - **Where:** `packages/ai/src/flow-executor.ts:147-155,237-249`
   - **Problem:** When a step matches a rule regex (e.g., `"Fill shipping address with fixture data"` matches `FILL_WITH` with field `"shipping address"`), `firstResolvable` polls for the full `resolveMs = 5000 ms` even though the page is already settled and no element named `"shipping address"` will ever appear. That wastes 5 full seconds per step before calling the resolver.
   - **Recommendation:** On a settled page, probe rule alternatives with a short timeout (e.g., 500 ms) when a model client is available, reserving the full 5 s wait for cached actions (or when `--no-model` is active).

3. **Isolate multiple flows within the same spec**
   - **Where:** `packages/core/src/flow-pass.ts:123-135`
   - **Problem:** All flows in a spec share one `BrowserContext`. LocalStorage, sessionStorage, cookies, and in-memory state mutated by Flow 1 leak into Flow 2, creating order-dependent flakiness.
   - **Recommendation:** Give each flow its own fresh `BrowserContext` (reusing `storageState`), or clear storage between flows.

4. **Strengthen flow assertions and planner prompt alignment**
   - **Where:** `packages/ai/src/flow-executor.ts:157-176`, `packages/ai/src/prompts/planner.ts`
   - **Improvements:**
     - Support query strings in `url` assertions (`pathname + search`, not just `pathname`).
     - For `text` assertions (`flow-executor.ts:171`), check whether *any* matching visible element contains `a.contains` (or use `locator.filter({ hasText: a.contains })`) instead of only `.first()`.
     - Add negative assertions (`not-visible`) and `disabled`/`enabled` state assertions so invariants like *"Place order button is disabled until the form is valid"* (from `docs/PLAN.md`'s own checkout example!) can be tested deterministically without a model.
     - Tighten the planner system prompt (`prompts/planner.ts:31-35`) to explicitly forbid `Expect ...` steps inside `flows[].steps` (addressing the D136 Ollama finding where `qwen3.6` emitted `Expect heading "About" is visible` as a step).
     - In `judge.ts:27-30`, check `!opts.client.budget.exhausted` before capturing and writing `screenshots/<specId>-judge.png` so budget-exhausted runs don't write orphaned PNGs.
     - On flow retry attempt 2 (`flow-executor.ts:388-402`), avoid re-calling the model blindly if attempt 1 already failed with a model-generated action — pass the error context or cap retries for model-resolved steps.

5. **Support auth in `plan` and add action-cache hygiene**
   - **Where:** `packages/cli/src/commands/plan.ts`, `packages/ai/src/cache.ts`
   - **Improvements:**
     - Allow `smokejumper plan --auth <name>` (and/or try matching spec auth) so teams can draft specs for authenticated routes (`/account`, `/dashboard`, `/checkout`).
     - Add `smokejumper cache prune` (or warn on unused entries during `run`) so `.smokejumper/cache/<spec>.json` doesn't accumulate dead hashes as specs evolve over months.

---

### 4.4 Impact Map (`@smokejumper/impact`)

The impact map is exceptionally solid. Focused improvements:
1. **Expand `BUILT_IN_IGNORE`** (`packages/impact/src/impact.ts:12-29`): Add `.devin/**`, `.changeset/**`, `vitest.config.*`, `jest.config.*`, `playwright.config.*`, `eslint.config.*`, `.eslintrc*`, `.prettierrc*`, `biome.json`, `knip.json`, and `stryker.config.*` so routine tooling/test-config edits don't escalate to the full suite.
2. **Classify `baseline.file` and `auth.*.setup` under smokejumper's own files** (`packages/impact/src/impact.ts:299-311`): Currently editing `smokejumper/baseline.json` escalates as an `unmapped` warning instead of either being ignored (or explicitly escalating with a clear reason).
3. **Monorepo workspace package resolution**: In Turborepo/pnpm workspaces (`apps/web` importing `@acme/ui` from `../../packages/ui`), `graph.ts` treats workspace packages as external (`inNodeModules`) and `impact.ts` escalates *any* change outside `projectRoot` — even changes in an unrelated `apps/mobile` or `services/worker`. Supporting workspace path resolution or a configurable `monorepoPackages` / `watchRoots` list would make `impact` genuinely diff-aware in monorepos.
4. **Additional framework adapters**: Implement `nextjs-pages`, `remix`, `react-router`, and add `vite` / `astro` / `sveltekit` adapters in v0.2 so `framework` isn't effectively binary (`nextjs-app` vs `generic`).
5. **CSS module `@import` tracing**: Follow `@import` inside `*.module.{css,scss,sass,less}` files so shared SCSS module mixins/partials map cleanly instead of escalating as unmapped.

---

### 4.5 Reports & PR Comment UX (`@smokejumper/report`)

1. **Upgrade `report.html` from a raw dump to an actionable triage UI** (`packages/report/src/html.ts`):
   - **Inline screenshot thumbnails** (with lazy `<img loading="lazy">` and click-to-expand `<details>` or CSS-only lightbox) instead of bare `<a href="...">screenshot</a>` text links.
   - **Interactive filtering/grouping** (progressive enhancement with tiny inline vanilla JS, still working 100% without JS per D74): filter by status (`gating`, `new`, `baseline`, `suppressed`), check type, route, and viewport; toggle "Group across routes" for template defects.
   - **Render missing report sections**: `report.newRoutes`, `report.drafts`, and `flow.expect.proposed` (D34 requires human review of proposed assertion replacements, yet neither `report.html` nor `summary.md` displays `proposed`!).
   - **Fix `$costUsd` formatting**: Use `s.costUsd.toFixed(4)` instead of raw float (`html.ts:63`).
   - **Add dark mode** (`@media (prefers-color-scheme: dark)`) and a **ready-to-paste suppression YAML snippet** for each finding (`details` collapsible) so developers can suppress legitimate exceptions with zero guesswork.
   - **Human-readable Web Vitals**: Format `lcpMs`, `cls`, `inpMs`, `ttfbMs` with units and Google Core Web Vitals Good/Needs-Improvement/Poor cues.
2. **Surface `flow.expect.proposed` in `summary.md`** (`packages/report/src/markdown.ts:105-126`): Show proposed assertion JSON inside a collapsed `<details>` block when a cached expectation fails.
3. **Add SARIF 2.1.0 output (`report.sarif`)**: Allows direct upload to GitHub Code Scanning so a11y, console, and link findings appear natively in the PR Checks & Security UI.
4. **Retry transient GitHub API errors** (`packages/report/src/github.ts:112-149`): Retry `429` / `502` / `503` / `504` once or twice with bounded backoff so transient GitHub blips don't silently skip PR comments.

---

### 4.6 CLI (`packages/cli`)

1. **Progress feedback during runs**: On a 50-page crawl or 15-spec multi-viewport run (30 s – 3 min), stderr prints **nothing** until the very end. Add TTY-aware progress updates on stderr (suppressed by `--quiet` and non-TTY/CI or simplified to one line per completed route) so users know smokejumper isn't hung.
2. **Fix `baseline` ergonomics** (`packages/cli/src/commands/baseline.ts`):
   - Add `--base-url`, `--dev-server`, `--viewports`, `--max-pages`, and `--json` flags (already supported by `prepareRun` / `prepareCrawl`, just not wired on the command!).
   - Add `--merge` (or default to merging per-route when `--spec` is passed!): currently `smokejumper baseline --spec checkout` **wipes out the baseline entries of every other route in the app**.
3. **Add `smokejumper install-browser` (or wrap pinned Playwright)**: Eliminates the #1 onboarding footgun documented in `README.md:45` and `action/README.md:98` where `npx playwright install chromium` installs the wrong Chromium revision under pnpm/Yarn or projects with another Playwright version.
4. **Operational CLI overrides**: Add `--only <checks>` / `--skip <checks>`, `--concurrency <n>`, `--timeout <minutes>`, and `--refresh-auth` on `run` and `crawl` for fast local iteration.
5. **Cross-platform `report` opener** (`packages/cli/src/io.ts:14-18`): Add `win32` support (`cmd /c start "" <file>` or `explorer`) and a `smokejumper report --list` view of recent runs.
6. **Improve `init` auth template** (`packages/cli/src/init/templates.ts:37-40`): Throw a clear error if `SMOKEJUMPER_USER_EMAIL` / `SMOKEJUMPER_USER_PASSWORD` are unset rather than silently submitting empty credentials.

---

### 4.7 GitHub Action (`action/action.yml`)

1. **Add `cache-dir` input**: `specs-dir` and `runs-dir` were added in commit `8be0209`, but `.smokejumper/cache` remains hardcoded at lines 88, 89, 170, and 180.
2. **Cache Chromium binaries**: Add `actions/cache@v4` for `~/.cache/ms-playwright` keyed on runner OS + Playwright version (saving 30–90 s and ~150 MB download on every PR run).
3. **Upload only the current run directory, not all of `runs-dir/`**: Line 189 uploads `${{ inputs.working-directory }}/${{ inputs.runs-dir }}/`. On persistent/self-hosted runners, this uploads every historical run ever stored there. Target `${{ inputs.working-directory }}/${{ inputs.runs-dir }}/${{ steps.run.outputs.run-id }}` when `run-id` is set.
4. **Resilient `base-ref` handling**: Line 137 unconditionally builds `--base "origin/$SJ_BASE_REF"`. If a caller passes `origin/main` or a commit SHA, git fails and escalates to all specs. Check if `$SJ_BASE_REF` already resolves via `git rev-parse --verify` before prepending `origin/`.
5. **Prevent accidental npm downloads in CI**: Use local `./node_modules/.bin/smokejumper` (or `npx --no-install smokejumper`) with a clear error if dependencies weren't installed, instead of letting `npx` download from npm.
6. **Expose useful inputs and action `outputs:`**: Add `dev-server`, `spec`, `extra-headers` (or `preview-bypass-secret`), `upload-traces` (for security-sensitive repos), and declare `outputs:` (`exit-code`, `run-id`, `report`) on `action.yml` so downstream workflow steps can consume them.

---

### 4.8 Claude Code Skill & Plugin (`skills/smokejumper/SKILL.md`)

1. **Stop dumping `--json` to stdout when reading `report.json` from disk**: Step 4 runs `npx smokejumper run --changed --base <base> --dev-server --json` (filling the agent's context window with the entire JSON report), and Step 5 immediately reads `report.json` from disk with `jq`. Drop `--json` from Step 4 (stderr already prints the verdict + exact `report.html` path, whose sibling is `report.json`).
2. **Don't hardcode `.smokejumper/runs/`**: Step 5 and the trace snippet assume the default `runsDir`. Instruct the agent to derive the run directory from the `report: <path>/report.html` line printed on stderr.
3. **Lifecycle hygiene**: Tell the agent to check for existing `chrome-headless-shell` processes, stop any background dev server it started in Step 3 when finished, and know how to handle stale `.auth/*.json` files.

---

### 4.9 Eval Harness & Testing (`fixtures/buggy-shop`, `scripts/eval.ts`)

1. **Automate judge evaluation**: Currently `scripts/eval.ts:186` prints `not scored: the shipping-total judge bug (needs a model)`. Add an optional `--with-model` mode (or deterministic HTTP replay cassette) so judge accuracy and prompt regressions can be tracked over time as envisioned in `docs/PLAN.md:262`.
2. **Add regression tests for every bug found in Section 3** (especially: flowless spec with invariants judged; `comment` with `drafts/`; `plan` followed by `report latest`; `plan` with sub-path `baseURL`; `a11y` with >10 suppressed + unsuppressed nodes; navigation timeout gating; `github.ts` comment author check).

---

## 5. Security Audit

| Severity | Issue | Location | Risk & Recommended Fix |
| --- | --- | --- | --- |
| **High** | **PR comment marker hijacking / DoS on public repos** | `packages/report/src/github.ts:102-105` | `findMarkerComment` returns the first PR comment containing `<!-- smokejumper:report -->` regardless of author. Any external user on a public repo can post that HTML comment; `upsertPrComment` then attempts `PATCH` on the attacker's comment, failing with HTTP 403 and permanently blocking smokejumper PR comments. **Fix:** Filter for comments authored by a bot (`comment.user?.type === 'Bot'`), ideally matching the authenticated actor (or fall back to creating a new comment if `PATCH` returns 403/404). |
| **High** | **Sensitive session data uploaded in CI artifacts (`traces/*.zip`, `requests/*.json`, `llm.jsonl`)** | `action/action.yml:183-192`, `packages/core/src/page-pass.ts`, `packages/ai/src/llm-log.ts` | Playwright traces contain full `Authorization` headers, `Cookie` / `Set-Cookie` headers, and response bodies; `requests/*.json` keeps raw query strings (e.g., `?token=...`); `llm.jsonl` stores full ARIA snapshots of authenticated pages (PII). On public repos (or repos with broad read access), uploaded GitHub Actions artifacts expose live test-account sessions and data. **Fix:** (1) Scrub sensitive query parameters (`token`, `key`, `secret`, `sig`, `code`, `auth`) in `requestLog`; (2) Add `upload-traces` and `upload-llm-log` inputs (default `false` or explicitly opt-in for public repos) in `action.yml`; (3) Document redaction clearly. |
| **Medium** | **SSRF / open-redirect following in link probes** | `packages/core/src/link-status.ts:14`, `packages/core/src/run.ts:222,233` | `APIRequestContext.fetch` follows up to 5 redirects before `admit()` verifies `new URL(final).origin === origin`. An open redirect on the app under test (`<a href="/redirect?to=http://169.254.169.254/...">` or internal CI network host) will be fetched by the runner. **Fix:** Set `maxRedirects: 0` in `link-status.ts` and manually follow redirects hop-by-hop up to 5 times, aborting immediately if any `Location` header resolves to a different origin. |
| **Medium** | **Cross-origin navigation escape via `click` during flows** | `packages/ai/src/flow-executor.ts:103-110,127` | `goto` enforces `landed === base.origin`, but `click` (and `press` Enter) never checks the resulting origin after navigation. If a mutated or prompt-injected page redirects a healed click to an external origin, subsequent flow steps (including `fill`) and judge screenshots execute on that external site. **Fix:** Assert `new URL(page.url()).origin === base.origin` after every action (or in `settle()`). |
| **Medium** | **`pull_request_target` RCE risk via dynamic `import()` of config and auth scripts** | `packages/spec/src/config.ts:210`, `packages/core/src/auth.ts:33`, `docs/action.md`, `action/README.md` | `loadConfig` and `auth.setup.ts` execute arbitrary code from the repository. That is expected on `pull_request` (untrusted fork PRs have no secrets), but catastrophic if a user wires smokejumper to `pull_request_target` with fork head checkout. **Fix:** Add an explicit security warning in `docs/action.md` and `action/README.md` forbidding `pull_request_target` with untrusted PR code. |
| **Low** | **World-readable `.auth/*.json` session files** | `packages/core/src/auth.ts:42-44` | Storage state files containing session cookies and localStorage tokens are written with default umask (`0o644`). **Fix:** `chmod(partial, 0o600)` before `rename`. |
| **Low** | **Blanket selector bypass & per-event regex compilation** | `packages/spec/src/patterns.ts:8,65-79` | `isBlanketSelector` only checks exact `*`, `html`, `body`, `:root` (`body *`, `div, *` pass); `matchesTextPattern` compiles `new RegExp(...)` on every call. **Fix:** Reject selectors containing standalone `*` or root-descendant wildcards; precompile console regexes once in `ConsoleSession` constructor. |
| **Low** | **Credentials in `baseURL` / `model.baseURL` not redacted & unpinned Action dependencies** | `packages/core/src/report-builder.ts`, `packages/ai/src/openai-provider.ts`, `action/action.yml` | Strip `username:password@` from URLs before recording in reports/logs/errors. Pin `actions/cache/restore`, `actions/cache/save`, and `actions/upload-artifact` in `action/action.yml` to full commit SHAs with version comments. |

---

## 6. Documentation Drift & Contradictions

The codebase evolved rapidly in the final commits, leaving stale statements in user-facing docs:

1. **`docs/specs.md:23,24,50`** — Still states that `flows` and `invariants` are *"Parsed and validated, not run yet"* / *"not judged yet"* / *"neither is run on this branch"*, directly contradicting line 52 and the actual implementation.
2. **`docs/config.md:29,49,59`** — Line 29 states *"changed-only runs, which `run` does not support yet"*; lines 49 & 59 list `framework` and `cache.dir` as used only by `impact` (omitting `run`).
3. **`docs/impact.md:100-107`** — A `## New routes get drafts` heading and paragraph were spliced into the middle of `### 6. Deleted files`'s bullet list (splitting bullets 1 and 2–4 across sections), and line 104 claims PR comments include collapsed draft blocks (currently broken by `comment.ts`).
4. **`docs/cli.md:10,108`** — Line 10 shows a stale `accepted options for run:` example missing `--no-model`, `--no-judge`, `--changed`, `--base`, `--head`; line 108 claims the crawler strips trailing slashes (reverted in commit `6968585` / D128).
5. **`docs/checks.md:118`** — States `broken-links` reports all status codes >= 400, omitting that `401` is intentionally skipped (commit `6968585` / D128).
6. **`packages/spec/src/url.ts:1-7`** — JSDoc says both *"An absolute URL is returned as it is"* and *"The origin is always baseURL's"*, which is contradictory; enforce same-origin or clarify the contract.

---

## 7. Prioritized Action Plan

### P0 — Fix Before Merging `feat/v0.1` / Publishing `0.1.0`
1. Run the judge on specs that have `invariants` with zero `flows` (`packages/core/src/run.ts`).
2. Pass `draftTexts` from `<runDir>/drafts/` in `smokejumper comment` (`packages/cli/src/commands/comment.ts`).
3. Stop `smokejumper plan` from overwriting `latest.txt` (`packages/cli/src/commands/plan.ts`, `packages/core/src/run-dir.ts`).
4. Make `page.goto` timeouts emit a gating failure instead of passing silently (`packages/core/src/page-pass.ts`).
5. Prioritize unsuppressed nodes before applying the 10-node cap in `a11y` (`packages/checks/src/a11y.ts`).
6. Fix `plan` sub-path `baseURL` resolution (`resolveSpecUrl`) and bound `plan`/`drafts` LLM concurrency.
7. Fix `init` workflow template (`nohup npm start >/tmp/app.log 2>&1 &`).
8. Fix `shared.ts` `nothingToRun` + `newRoutes` reachability/warnings/budget/single-browser reuse.
9. Validate `model.baseURL` as an `http(s)` URL in `ConfigSchema`.
10. Security P0s: check bot author in `upsertPrComment`; block cross-origin redirects in `link-status.ts`; check post-click origin in `flow-executor.ts`; set `0o600` on `.auth/*.json`; warn against `pull_request_target`.
11. Fix all 6 stale doc spots (`specs.md`, `config.md`, `impact.md`, `cli.md`, `checks.md`, `url.ts`).
12. Resolve owner decisions P1–P3 (`docs/decisions-pending.md`) before npm publish.

### P1 — High-Leverage Adoption & UX Improvements (v0.1.x)
1. Add `extraHTTPHeaders` support in config + `action/action.yml` (unlocks Vercel/Netlify/Cloudflare protected preview deploys).
2. Add `apiOrigins` config for `failed-requests` (unlocks separate frontend/API origin architectures).
3. Upgrade `report.html`: inline screenshot thumbnails, client-side filtering/route grouping (P11), dark mode, `newRoutes`/`drafts`/`expect.proposed`, rounded `$costUsd`, copyable suppression snippets.
4. Add `--base-url`, `--dev-server`, `--viewports`, `--max-pages`, and `--merge` to `smokejumper baseline`.
5. Add `--refresh-auth` + cookie-expiry detection in `createAuthStates`.
6. Add TTY progress output on stderr, `smokejumper install-browser`, and global link-probe concurrency cap.
7. Improve `action/action.yml`: add `cache-dir`, cache `~/.cache/ms-playwright`, upload only `$run_id` dir, add `upload-traces` toggle, resilient `base-ref`, declare `outputs:`.
8. Run judge before mutating flows (or support `when`), shorten rule-miss polling when a model is configured, isolate BrowserContexts per flow, and cache `getComputedStyle` in `overflow.ts`.
9. Refine `skills/smokejumper/SKILL.md` (drop redundant `--json`, avoid hardcoded `.smokejumper/runs/`, add dev-server cleanup).

### P2 — Strategic v0.2+ Roadmap
1. Implement `nextjs-pages`, `remix`, `react-router`, `vite`, and `astro` impact-map adapters, plus monorepo workspace-package graph resolution.
2. Emit SARIF 2.1.0 (`report.sarif`) for native GitHub Code Scanning PR annotations.
3. Capture real `inpMs` during flow passes and add configurable Web Vitals thresholds.
4. Add `smokejumper cache prune`, negative/state flow assertions (`not-visible`, `disabled`), and optional Playwright `.spec.ts` flow export.
5. Add automated judge scoring (with replay cassette / `--with-model`) to `scripts/eval.ts` to measure false-positive rate before considering judge promotion.
