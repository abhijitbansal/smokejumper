# smokejumper v0.1: combined review and launch verdict

2026-12-05. Branch `feat/v0.1` at `b9943f7`. Reviewer: Claude (Opus 5.5), consolidating five earlier AI reviews and re-checking every claim against the code. The build plan that follows from this review: [docs/superpowers/plans/2026-12-05-v0.1-launch.md](../superpowers/plans/2026-12-05-v0.1-launch.md).

## Verdict

**Not ready to launch publicly. Ready to dogfood locally as a QA assistant.** The architecture is right and unusually disciplined, the code checks find real bugs with evidence, and every plan item exists. But a launch means strangers run it on apps it was never tuned on, and today it can say PASS when it tested nothing, a stranger's first CI run fails at job setup, and the generated workflow points at a GitHub account someone else owns.

The fix is not more features. It is seven phases of work (Phases 1-7 of the plan, after the owner actions) that make every "I could not test this" loud, make the test harness prove the gate, close two credential paths, and make the first ten minutes work for a stranger on a non-Next.js app. All of it fits before the npm release.

## What launch means (owner, 2026-12-05)

- Other web developers use it; the owner is the first user and must find it worth running on their own apps' PRs even if nobody else adopts it.
- A public npm release, announced with a LinkedIn post that links the promo film and the explainer.
- The owner's own web apps are Astro (`foundry`, `foundry-weekly`) and Vite (`orca-local`, `voodoo`). None is Next.js, the only framework the impact map understands precisely.

## Sources and how they were checked

| Source | Revision | Notes |
| --- | --- | --- |
| [GPT-6.2 Astra Medium: release-risk review](../branch-review-GPT-6.2-Astra-Medium-Thinking.md) | `d2b1d99` | Ran the eval scorer on altered in-memory reports: it still passed. |
| [GPT-6.2 Astra High: feature audit](../feature-audit-GPT-6.2-Astra-High-Thinking.md) | `1289ffc` | Five browser-observed defects (draft hides approved failure, revision-dependent impact, ignored content hint, plan URL loss, mobile report overflow). |
| [SWE-2 High: deep branch review](2026-12-04-branch-review-swe-2-high.md) | `49422fb` | Eight area reports; ran typecheck, 1,081 tests and eval (100 percent recall, 0 false positives, 0 model calls). |
| [Gemini 4 Carbon High](2026-12-04-review-gemini-4-carbon-high.md) | `d2b1d99` | Found the npm-name squatting path and the zero-width spaces in drafts. |
| [Gemini 4 Neon High](2026-12-05-review-gemini-4-neon-high.md) | `b9943f7` | Found the a11y cap-before-suppression bug and separate-API-origin blind spot. |

**Verification (this review).** Four read-only verifiers (Opus, one per area) re-checked 59 claims at `b9943f7`: **52 confirmed, 7 partly confirmed, 0 wrong**, and found 21 new defects (about 19 after removing overlaps). The impact verifier reproduced every impact claim with throwaway git repos and the built CLI; the others read the source, with a few measured probes (fingerprint collapse, budget stickiness, eval scorer). No browser test or eval was run this session, so the 1,081 tests and 100 percent recall above are the 2026-12-04 reviews' numbers, not re-measured. Full tables: [verification/](2026-12-05-verification/).

One review claim is still unsettled: the `init` workflow's `npm run build && (npm start &)`. Carbon says the runner kills the server when the step ends; Neon says the step hangs on open output. Two verifiers and this reviewer believe neither happens (GitHub reaps orphan processes at job end, not step end). One real Actions run settles it; the plan replaces the line with a `start-command` Action input either way.

## First-principles review: the three journeys that decide adoption

### 1. A stranger tries it on their own site

`npx smokejumper crawl https://their-site` is the product's front door. Today:

- **The package does not exist.** `npm view smokejumper` returns E404, so step 1 of the README fails. Anyone can register the name, and the Action, the skill and the README all call `npx smokejumper`, which in CI installs whatever package holds that name, with the user's API key and GitHub token in the environment.
- **A redirecting start URL passes with zero pages.** `http://` to `https://` and `example.com` to `www.` are the most common redirects on the web; both end in exit 0 with 0 pages (A3).
- **It is silent for minutes,** then may print hundreds of findings: books.toscrape gave 650 findings on 60 page passes, mostly one header or footer defect repeated per route (P11), 190 of them WCAG 2.2 `target-size` (P12). One template defect should be one row.
- **Third-party scripts make it cry wolf.** Analytics beacons that fire twice gate as duplicate requests (A11); cross-origin script exceptions gate high.
- **The report is unreadable on a phone** (745 px document at 375 px; nine-column table), the width the tool itself tests.

### 2. A team gates pull requests with it

The product promise is "a reliable pass/fail with evidence". Every way it can be green without testing is a broken promise:

