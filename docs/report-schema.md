# Report schema (`report.json`, `schemaVersion: 1`)

The zod schema is `ReportSchema` in `packages/core/src/report-schema.ts`; the TypeScript types are `Report` and friends in `packages/core/src/types.ts`. Any change to either needs a note under "Migration notes". Every report is validated against the schema before it is written, and `comment` validates the file it reads. `?` marks an optional field.

## Fields

- `schemaVersion`: literal `1`.
- `tool`: `{ name: 'smokejumper', version }`.
- `run`: `{ id, mode: 'crawl' | 'run', startedAt (ISO), durationMs, baseURL, devServer, changed?: { base }, judge: 'off' | 'advisory' }`.
- `summary`: `{ exitCode: 0 | 1 | 3, pages, findings, gating, new, baseline, suppressed, flows: { passed, healed, failed, skipped, flaky?, needModel? }, judgments: { pass, fail, unsure, skipped }, modelCalls, costUsd, budgetExhausted }`. `pages` counts page passes; `findings`, `gating`, `new`, `baseline` and `suppressed` count merged findings. `flows.failed` includes flows with status `error`, and `flows.skipped` both skipped statuses. `flows.flaky` counts flows that passed or healed only on a retry (they stay in `passed` or `healed`); `flows.needModel` counts flows of an approved spec with status `skipped-no-model`, and any of them makes `exitCode` 3 when nothing gates (D143).
- `pages[]` (`PageResult`): `{ route, url, viewport, specId?, kind: 'page' | 'flows', status: number | null, durationMs, metrics: Record<string, number | null>, screenshot?, trace?, requestLog?, skipped?: 'time', incomplete?: string[] }`. `status` is the document's HTTP status, `null` when navigation failed or the pass was skipped. `incomplete` lists the ids of the checks that threw in `collect` or `evaluate` on this pass (D140); it is absent when every check completed, and absent on pages of a draft spec (their findings never gate, so a thrown check there is only a warning). Any page with a non-empty `incomplete` makes `summary.exitCode` 3 when nothing gates. `metrics` holds `lcpMs`, `cls`, `inpMs` and `ttfbMs` (from the vitals check). Paths are relative to the run directory.
- `findings[]` (`Finding`): `{ id (first 12 hex of fingerprint), fingerprint (sha256 hex), source (check id, 'flow' or 'page'), severity (critical | high | medium | low | info), status (new | baseline | suppressed), gating, route, url, viewports[], message, selector?, request?: { method, url, status?, resourceType?, failure? }, evidence: { screenshot?, trace?, requestLog?, specFile?, specLine? }, suppression?: { pattern, reason? }, details?: Record<string, unknown> }`. A check id is one of `overflow`, `duplicate-requests`, `console`, `failed-requests`, `a11y`, `broken-links` and `vitals`. Evidence paths are relative to the run directory; `specFile` is relative to the config's directory. Findings are sorted gating first, then by severity, route, source and id.
- `flows[]` (`FlowResult`): `{ specId, route, flowId, viewport, status: 'passed' | 'healed' | 'failed' | 'skipped-budget' | 'skipped-no-model' | 'error', attempts, flaky?: true, steps[], expect?, modelCalls, durationMs, error? }`. `flaky` is set only when the flow passed or healed on attempt 2. A flows pass whose page did not load, or loaded on another origin or the login page, records each of its flows as `error` with `attempts: 0` and no steps (D143).
  - `steps[]` (`StepResult`): `{ index, text, status: 'passed' | 'healed' | 'failed' | 'skipped-budget' | 'skipped-no-model', resolvedBy?: 'cache' | 'rules' | 'model', error? }`.
  - `expect`: `{ text, status: 'passed' | 'failed' | 'skipped-budget' | 'skipped-no-model', proposed?: unknown, error? }`.
- `judgments[]` (`Judgment`): `{ specId, route, invariant, verdict: 'pass' | 'fail' | 'unsure' | 'skipped-budget', reason, evidence }`, with `evidence` shaped as in findings.
- `impact?`: `{ affected[], reason: Record<string, string[]>, escalated, escalations[], changedFiles[], ignoredFiles[], newRoutes[], warnings[] }` (same shape as `ImpactResult` in `@smokejumper/impact`, D39).
  - `escalations[]`: `{ file, rule: 'global' | 'unmapped' | 'deleted' | 'git-error', detail }`.
  - `changedFiles[]`: `{ path, status: 'A' | 'M' | 'D' }`.
- `newRoutes[]`, `warnings[]`: strings.
- `drafts?`: `[{ route, file, drafted: 'model' | 'skeleton' }]`, present when `run --changed` drafted specs for new routes; `file` is relative to the run directory (`drafts/<name>.md`). Drafts never gate.

Fingerprints are `sha256(source NUL route NUL normalizeTarget(target))` (D18); viewport is not an input.

## What this branch fills in

`run` fills `flows` and `judgments` when specs have flows or invariants and a model or the action cache is available, `impact`, `run.changed`, `newRoutes` and `drafts` for `run --changed`, `run.judge: 'advisory'` when the judge ran, and `summary.modelCalls` and `summary.costUsd` from the model client. A `crawl` has none of them, and a run with `--no-model` has 0 model calls.

## Migration notes

None yet (v1 is the first version).

- **`findings[].source` gains `'page'` (additive).** A page that did not load after one retry is reported as a gating finding with source `page`, severity `high` and a message starting `Page did not load:` (D139). Readers that treat `source` as an open string are unaffected; a reader with a closed list of sources must add `page`. `schemaVersion` stays 1. The same source also reports a page that landed on another origin, or on a login path, with a message starting `Page was redirected to another origin` or `Page was redirected to the login page` (D141); no schema change.
- **`pages[].incomplete` (additive, optional).** A check that throws during a page or flows pass no longer only adds a warning: its id is listed in `incomplete` on that page result, the run exits 3 (never 0) when nothing gates, and the JUnit report marks that check's testcase an `<error>` (D140). Readers that ignore unknown fields are unaffected; a reader that infers "all checks ran" from the absence of findings should read `incomplete` too. `schemaVersion` stays 1.
- **`flows[].flaky`, `summary.flows.flaky` and `summary.flows.needModel` (additive, optional).** A flow that passes only on its second attempt is `status: 'passed'` with `flaky: true`, and the summary counts it in `flows.flaky`; `flows.needModel` counts approved-spec flows skipped for want of a model, which now make the run exit 3 instead of 0 (D143). A flow that never ran because its page did not load, or landed on another origin or the login page, is now listed as `error` (before, it was missing from `flows[]`). Readers that ignore unknown fields are unaffected; a reader that treats `exitCode` 0 as "every flow ran" was wrong before and is now told so. `schemaVersion` stays 1.
- **`drafts` (additive, optional).** `run --changed` writes a draft spec for each new route with a concrete path to `<run dir>/drafts/` and lists it here. Readers that ignore unknown fields are unaffected, so `schemaVersion` stays 1.
