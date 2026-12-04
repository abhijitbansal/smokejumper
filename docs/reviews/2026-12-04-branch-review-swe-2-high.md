# Branch review — feat/v0.1 (deep review)

**Date:** 2026-12-04 · **Reviewer:** SWE-2 High (Devin), orchestrating 8 read-only review agents plus first-hand verification
**Scope:** everything on `feat/v0.1` vs `main` (123 commits, ~37k lines): all seven packages, the GitHub Action, the Claude Code skill, the fixture/eval, the test suite, and the docs — compared against `docs/PLAN.md` (product spec), `docs/DECISIONS.md` (binding log), the design spec, and the implementation plan.

## Verified state (measured this session)

| Gate | Result |
| --- | --- |
| `typecheck` | clean (tsc --noEmit, whole workspace) |
| `test` | 72 files, **1081 tests pass**, 92.5 s |
| `eval` | **recall 100 % (7/7 run, 6/6 crawl), 0 false positives, 0 model calls**, 23 s wall |

## Verdict

The branch is **faithful to the plan and unusually disciplined**: every PLAN.md command, check, milestone artifact and guardrail exists; every departure is logged in DECISIONS.md; the security posture is genuinely good (closed action union + zod for model output, double origin-check on `goto`, hash-keyed untrusted-content blocks, key/token redaction, hardened git invocation). The eval gate it was designed around passes.

The problems are concentrated in three first-principles gaps relative to the product's own promise — *"a reliable pass/fail with evidence"*:

1. **The tool can silently not test things.** A navigation failure produces only a warning and exit 0; two verified impact-map bugs make `run --changed` silently run nothing or silently miss affected specs; `run --changed` never prints what the impact map decided or why it escalated. A QA gate whose misses are invisible is worse than a slow one — every fix below is about making "I couldn't test X" loud.
2. **The runner is mute.** Zero progress output during runs that legitimately take minutes.
3. **Real previews are unreachable.** No `extraHTTPHeaders`, `httpCredentials`, `ignoreHTTPSErrors` or proxy surface — Vercel Deployment Protection, basic-auth and self-signed previews (the primary CI use case) cannot be tested at all today.

Plan-conformance itself is essentially complete; only owner-blocked items remain (npm publish, real-app tuning, real-PR comment, judge gating — all in `docs/decisions-pending.md`).

---

## High-severity findings

### H1 — Untested pages pass silently (reliability)
A failed `page.goto` records `status: null`, pushes a warning, runs no checks, and produces **no finding** — the run can exit 0 (`packages/core/src/page-pass.ts:160-165`). A timeout surfaces as `net::ERR_ABORTED`, which failed-requests explicitly ignores, so nothing else catches it either. In `flow-pass.ts:109` a failed goto silently skips *every* flow on the spec. There is no navigation retry anywhere — the plan's risk table calls out preview cold starts ("retry a flow once"; the same logic should apply to the page pass).
**Fix:** one navigation retry, then emit a `page-unreachable` finding (high, gating on approved specs, non-suppressible or suppression-only-by-route). A page that was never exercised must not read as a pass.

### H2 — `run --changed` can silently test nothing (impact map)
Two verified misses (verified live on the built CLI by the impact reviewer):

- **Case-mismatched specifiers sever graph edges** (`packages/impact/src/graph.ts:151-155,180-190`). `ts.resolveModuleName` returns the specifier's casing; `importersOf` looks up the disk-cased path. On macOS, `import './header'` and `import './Header'` of the same file produce two graph nodes — a change selected only one route and silently missed the other, with no escalation. **Fix:** apply the existing `canonical` path function to both map keys and lookups.
- **`basePath` / i18n prefixes never match** (`packages/impact/src/adapters/nextjs-app.ts`, spec `routeMatches`). A spec route `/docs/about` (as crawled under a `basePath`) vs page route `/about` → `affected: []`, `newRoutes: ['/about']`, **zero warnings** → `run --changed` runs nothing and drafts a spurious "new route". **Fix:** strip `basePath`/`locale` prefixes when matching routes to specs, or make the planner write app-relative routes. Needs a DECISIONS entry.

