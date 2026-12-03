# Report schema (`report.json`, `schemaVersion: 1`)

The zod schema is `ReportSchema` in `packages/core/src/report-schema.ts`; the TypeScript types are `Report` and friends in `packages/core/src/types.ts`. Any change to either needs a note under "Migration notes".

## Fields

- `schemaVersion`: literal `1`.
- `tool`: `{ name: 'smokejumper', version }`.
- `run`: `{ id, mode: 'crawl' | 'run', startedAt (ISO), durationMs, baseURL, devServer, changed?: { base }, judge: 'off' | 'advisory' }`.
- `summary`: `{ exitCode: 0 | 1 | 3, pages, findings, gating, new, baseline, suppressed, flows: { passed, healed, failed, skipped }, judgments: { pass, fail, unsure, skipped }, modelCalls, costUsd, budgetExhausted }`.
- `pages[]` (`PageResult`): `{ route, url, viewport, specId?, kind: 'page' | 'flows', status: number | null, durationMs, metrics: Record<string, number | null>, screenshot?, trace?, requestLog?, skipped?: 'time' }`. Paths are relative to the run directory.
- `findings[]` (`Finding`): `{ id (first 12 hex of fingerprint), fingerprint (sha256 hex), source (check id or 'flow'), severity (critical | high | medium | low | info), status (new | baseline | suppressed), gating, route, url, viewports[], message, selector?, request?: { method, url, status?, resourceType?, failure? }, evidence: { screenshot?, trace?, requestLog?, specFile?, specLine? }, suppression?: { pattern, reason? }, details? }`.
- `flows[]` (`FlowResult`): `{ specId, route, flowId, viewport, status, attempts, steps[] ({ index, text, status, resolvedBy?, error? }), expect?: { text, status, proposed?, error? }, modelCalls, durationMs, error? }`.
- `judgments[]`: `{ specId, route, invariant, verdict: pass | fail | unsure | skipped-budget, reason, evidence }`.
- `impact?`: `{ affected[], reason, escalated, escalations[], changedFiles[], ignoredFiles[], newRoutes[], warnings[] }` (same shape as `ImpactResult` in `@smokejumper/impact`, D39).
- `newRoutes[]`, `warnings[]`: strings.

Fingerprints are `sha256(source NUL route NUL normalizeTarget(target))` (D18); viewport is not an input.

## Migration notes

None yet (v1 is the first version).