| False PASS path | Evidence |
| --- | --- |
| Page never loaded (timeout): checks skipped, exit 0 | A1, reproduced by reading `page-pass.ts:157-165`; D62 made this a warning |
| A check crashed (axe timeout): warning, JUnit shows it passed | A2 |
| Flow pass could not load its page: every flow vanishes | core N1 |
| Expired login: app redirects to `/login` (200), checks pass there | A16 + core N2 |
| Draft spec on the same route hides the approved spec's gating finding | A4 (D82), browser-observed by the GPT audit |
| 11th a11y violation dropped when 10 earlier nodes are suppressed | A9 |
| No model and no cache: a rule action that throws becomes `skipped-no-model`, exit 0 | AI N1, core N6 (D82) |
| `URL contains /` and "redirects to /" always pass | AI N2 |
| `run --changed` misses routes with no escalation: MDX pages, case-mismatched imports, Next `basePath`, `export * as ns`, CSS `composes`, solution-style tsconfig aliases, code under `test/` or `docs/`, Markdown pages, `sources` hints on `.md` content | C1-C6, C9, C11, impact N1-N4, all reproduced |
| `--spec` filter empties the selection: "PASS: no specs affected" | C10 |
| The eval that guards all this ignores gating and the exit code | D6, measured: an all-non-gating report still scores recall 1 |

The last row matters most: the CI gate on smokejumper's own repo cannot catch a regression to any row above it.

The CI path for a new user is also broken end to end: `init` writes `uses: smokejumper/action@v1`, the GitHub user `smokejumper` belongs to an unrelated account created in 2015 (`repos/smokejumper/action` is 404), so every PR fails at job setup, and if that account ever publishes `action@v1`, every repo that ran `init` runs its code with `pull-requests: write`. The first PR after `init` also fails with "no specs found" (exit 2) before `--changed` logic runs (CLI N2).

### 3. The owner dogfoods it on Astro and Vite apps

- `crawl` and `run` work on any stack: this is the honest launch pitch.
- Under the `generic` framework every `.astro` or `.ts` change runs every spec (fine), but a Markdown page such as `src/pages/about.md` runs **nothing**, and a `sources: [src/content/**]` hint cannot fix it because the built-in `**/*.md` ignore runs first and cannot be turned off (C5, C11). That is a silent miss on the owner's own Astro sites.
- Separate API origins (Supabase, `api.example.com`) are invisible to failed-requests: a 500 from the app's own backend never gates (core N3).

## What is genuinely strong (keep it)

- Code first, model second is enforced by the package graph and a test, not a slogan; a closed, zod-validated action vocabulary; assertions never heal.
- Fail-open engineering is real for detected uncertainty (git errors, shallow clones, unmapped files all escalate); the misses above are undetected cases.
- The planted-bug fixture and trap manifest turn noise into a number; every check ships with a trigger page and a clean page.
- 138 logged decisions with rejected alternatives; guardrail tests that feed bad input and watch it fail; a hardened composite Action (inputs through `env:`, fork-PR comment tolerance).

## Binding decisions this review recommends changing

| Decision | Today | Change |
| --- | --- | --- |
| D62 | A failed `goto` or a throwing check is a warning | A page that never loaded, or a required check that did not complete, yields a gating `checkId: 'page'` finding (target `unreachable`), or exit 3 with the check listed in `PageResult.incomplete`, and never a passing JUnit case |
| D82 | One draft raw makes the whole merged group non-gating; `skipped-no-model` is not incomplete | Gating is decided per observation before grouping; an approved flow that did not run is reported as incomplete (exit 3 or a `--require-flows` gate) |
| D28 | Suppressions may omit a reason (warning) | Unchanged for drafts; approved specs may later require reasons (roadmap) |
| D31 | Three framework values silently mean generic | Unchanged, but `init` and `impact` print the effective adapter; `.md`/`.mdx` pages and explicit `sources` beat built-in ignores |
| D135 | Judge reloads the page after mutating flows | Judge the page before flows mutate state; post-flow checks belong to `expect` |
| P1, P3 | Keep the name, register the GitHub org, use `smokejumper/action@v1` | The org name is taken; the owner decides keep-or-rename and where the Action lives (see plan, Owner actions) |

## Disputed or downgraded claims

- `(npm start &)` kills or hangs the step: unverified either way; see above.
- A10 (a11y iframe selector): axe is injected into the main frame only, so iframe content is probably not tested at all; that is the real gap, not the selector.
- A4 and A5 are documented D82 behaviour and A1/A2 are documented D62 behaviour: real false-PASS paths, but by design, so the fix is a decision change, not a bug fix.
- C4 (revision-dependent impact) affects manual `--head` use only; the shipped Action never passes `--head`.
- C7, C8 over-select (run too much), never under-select.

## The full finding index

Every confirmed claim with file and line, verdict and launch impact is in the four verification tables. Source review sections are linked from each row.

- [Core runner, report builder, checks (A1-A21, N1-N6)](2026-12-05-verification/verify-core-checks.md)
- [AI layer, flows, planner (B1-B14, N1-N5)](2026-12-05-verification/verify-ai-plan.md)
- [Impact map (C1-C11, N1-N5)](2026-12-05-verification/verify-impact.md)
- [CLI, report, Action, skill, eval, docs (D1-D13, N1-N5)](2026-12-05-verification/verify-cli-report-action.md)