Fail-open exists, but it only triggers on *detected* uncertainty — these are *undetected* misses, the worst failure mode for the feature.

### H3 — Zero progress output during runs (UX)
The `Logger` injected into `executeRun` is never called for progress — the only `log.*` call in the codebase is one `log.debug` (`packages/ai/src/flow-executor.ts:401`). Warnings are collected into the report, not streamed. A 50-page × 3-viewport crawl is minutes of silence; `--verbose` is nearly empty; CI logs show nothing between step start and verdict. **Fix:** emit per-page-pass lines (`route@width … N findings, Xs`) via the existing `Logger.info`, plus a summary on crawl rounds; stream warnings as they happen under `--verbose`.

### H4 — Protected previews can't be tested (missing feature)
No `extraHTTPHeaders`, `httpCredentials`, `ignoreHTTPSErrors`, or proxy setting exists anywhere in config or context creation (`browser.newContext` calls in `page-pass.ts:129`, `flow-pass.ts:68`). **Vercel Deployment Protection** (`x-vercel-protection-bypass`), basic-auth staging, and self-signed-cert previews — the most common CI targets — cannot be tested; the Action's wait step just times out. **Fix:** add config `headers: Record<string,string>` → `extraHTTPHeaders` on every context + the link-status `APIRequestContext`; `ignoreHTTPSErrors?: boolean`; document the Vercel bypass-secret pattern in `docs/action.md`.

### H5 — `plan` corrupts `report`'s latest pointer (verified end-to-end)
`plan` creates a run dir solely for `llm.jsonl` (`packages/cli/src/commands/plan.ts:107`); `createRunDir` unconditionally writes `latest.txt` (`packages/core/src/run-dir.ts:12`) pointing at a dir with no `report.html`. The next `smokejumper report` exits 2 with a misleading "unknown run" (`commands/report.ts:48-57`). The reviewer reproduced `init → plan → report` broken. **Fix:** parameterize `createRunDir` (no `latest.txt` for auxiliary dirs), or make `report` fall back to the most recent dir that has a report.

### H6 — `run --changed` never says what it decided (verified live)
`computeImpact` returns `escalations` and `warnings` (bad `--base`, unmapped files, git errors), but `run.ts:88-101` prints none of it — a wrong `--base` produced a `git-error` escalation that ran every spec with no visible reason. The impact is in the JSON report but invisible on the console. **Fix:** print affected spec ids, `newRoutes`, and every escalation reason before the run starts (respect `--quiet`).

