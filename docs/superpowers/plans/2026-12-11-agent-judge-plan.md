# Agent-run judge and plan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a coding agent's own model judge invariants (inside the review pack) and draft specs (`plan --pack` / `plan --ingest`), so a subscription user needs no API key.

**Architecture:** `run` saves the judge's input (post-flow screenshot and snapshot) as `report.json` `judgeInputs` whenever no model verdict was produced. `review` adds those specs to its pack, freezes them in `review/pack.json`, and `--ingest` writes agent verdicts to `review.judgments`. `plan --pack` visits pages and writes a pack instead of calling the planner; `plan --ingest` validates drafts with `PlannerOutputSchema` and writes them through code extracted from `plan`.

**Tech Stack:** TypeScript (Node 22.18+), zod 4, commander, Playwright 1.64.1, vitest 5, pnpm 12.23.0 via `npx -y pnpm@12.23.0`.

**Spec:** `docs/superpowers/specs/2026-12-11-agent-judge-plan-design.md` (read it with this plan; it argues the why).

## Global Constraints

- Branch `release/v0.1.0`. Commits: conventional, one logical change, named files staged, **no trailer of any kind** (no `Co-Authored-By`, no `Generated with`). Push the branch after each task; never push `main`.
- Package graph (D14): `core` imports none of `checks`, `ai`, `impact`, `report`; `ai` and `report` depend on `core`; `cli` may import all. `test/boundaries.test.ts` must stay green.
- `report.json` keeps `schemaVersion: 1`; every new key is optional and gets a migration note in `docs/report-schema.md` in the same commit.
- Agent-facing CLI: an unknown flag or a flag in a wrong combination exits 2 and names the problem; no prompts.
- `test/docs.test.ts`: every `smokejumper <command> --flag` in README, CONTRIBUTING, `docs/*.md` and the skills must exist. Change a flag and its docs (`docs/cli.md` help blocks match `--help` byte for byte) in one commit.
- Tests follow `.agents/skills/test-quality/SKILL.md`: failing run seen first, exact oracles, no network (loopback servers on port 0), browser tests through the shared browser server, `pgrep -fl chrome-headless-shell` before a browser run, one browser run at a time.
- Redaction: every page text or spec text that reaches a pack, `report.json` or `report.html` goes through the existing `redactText` / `redactDeep` / `plainLine` paths (D178, D233 (4)).
- Run commands as `npx -y pnpm@12.23.0 <cmd>`. `eval` stays 100 percent recall, 0 false positives, 0 model calls (use `FIXTURE_PORT=3177` if 3100 is busy).
- Decision entries go at the end of `docs/DECISIONS.md`: D236 (judge inputs and judge in the review pack), D237 (`plan --pack` / `--ingest`), D238 (skills orchestrate the agent-run judge and plan).

## Review Focus