### H7 — Noise at scale: one defect per route, cross-origin gating
- **Site-wide findings repeat per route** (owner question P11): 650 findings on 60 pages of books.toscrape, mostly template repeats. The PR comment caps at 20 rows, but the report and baseline still drown in duplicates. **Fix (v0.2):** group identical `(checkId, normalized target, rule)` findings across routes into one finding listing its routes — same fingerprint machinery, one level up.
- **`duplicate-requests` has no origin filter** (`packages/checks/src/duplicate-requests.ts:104-117`): any third-party fetch/XHR fired twice within 1 s gates (GTM/Intercom double-fires are unfixable by the user; `allow` path-globs can't even express an origin). Plan-conformant, but the top real-world FP risk. **Fix:** same-origin by default, `allow`/`config` opt-out.
- **Third-party exceptions gate high** (`console.ts:47-53`) with no origin attribution in the message — add the stack frame's origin to `details` and consider non-gating for cross-origin script sources.
- **`broken-links` has no cap/deadline**: ~200 links ≈ ceil(N/6)×10 s stall per viewport; 403/429 (WAF/rate-limit) reported as "broken" though the page exists — treat 403/429 as `uncertain` (non-gating), add `maxLinks` bound.
- **Non-aria carousels get `clip:` findings** (`overflow.ts:59,113`) — only `aria-roledescription=carousel` is exempt; Slick/Swiper tracks without it flag. Consider a class/role heuristic or document the suppression recipe.

---

## Medium-severity findings

### Correctness
1. **Flow retry replays mutating steps in the same context** (`flow-executor.ts:388-402`): retry re-navigates and replays cached steps — "add item then check out" runs the add twice; the retry can fail from the duplicate state. Document the idempotency requirement, skip the retry after a mutating step, or snapshot/reset.
2. **Cross-origin failed-request targets collapse to one fingerprint** — verified: `normalizeTarget` strips `scheme://host` (`packages/core/src/findings.ts:11`), so `GET https://cdn1/x` and `GET https://cdn2/x` (D124 targets carry the full URL) merge; a suppressed/baselined host hides another host's failure. Fix: keep the host for cross-origin targets.
3. **Merged-finding fields are nondeterministic**: raws push in pool completion order, sorted only by viewport (`report-builder.ts:25-37`) — the winning `url`/`message`/`evidence`/`selector` can differ run to run, breaking reproducibility and baseline diffs. Sort deterministically before picking firsts.
4. **Duplicate `route` across specs undetected** (`load.ts`, `run.ts:64-70`): identical page keys → concurrent evidence writes clobber (D104's fix keys by *job*, not spec), and a draft spec sharing an approved spec's route can hide its gating finding via fingerprint merge. Reject duplicate routes at `loadSpecs`.
5. **`specForPath` returns the filename-first match, not the most specific** (`run.ts:33-37`): `/[...slug]` can shadow `/products/[id]` for a crawled path — inconsistent with the impact side's specificity ranking. Rank by the same ordering.
6. **Duplicate viewport widths never deduped** (schema.ts, config.ts): `viewports: [375, 375]` creates two identical jobs sharing page keys.
7. **Pool abandons workers on first error** (`run.ts:170-176`): sibling rejections become unhandled rejections that can crash Node during cleanup.
8. **Any `executeRun` throw loses the whole run's output** — no `report.json`/html/junit on a mid-run crash (disk-full `ActionCache.save`, browser disconnect). Wrap to still emit a partial report marked with the failure; exit 2 stands.
9. **Budget edge cases:** spending *exactly* the max marks `exhausted` → exit 3 though nothing was skipped (contradicts D20's wording); non-sticky refusals (in-flight reservations) turn into permanent `skipped-budget`/skeletons on parallel `plan`; the draft-only client's exhaustion never propagates (`shared.ts:205-218`).
10. **`export * as ns from`** not captured by `ts.preProcessFile` (verified, TS 6.0.3) — lost import-graph edge → unmapped/partial.
11. **Repo-wide untracked files escalate everything** (`ls-files :/`): in a dirty monorepo worktree, untracked files outside the app escalate → `--changed` degrades to run-all locally. Scope untracked to the project prefix.
12. **Symlinked dirs → `unmapped` escalation** (verified); invalid tsconfig `break`s instead of trying `jsconfig` or a parent tsconfig (multi-tsconfig monorepos).
13. **`url`-assertion bug**: `URL contains /search?q=sale` can never pass — the check compares `pathname` only (`flow-executor.ts:160`), while the rules/prompts allow `?` in the pattern. Compare `pathname + search`.
14. **`wait: 0`-only action lists validate and cache** (`schemas.ts:229`) — a step that did nothing becomes cached truth.
15. **`modelCalls` counts only successful calls** (`flow-executor.ts:260-264`) — D112 says "reached the model".
16. **CORS-blocked fonts** degrade to `cors:<raw text>` with empty `request.url` — the regex only covers fetch/XHR (`failed-requests.ts:11,118`); `console.assert` failures (type `assert`) are silently missed (`console.ts:41`); 429 doesn't count as a retry-worthy status in the duplicate evaluator (`duplicate-requests.ts:72`).
17. **Resolver prompt offers `testId`/`css` locators the aria snapshot can't show** (`prompts/resolver.ts:21-26`) — the model can only hallucinate them; a lucky guess gets cached and committed. Also: a failed cached `expect` calls the model *every run* without trying free `parseExpectRule` first (`flow-executor.ts:344-354`), and `parseExpectRule` accepts a subject but emits a page-scope text assertion, weaker than the sentence.
18. **`plan --all` drops the `baseURL` path prefix** (`plan.ts:115` starts at `new URL('/', baseURL)`) — `http://host/app` crawls `http://host/`.

### Security / hardening
19. **Link probes follow cross-origin redirects** (`link-status.ts:14`, `maxRedirects: 5`): a same-origin link 30x'ing to `169.254.169.254` or an intranet host is fetched from the *runner's* network before `admit()` sees the foreign final URL; broken-links also misattributes post-redirect status to the pre-redirect URL. Fix: `maxRedirects: 0` + manual per-hop origin check.
20. **Primary navigation never verifies the landed origin** (`page-pass.ts:160`, `flow-pass.ts:101`, `page-data.ts:19-31`): a redirect makes checks/judge/broken-links run on a foreign origin; broken-links then probes *that* origin's links from the runner. SSO makes this partly intentional — at minimum warn (`redirected to <origin>`); refuse in crawl.
21. **Page-controlled text reaches the terminal unsanitized** (`shared.ts:139-154`, `guarded`): console messages and Playwright errors can carry ANSI/OSC escapes (screen clearing, OSC 52 clipboard writes). Strip C0/C1/DEL in `io.err`/`io.out`, mirroring the renderers.
22. **`GITHUB_API_URL` trusted without scheme validation** (`github.ts:112`) — `http://` endpoint receives the bearer token. Enforce https (+warn on non-github hosts).
23. **Marker comment matched regardless of author** (`github.ts:92-110`) — a human comment quoting the marker gets overwritten. Match `github-actions[bot]`/the token's login.
24. **storageState written 0644** (`auth.ts:43`) — chmod 0o600 before rename (session cookies on shared machines).
25. **`model.baseURL` not validated as a URL at config load** (`config.ts:111`) — a bad value throws a bare `TypeError` as "unexpected failure" instead of a `ConfigError` naming the key.
26. Supply-chain notes: `action.yml` runs `npx smokejumper` unpinned; `@v4` tags not SHAs; `ci.yml` has no `permissions:` block; `runs-dir`/`specs-dir` inputs unvalidated for `..` (caller-controlled, low).

### UX / docs
27. **`baseline` can't take `--dev-server` or `--base-url`** (`baseline.ts:21-29`) — baselining `next dev` bakes StrictMode duplicate findings into `baseline.json` permanently. Undocumented trap.
28. **Stale docs**: `docs/cli.md:10` (accepted-options list missing 5 newer flags — the guardrail can't see prose lists), `docs/specs.md:50` ("neither is run on this branch" — flows/judge do run), `docs/config.md:29` ("run does not support changed-only runs"), `CONTRIBUTING.md` still says "AI layer in progress".
29. **"`no model`" warning fires on every run** even when no spec has flows/invariants (`shared.ts:113-115`) — warn only when the model would actually be used.
30. **Docs guardrail gap**: `docs.test.ts` only scans README/CONTRIBUTING/top-level `docs/*.md` — `action/README.md`, `packages/cli/README.md`, subdirs and SKILL.md flags are uncovered.
31. `run --changed` lacks `--no-working-tree` (impact has it); `plan` lacks `--json`; timeouts (`navigationMs`/`networkIdleMs`/`settleMs`) are plumbed but unreachable from config; init's config fails without `npm i -D smokejumper` — the error names the package, not the remedy; a11y `helpUrl` is captured but unused in the HTML report.

---

## Low-severity (noted, not blocking)

Blanket-suppression bypass via `/**/*`/`body *` patterns; non-atomic `writeBaseline`/`latest.txt`; spec-regex ReDoS on page text (specs are repo-controlled); `runDir`-write failure aborts the whole run; JUnit misses skipped flow passes; `new` findings still show a suppression note; `*.md` subdirectories/symlinks under specsDir crash load with a raw error; specs-dir `latest.txt` pointing at a report-less dir (see H5); `.mdx` imports unscanned; `pages/` adapter always escalates (D31 trade-off); Dockerfile/`.npmrc`/`.gitattributes` escalate; icon edits run all specs; custom `runsDir` isn't in the impact ignore list; `@slot/default.tsx` classified `global`; `GIT_*` env passthrough; axe `incomplete` results dropped; `window.__sjVitals` page-clobberable; INP is max not p98; nested shadow/iframe axe targets can't match suppressions; no shadow-DOM piercing in DOM checks; `vitals` thresholds report-only (as planned); `a11y` 15 s race leaves the loser running; `cors:` findings are un-suppressible (no escape hatch for unfixable third-party CORS); redirect-chain 4xx can double-report; `crawl` admission probes links serially (≤10 s each) with no deadline check.

## Test suite assessment (against `.agents/skills/test-quality`)

Strong overall: behavioural assertions, zero `vi.mock`/`spyOn`/`fakeTimers` repo-wide, real loopback servers on port 0, real Chromium, the built CLI tested end-to-end, fast-check property tests that already found real bugs, genuine guardrail proofs (boundaries, network guard, docs↔CLI, blanket suppressions, action-step injection checkers).

Gaps:
- **Flake risk:** `run.browser.test.ts:363-377` asserts `parallel < serial*0.8` on a 700 ms delay — a ~140 ms wall-clock margin under the skill's 1 s floor; will flake under load.
- **Order dependence:** `changed.browser.test.ts:198-202` leaves `app/brand-new/page.tsx` in the shared fixture — fails `--sequence.shuffle`.
- **Untested surface:** `--verbose` has zero assertions; `--config`/`--dev-server` never run through `runCli` end-to-end; `run --json` stdout purity unconfirmed; `runCli` forwards ambient `process.env` (a dev's `SMOKEJUMPER_API_KEY` can leak into no-model tests).
- **Opt-in guardrail:** browser non-loopback abort is wired only in some files — `judge.browser`, `run.browser`, `flow-pass` never use it; AGENTS.md's "test browser contexts abort non-loopback" isn't structural.
- **Stryker scope** excludes 6/7 checks, all of `report` and `cli`, and mutatable pure core modules (link-status, viewport, auth, run-dir).
- **Weak oracles:** `vitals.browser:16,24` (`>0` only), `a11y.browser:46` (`length>0`), scattered `toBeTruthy()`/`not.toThrow()`.
- **Eval:** gate logic proven, `scripts/eval.ts` wiring itself untested; a `match: {}` trap could silently absorb a future bug finding (add a manifest lint); `gen-fixture-cache.ts` doesn't fail on exit 2.

## Missing features

### vs the plan (deltas; all logged)
- **Preview-URL wait is narrower than planned**: the Action polls `base-url`; there is no Vercel/Netlify URL auto-discovery — D132 documents a `deployment_status` pattern instead of wiring it.
- Owner-blocked (in `decisions-pending.md`): npm publish (P1/P2 — the Action's `npx smokejumper` and `init`'s `smokejumper/action@v1` reference can't resolve until then), real-app tuning (P9), real-PR comment (P10), judge gating (P6), spec-next-to-routes (P5).
- **Dynamic new routes get no draft spec** (`drafts.ts:25`) — PLAN says "never silently skipped"; they're listed but `draftSpec`'s dynamic-route `url` branch is dead code.
- **Generic adapter degenerates `--changed` to run-all** on non-Next apps — honestly documented (D31), but `sources` globs are the only narrowing lever; a file-path→route heuristic could make it useful.

### First-principles additions worth scheduling
1. **`headers` / `httpCredentials` / `ignoreHTTPSErrors` / proxy config** (see H4) — the single biggest adoption blocker.
2. **Progress output** (H3) and **impact-decision visibility** (H6).
3. **`page-unreachable` finding + navigation retry** (H1).
4. **Cross-route finding grouping** (H7/P11) — the biggest noise win at scale.
5. **SARIF output / PR annotations** — `junit.xml` exists; a `sarif` renderer would put findings on the diff in GitHub code scanning for free (shares `report` package's schema; no model needed).
6. **Action inputs**: `dev-server`, `spec` glob, `concurrency`, `viewports`, and a **browser cache** (`actions/cache` on `~/.cache/ms-playwright` saves 30–90 s per run; key on the playwright version).
7. **`impact --base` default** to `origin/HEAD` (or upstream merge-base) — the common case shouldn't need a flag.
8. **Config `timeouts`** surface — plumbing exists (`page-pass`/`flow-pass` inputs), just not wired to config.
9. **Per-purpose model config for resolver/judge** (only `model.planner` exists) and provider retry/backoff + per-call timeout + prompt caching.
10. **`smokejumper approve <spec>`** helper to flip `draft → approved` — keeps the approval workflow in-tool instead of hand-editing frontmatter.
11. Revisit **vertical overflow** and **axe `incomplete` results** in v0.2; meta-viewport audit; sendBeacon in duplicate/failed requests; `finalUrl` in link details; run-to-run diffing (`report <id> --compare <id>`).

## What the branch does well

- Model confinement is exemplary: closed zod-validated action union, `goto` origin-checked before *and after* navigation, hash-keyed untrusted-content blocks (a forged END marker is tested), assertions never heal.
- Fail-open engineering is real: git errors, unknown bases, shallow clones, unmapped files, deleted files all escalate rather than return "nothing affected" — H2's bugs are the exceptions, not the pattern.
- Evidence discipline: fingerprint dedupe across viewports, baseline, per-element crops, traces kept only on findings, spec line attribution.
- Decision log rigor: 138 logged calls, each with rejected alternatives — this review found no un-logged plan departure.
- Guardrail proofs: every guardrail has a test that feeds it bad input and watches it fail.
- The action is unusually hardened (env-not-expression scripting, fork-PR comment tolerance, cache-save on failure, injection lint).

## Recommended order

1. **H1 + H5** — correctness/reliability of the core promise (untested page → finding + nav retry; `latest.txt` fix). Small diffs.
2. **H2** — the two impact silent-miss fixes (canonical casing; basePath stripping) + H6 console output of escalations.
3. **H4** — `headers`/`ignoreHTTPSErrors` config; document the Vercel bypass pattern.
4. **H3** — wire `Logger` progress; fixes `--verbose` at the same time.
5. **H7** — cross-origin dup filter + broken-links cap/403-429 handling; then cross-route grouping (v0.2).
6. Medium correctness batch (fingerprint host, duplicate routes/viewports, deterministic merge, url-assertion, pool error handling, artifact-preserving crash).
7. Docs sweep (cli.md/specs.md/config.md/CONTRIBUTING staleness) + test-suite flake fixes.
8. Feature backlog (SARIF, action inputs, timeouts, approve helper, per-purpose models).

## Appendix — evidence

Full per-area reports (gitignored scratch):
`.scratch/review-plan-conformance.md` · `.scratch/review-security-quality.md` · `.scratch/review-ux-docs.md` · `.scratch/review-checks.md` · `.scratch/review-core-spec-report.md` · `.scratch/review-ai-eval.md` · `.scratch/review-impact.md` · `.scratch/review-tests.md`

Verification run by this review: `npx -y pnpm@12.23.0 typecheck` (clean) · `npx -y pnpm@12.23.0 test` (1081 pass) · `npx -y pnpm@12.23.0 eval` (recall 100 %, FP 0, 0 model calls).