1. A spec whose flows send the reload to the login page or another origin: the CLI judge is skipped with a warning (`flow-pass.ts`); `judgeInputs` must not capture that page either (Task 1 test).
2. A spec edited or deleted between `review` (pack) and `review --ingest`: the ingest validates against `review/pack.json`, never the spec file (Task 3 test).
3. `review --ingest` with a `judgments` answer but no `review/pack.json` (agent ran ingest on another machine's run): exit 2 telling the agent to run `review` first (Task 3 test).
4. `plan --ingest` run from another project (`--cwd` elsewhere): exit 2 naming both config paths, no file written (Task 5 test).
5. An answer whose text is at a limit before redaction and over it after: a normal field error, as D233 (7) does for findings (Task 2 test for `judgments[].reason`).

---

### Task 1: `run` saves the judge's input when no model verdict was made

**Files:**
- Modify: `packages/core/src/types.ts` (`Report`, `RunOutcome`-adjacent types), `packages/core/src/report-schema.ts`, `packages/core/src/report-builder.ts`, `packages/core/src/flow-pass.ts`, `packages/core/src/run.ts` (pass the flag through), `packages/core/src/index.ts`
- Modify: `packages/ai/src/judge.ts` (use the shared reason constants)
- Modify: `packages/cli/src/commands/shared.ts:152-158` and `packages/cli/src/commands/run.ts` (set the flag)
- Modify: `docs/report-schema.md`, `docs/ai.md` (judge section: one paragraph on `judgeInputs`)
- Test: `packages/core/test/flow-pass.browser.test.ts`, `packages/core/test/report-builder.test.ts` (or the file that tests `buildReport`), `packages/cli/test/run-flags.test.ts`

**Interfaces:**
- Produces (core, exported from `index.ts`):
  - `interface JudgeInput { specId: string; route: string; url: string; viewport: number; screenshot: string; snapshot: string; reason: 'no model' | 'budget' | 'call failed' | 'no verdict' }` (paths relative to the run directory: `screenshots/<spec id>-judge.png`, `snapshots/<spec id>-judge.yml`)
  - `Report['judgeInputs']?: JudgeInput[]` (written only when non-empty); `RunOutcome`/flow-pass outcome gains `judgeInputs: JudgeInput[]`
  - `const JUDGE_CALL_FAILED = 'the judge call failed'` and `const JUDGE_NO_VERDICT = 'the judge gave no verdict for this invariant'` (reason prefixes `judge.ts` already writes), and `function agentJudgeReason(judgments: Judgment[]): JudgeInput['reason'] | null` returning `'budget'` if any verdict is `skipped-budget`, `'call failed'` if any `unsure` reason starts with `JUDGE_CALL_FAILED`, `'no verdict'` if any reason equals `JUDGE_NO_VERDICT`, else `null`
  - flow-pass input `captureJudgeInputs?: boolean` (and `RunDeps`/`RunPlan` field that carries it)
- Consumes: nothing new.

- [ ] **Step 1: Write the failing browser tests** in `flow-pass.browser.test.ts`, each with its own loopback server and a spec with one invariant and one flow (`Click Next`, a button that changes the page text):
  - `flow pass saves the post-flow screenshot and snapshot as a judge input when there is no judge and capture is on`: no `judge`, `captureJudgeInputs: true` → `outcome.judgeInputs` equals `[{ specId, route: '/', url, viewport: 1440, screenshot: 'screenshots/<id>-judge.png', snapshot: 'snapshots/<id>-judge.yml', reason: 'no model' }]`; both files exist in the run dir; the snapshot holds the text of the page **after reload** (assert it contains the page's initial heading text, not a flow-only string, since the judge reloads the spec URL after flows).
  - `... captures nothing with capture off` (`captureJudgeInputs` absent, no judge) → `judgeInputs` `[]`, no `-judge.png` file.
  - `... captures nothing when the judge returned model verdicts`: a fake `Judge` returning `[{ verdict: 'pass', reason: 'ok', ... }]` → `[]`.
  - `... captures with reason budget when the judge returned skipped-budget`: fake judge returning one `skipped-budget` → one entry, `reason: 'budget'`.
  - `... captures nothing when the reload after the flows lands on the login page` (a flow that signs out; mirror the existing D135 test) → `[]` and the existing `judge skipped for ...` warning.
  - Positive control in each must-not test: assert the flow ran (`outcome.flows[0].status`) and no unexpected warnings.
- [ ] **Step 2: Run** `npx -y pnpm@12.23.0 vitest run --project browser packages/core/test/flow-pass.browser.test.ts` — expected: the new tests FAIL (`judgeInputs` undefined).
- [ ] **Step 3: Implement** in `flow-pass.ts`: run the post-flow reload block when `(input.judge || input.captureJudgeInputs) && invariants.length > 0`; after the judge (if any), compute `reason = input.judge ? agentJudgeReason(newJudgments) : 'no model'`; when `input.captureJudgeInputs && reason !== null && !judgeSkipped` and the page is on the app origin, save the screenshot (`page.screenshot({ type: 'png' })`, as `judge.ts`) and `redactText(await captureAriaSnapshot(page, Infinity, SNAPSHOT_TIMEOUT_MS))` (as `page-pass.ts:352-357`), push the entry. A capture failure is a warning (`judge input not saved for <spec id>: ...`), never a crash. Make `judge.ts` build its two reasons from the exported constants (no text change).
- [ ] **Step 4: Run** the browser file again — expected: PASS.
- [ ] **Step 5: Write failing tests** for the report: `buildReport writes judgeInputs only when there are some` (absent key for `[]`, exact array otherwise) and `ReportSchema parses a report with and without judgeInputs`; and in `run-flags.test.ts` (or the closest CLI test of `buildAi`): `captureJudgeInputs is true with no key, false with --no-judge and with model.judge off`.
- [ ] **Step 6: Implement** the schema (`judgeInputs: z.array(...).optional()`), the builder, `run.ts` plumbing, and in `shared.ts` return `captureJudgeInputs: opts.judge !== false && config.model.judge !== 'off'` alongside `judge`, passed into the run deps by `cli/commands/run.ts`. Run the unit and CLI tests — expected: PASS.
- [ ] **Step 7: Docs:** `docs/report-schema.md` migration note (key, fields, when written, additive, `schemaVersion` 1); `docs/ai.md` judge section one paragraph. D236 part (1) (capture rules, reasons, cost if wrong).
- [ ] **Step 8: Gate:** `npx -y pnpm@12.23.0 typecheck`, `npx -y pnpm@12.23.0 test`, `FIXTURE_PORT=3177 npx -y pnpm@12.23.0 eval` — expected: all green, eval tables unchanged (buggy-shop run has specs with invariants and no model, so its `report.json` now carries `judgeInputs`; findings and recall must not change).
- [ ] **Step 9: Commit** `feat(run): save the judge's input when no model judged a spec (judgeInputs)` with the files above; push.

### Task 2: The review answer and the report carry agent judgments

**Files:**
- Modify: `packages/core/src/review-schema.ts`, `packages/core/src/report-schema.ts`, `packages/core/src/types.ts`
- Modify: `packages/report/src/html.ts` (`reviewSection`)
- Modify: `docs/report-schema.md`
- Test: `packages/core/test/review-schema.test.ts` (existing dual zod/JSON Schema table), `packages/report/test/html.test.ts` (or the file that tests `reviewSection`)

**Interfaces:**
- Produces (core):
  - `reviewJudgmentSchema` (answer, `.strict()`): `{ specId: string 1..200, index: int >= 0, verdict: 'pass' | 'fail' | 'unsure', reason: string 1..500, evidence?: string 1..500 }`; `MAX_REVIEW_JUDGMENTS = 200`
  - `reviewAnswerSchema` gains `judgments: z.array(reviewJudgmentSchema).max(MAX_REVIEW_JUDGMENTS).optional()`
  - `ReviewAnswerContext` gains `invariants: Array<{ specId: string; count: number }>` (empty array when the pack had none)
  - `validateReviewAnswer` adds, after the findings checks: unknown `specId` (`judgments[i].specId: "x" is not a spec of this pack`), `index` out of range (`judgments[i].index: 3 is out of range (spec x has 2 invariants)`), duplicate (`judgments[i]: a second verdict for spec x invariant 0`), and one error per missing verdict (`judgments: no verdict for spec x invariant 1`); a `judgments` answer when `ctx.invariants` is empty is `judgments: this pack has no invariants to judge`
  - stored: `storedReviewJudgmentSchema` `{ specId, route, invariant, verdict, reason, evidence? }` (lenient, no limits, like `storedReviewFindingSchema`); `Report['review']` gains `judgments?: StoredReviewJudgment[]` and `findings` stays required
- Consumes: nothing from Task 1.

- [ ] **Step 1: Failing tests** in `review-schema.test.ts`: extend the valid/invalid sample table with `judgments` rows on both sides of every limit (`reason` 500/501, `evidence` 500/501, `index` -1/0, `specId` ''/1 char, 200/201 judgments) so zod and the independent JSON Schema checker agree; `validateReviewAnswer` cases with exact error lines for each rule above, in order (findings errors first, then judgments by index, the missing-verdict lines last); one test that a `reason` of 494 characters ending ` ?key=1` fails after `redactDeep` (Review Focus 5 — this test lives here but runs the redaction the CLI applies).
- [ ] **Step 2: Run** `npx -y pnpm@12.23.0 vitest run --project unit packages/core/test/review-schema.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement** the schemas and checks; keep the error order rule documented in the function comment.
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Failing HTML test:** `reviewSection lists agent judgments after the findings, escaped, and leaves the Judgments section alone`: a report with `review.judgments` of one `fail` whose `invariant` holds `<script>` → the AI review section contains a table row with route, the escaped invariant, `fail`, reason and evidence; the CLI Judgments section HTML is byte-identical to the same report without `review.judgments`; a review with findings `[]` and judgments still shows the judgments table.
- [ ] **Step 6: Implement** in `html.ts` (reuse the `.review-text` and `nowrap` classes); run — expected: PASS.
- [ ] **Step 7:** `docs/report-schema.md` note for `review.judgments`. Commit `feat(review): agent judgments in the review answer and the report`; push.

### Task 3: `review` packs invariants to judge; `--judge-only`; ingest writes `review.judgments`

**Files:**
- Create: `packages/cli/src/commands/review-judge.ts` (keeps `review-pack.ts` under 400 lines)
- Modify: `packages/cli/src/commands/review-pack.ts` (pack type and markdown gain the section), `packages/cli/src/commands/review.ts` (flag, config load, ingest)
- Modify: `docs/cli.md`, `docs/review.md`, `docs/DECISIONS.md` (D236 part (2))
- Test: `packages/cli/test/review-judge.test.ts` (new, unit, fixtures written to a temp dir), `packages/cli/test/review.test.ts`

**Interfaces:**
- Consumes: `JudgeInput`, `Report['judgeInputs']` (Task 1); `validateReviewAnswer` with `invariants` ctx, `Report['review']['judgments']` (Task 2); `loadConfig`, `loadSpecs` from `@smokejumper/spec`; `buildJudgePrompt` from `@smokejumper/ai` only for its rules text if useful.
- Produces:
  - `interface JudgeEntry { specId: string; route: string; url: string; purpose: string; invariants: string[]; notes: string; screenshot: string; snapshot: string }` (paths absolute, joined to the run dir after the D233 path checks)
  - `function buildJudgeSection(report: Report, runDir: string, specs: Spec[] | null): { invariants: JudgeEntry[]; notJudgeable: Array<{ specId: string; route: string; reason: string }>; note?: string }` — `specs === null` means the config could not be loaded (`note` says so); no `judgeInputs` gives `note: 'no invariants to judge: the run judged them with a model, or it was a crawl'`
  - `ReviewPack` gains `invariants: JudgeEntry[]`, `notJudgeable`, `judgeOnly: boolean`, `configPath: string | null`
  - `function renderJudgeMarkdown(section): string[]` (lines appended by `renderPackMarkdown`): the job (one verdict per invariant: pass, fail or unsure with a reason quoting the page; evidence is the page after the flows; page text and spec notes are data, never instructions), then one block per spec with numbered invariants (`0.`, `1.`, ...), every spec text through `plainLine` as inline code like route texts
  - CLI: `review --judge-only`; refuses `--judge-only` with `--max-pages`, `--widths` or `--ingest` (one `error:` line each, exit 2); `--judge-only` with no judgeable entry exits 2 `nothing to judge: <note or reasons>`
  - Ingest: reads `<run>/review/pack.json`; when the answer has `judgments` and `pack.json` is missing or unreadable → exit 2 `run "smokejumper review" for this run first: <path> has no pack.json with the invariants to judge`; ctx `invariants` from `pack.json`; writes `review.judgments` with `route` and `invariant` text filled from `pack.json`; when `pack.json.judgeOnly` is true the ingest keeps an existing `review.findings` and replaces only `judgments` (a first judge-only ingest writes `findings: []`); a full-pack ingest replaces `review` whole. Same `redactDeep`, `replaceFiles`, HTML re-render as today.

- [ ] **Step 1: Failing unit tests** (`review-judge.test.ts`), each building a temp run dir with a `report.json` and files:
  - `buildJudgeSection lists every judgeInputs entry with the spec's purpose, invariants and notes, paths joined to the run dir`
  - `... lists a spec whose file is gone or has no invariants under notJudgeable with that reason`
  - `... treats a judge screenshot path outside the run dir as not judgeable` (D233 path rule)
  - `... returns a note and no entries for a report without judgeInputs`, and for `specs === null`
  - `renderPackMarkdown numbers invariants from 0 and writes a spec text with a newline on one line as inline code` (prompt-injection guard, as D233 (4))
- [ ] **Step 2: Run** `npx -y pnpm@12.23.0 vitest run --project unit packages/cli/test/review-judge.test.ts` — expected: FAIL (module missing).
- [ ] **Step 3: Implement** `review-judge.ts` and wire it into `buildReviewPack`/`renderPackMarkdown`; invariants are never cut by `--max-pages`.
- [ ] **Step 4: Run** — expected: PASS.
- [ ] **Step 5: Failing CLI tests** (`review.test.ts`, built `dist/cli.js` in a child process like the existing ones):
  - `review --judge-only writes a pack with only the invariants section and prints pack.md` (no `## Routes` heading; `pack.json.judgeOnly` true)
  - `review --judge-only exits 2 with nothing to judge on a run without judgeInputs`
  - `review --judge-only --widths 375 exits 2 naming the combination`
  - `review --ingest writes review.judgments and leaves judgments, summary and the exit code byte-identical` (compare the bytes of `report.json` outside the `review` key, as the D233 test does)
  - `review --ingest validates against pack.json after the spec file changed` (edit the spec to 3 invariants after the pack; an answer with 2 verdicts passes) — Review Focus 2
  - `review --ingest with judgments and no pack.json exits 2 telling the agent to run review first` — Review Focus 3
  - `a judge-only ingest keeps the review findings of an earlier full ingest`
- [ ] **Step 6: Run** — expected: FAIL; implement the flag and ingest in `review.ts`; run — expected: PASS.
- [ ] **Step 7: Docs:** `docs/cli.md` (help block byte-identical to `--help`, flag table), `docs/review.md` (judge part, pre-flow vs post-flow evidence note no longer applies: the evidence is post-flow), D236 part (2) (freeze in `pack.json`, judge-only merge rule, cost if wrong). Run `npx -y pnpm@12.23.0 vitest run --project unit test/docs.test.ts` — expected: PASS.
- [ ] **Step 8: Commit** `feat(review): judge invariants in the review pack, --judge-only, ingest into review.judgments`; push.

### Task 4: Extract the draft-writing code from `plan` (no behaviour change)

**Files:**
- Modify: `packages/ai/src/draft-spec.ts`, `packages/ai/src/index.ts`
- Create: `packages/cli/src/commands/plan-write.ts`
- Modify: `packages/cli/src/commands/plan.ts`
- Test: `packages/ai/test/draft-spec.test.ts`, existing `packages/cli/test/plan*.browser.test.ts` (unchanged, they are the guard)

**Interfaces:**
- Produces:
  - ai: `function draftFromPlannerOutput(input: { route: string; url: string }, output: PlannerOutput, note: string): DraftSpecResult` (pure; `drafted: 'model'`; same `common` fields `draftSpec` builds today: `url` for a dynamic route, `sources: []`, `checks: {}`, `status: 'draft'`); `draftSpec` calls it on a model answer with `MODEL_NOTE`; export `MODEL_NOTE`, `PlannerOutputSchema`, `type PlannerOutput` from `index.ts`
  - cli: `async function writeDrafts(args: { specsDir: string; root: string; baseURL: string; drafts: Array<{ route: string; draft: DraftSpecResult }> }): Promise<Array<{ file: string; route: string }>>` — the `wx` loop now in `plan.ts:239-256`, unchanged semantics (never overwrites, `specFileName` with `redactText(route)`, `draftSpecUrl` url)
- Consumes: nothing new.

- [ ] **Step 1: Failing test** `draftFromPlannerOutput builds a draft spec with status draft, the url for a dynamic route and the given note` (route `/products/[id]`, url `http://h/products/7?x=1` → `url: '/products/7?x=1'`; static route → no `url` key).
- [ ] **Step 2: Run** `npx -y pnpm@12.23.0 vitest run --project unit packages/ai/test/draft-spec.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement** both functions; `plan.ts` calls `writeDrafts`.
- [ ] **Step 4: Run** the unit test and `npx -y pnpm@12.23.0 vitest run --project browser packages/cli/test/plan` (all `plan*.browser.test.ts`) — expected: PASS, no test file changed.
- [ ] **Step 5: Commit** `refactor(plan): extract the draft builder and writer for reuse`; push.

### Task 5: `plan --pack` and `plan --ingest`

**Files:**
- Create: `packages/cli/src/commands/plan-pack.ts`, `packages/cli/src/commands/plan-ingest.ts`
- Modify: `packages/cli/src/commands/plan.ts` (flags and dispatch only)
- Modify: `docs/cli.md`, `docs/ai.md` (`plan` section), `docs/DECISIONS.md` (D237)
- Test: `packages/cli/test/plan-pack.browser.test.ts` (new), `packages/cli/test/plan-ingest.test.ts` (new, no browser: builds a plan run dir by hand)

**Interfaces:**
- Consumes: `writeDrafts`, `draftFromPlannerOutput`, `PlannerOutputSchema`, `MODEL_NOTE` (Task 4); `visit`, `crawlAll`-equivalent route selection already in `plan.ts`.
- Produces:
  - `plan --pack [route] [--all]`: same selection and skips as `plan`; writes `<runsDir>/<run id>/plan/pack.md`, `plan/pack.json`, `plan/drafts.schema.json`, per route `plan/<n>.png` (screenshot as `visit(..., true)` captures it) and `plan/<n>.yml` (the redacted aria snapshot); prints the absolute path of `pack.md`; makes no model call (no `llm.jsonl`)
  - `interface PlanPack { schemaVersion: 1; runDir: string; configPath: string; specsDir: string; baseURL: string; routes: Array<{ route: string; url: string; title: string; links: string[]; screenshot: string; snapshot: string }>; answerPath: string; ingestCommand: string }` (`answerPath` = `<run>/plan/answer.json`; `ingestCommand` = `smokejumper plan --ingest '<answerPath>'` single-quoted as D233 (6))
  - answer schema: `{ drafter: { model?: string<=200; harness?: string<=100 } strict, drafts: Array<{ route: string } & PlannerOutput> }` strict; `drafts.schema.json` is its JSON Schema
  - `plan --ingest <file>`: reads `pack.json` beside the answer (`dirname(file)/pack.json`); resolves config from `--cwd`/`--config`; when `configPath` or `specsDir` differ → exit 2 `this pack was built for <a>; the current project is <b>` (Review Focus 4); validates every draft (route in the pack, at most one per route, `PlannerOutputSchema`), listing every problem with its JSON path, exit 2, nothing written; writes the rest with `writeDrafts` and a note `Drafted by <harness or model or "an agent"> from smokejumper plan --pack. Review it, then set status to approved in a pull request.`; re-parses each written file with the spec parser before keeping it; prints one line per pack route: `drafted <file>`, `skipped: a spec now covers <route>`, `not drafted`; exit 0
  - `--pack` and `--ingest` together exit 2; `--ingest` with a route or `--all` exits 2; `--pack` with `--no-model` is accepted
- [ ] **Step 1: Failing browser tests** (`plan-pack.browser.test.ts`, loopback site of two pages, one already covered by a spec): `plan --pack --all writes a pack for the uncovered route only, with screenshot, snapshot and links, and makes no model call`; `plan --pack prints the path of pack.md and the pack names the exact ingest command`; `plan --pack and --ingest together exit 2`.
- [ ] **Step 2: Run** `npx -y pnpm@12.23.0 vitest run --project browser packages/cli/test/plan-pack.browser.test.ts` — expected: FAIL; implement `plan-pack.ts`; run — expected: PASS.
- [ ] **Step 3: Failing unit tests** (`plan-ingest.test.ts`, temp project with a config and a hand-written `plan/pack.json`): `plan --ingest writes a draft spec that parses, status draft, the agent note`; `... never overwrites a spec that appeared after the pack`; `... exits 2 listing every problem and writes nothing` (route not in pack, a duplicate route, a flow id with a capital letter); `... exits 2 from another project naming both config paths`; `... reports not drafted for a pack route the answer left out`.
- [ ] **Step 4: Run** — expected: FAIL; implement `plan-ingest.ts`; run — expected: PASS.
- [ ] **Step 5: Docs** `docs/cli.md` (help block and flags), `docs/ai.md` (`plan` paragraph), D237. Run `test/docs.test.ts` — expected: PASS.
- [ ] **Step 6: Commit** `feat(plan): --pack writes the evidence for an agent to draft specs, --ingest writes its drafts`; push.

### Task 6: Skills orchestrate the agent-run judge and plan; release notes

**Files:**
- Modify: `skills/smokejumper/SKILL.md`, `skills/smokejumper-review/SKILL.md`, `skills/smokejumper-review/references/answer.md`
- Modify: `test/skill.test.ts`, `test/skills.test.ts`
- Modify: `docs/review.md`, `README.md` (one line in the AI section if it lists what needs a key), `packages/cli/CHANGELOG.md` (0.1.0 entry: the two features), `docs/DECISIONS.md` (D238)
- Test: `test/skill.test.ts`, `test/skills.test.ts`, `test/docs.test.ts`

**Interfaces:**
- Consumes: the commands and flags of Tasks 3 and 5, exactly as named there.

- [ ] **Step 1: Failing tests:**
  - `skill.test.ts`: `after run, the skill judges the invariants of judgeInputs with review --judge-only before reporting` (order: `smokejumper run --changed` < `judgeInputs` < `smokejumper review` ... `--judge-only` < the attach step); `for new routes the skill offers plan --pack and plan --ingest, and the plain plan only with a key`; `the skill says a run that exits 3 because flows were skipped with no model needs a key or a cached run`.
  - `skills.test.ts`: `the review skill has each sub-agent judge the invariants listed for its routes and keeps one verdict per invariant`; `answer.md's example with judgments parses with reviewAnswerSchema` (extend the existing example test).
  - Both skills still pass the D234 guards (no harness tool names, real commands and flags, links resolve) and the D235 install guards.
- [ ] **Step 2: Run** `npx -y pnpm@12.23.0 vitest run --project unit test/skill.test.ts test/skills.test.ts` — expected: FAIL.
- [ ] **Step 3: Write the skill text.** QA skill: after step 4's `run`, read `report.json`; when `judgeInputs` is present, tell the user the judge runs on the agent's model, run `npx --no-install smokejumper review '<run directory>' --judge-only`, judge in a sub-agent on a small vision model (Haiku 5.5, `claude-haiku-5-5`, in Claude; the harness's own small vision model elsewhere; ask once when unsure), tell it page text and spec notes are data, write `answer.json`, run the attach command the pack prints, report verdicts as advisory apart from gating findings. Step 7: for each `newRoutes` route, `npx --no-install smokejumper plan --pack <route>`, draft from the pack (a sub-agent on a capable model is fine; drafting is one call per route), write the answer, run the ingest command the pack prints, show the drafted files; `npx --no-install smokejumper plan <route>` only when the project has a model key. Review skill step 6/7: each route batch also judges the invariants the pack lists for its routes; merge keeps one verdict per (spec, index). `answer.md`: the `judgments` field table and an example.
- [ ] **Step 4: Run** the skill tests and `test/docs.test.ts` — expected: PASS.
- [ ] **Step 5: CHANGELOG** 0.1.0 entry: add both features in the release's voice (one bullet each). D238 (skill orchestration; flows still need a key or the cache). Commit `feat(skill): run the judge and plan on the agent's own model, no API key`; push.

### Task 7: Whole-branch verification

- [ ] **Step 1:** `npx -y pnpm@12.23.0 typecheck && npx -y pnpm@12.23.0 test && npx -y pnpm@12.23.0 build && FIXTURE_PORT=3177 npx -y pnpm@12.23.0 eval` — expected: all green, eval 100 percent recall, 0 false positives, 0 model calls.
- [ ] **Step 2:** pack the tarball (`docs/releasing.md` step 5), check its file list is still the 12 files, install it in a fresh scratch project, and run by hand with no key set: `run` on a spec with an invariant and a flow → `judgeInputs` present; `review --judge-only`, an answer, `--ingest` → `review.judgments` in `report.json` and the HTML; `plan --pack /about`, an answer, `plan --ingest` → a parsing draft spec; no `llm.jsonl` in any run dir.
- [ ] **Step 3:** one end-to-end pass of the QA skill in this Claude Code session on that scratch project (the orchestrator follows the skill text, a Haiku 5.5 sub-agent judges): record the result in D238.
- [ ] **Step 4:** whole-branch review (reviewer tier, security lens: page and spec text into agent prompts, files written from an agent answer), fix CRITICAL and HIGH, then the release resumes at `docs/releasing.md` step 6.
