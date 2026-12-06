> Historical record of the v0.1 design and plan; where the code differs, docs/DECISIONS.md explains why.

# smokejumper v0.1: design

Product spec: `docs/PLAN.md` (source of truth for what smokejumper does). This document records how v0.1 is built: the approach, the package interfaces every implementer codes against, the fixture, and the test strategy. Every judgment call is logged with its reason in `docs/DECISIONS.md` (cited as D-numbers).

## Intent

A QA agent that drops into a web app, runs code checks that decide pass/fail, uses a cheap model only where code can't decide, and on a PR tests only what the diff touched. The biggest risk is noise, so the fixture app with planted bugs and planted traps is the arbiter: recall 100% and zero false positives on code checks, measured by `pnpm eval`.

Scope of this build: PLAN.md milestones M0 to M7, except the npm release and tuning on the owner's own apps (both need the owner; see `docs/decisions-pending.md`).

## Approaches

1. **pnpm monorepo, CLI bundles private libraries (chosen, D13).** Package boundaries are enforced by dependency declarations plus a boundary test. Only `smokejumper` is built and later published.
2. Single package with folders: one build, but "checks never import ai" becomes a convention instead of a checked rule. Rejected.
3. Generate Playwright Test files and use its runner and reporters: free reporting, but its worker and process model fights crawl discovery, impact selection and the cost budget. Rejected; exporting flows to `.spec.ts` stays a later idea.

## Global constraints

- Node `>=22.18.0` (D9). TypeScript 6.0.3 strict (D7). ESM everywhere (`"type": "module"`).
- Exact dependency pins from D6. No dependency outside D6/D10 without a new DECISIONS.md entry.
- `corepack pnpm` for every pnpm command (D5).
- Unit tests make no network calls beyond loopback. The vitest setup file replaces `globalThis.fetch` with a guard that throws on any non-loopback host, and every test browser context aborts non-loopback requests.
- One browser process at a time (D11): browser tests connect to one browser server launched in vitest `globalSetup`; smokejumper itself launches one browser per run.
- The library graph in D14. `checks` never imports `ai`.
- The report schema is versioned (`schemaVersion: 1`). Any change to it needs a migration note in `docs/report-schema.md`.
- Every check ships with a fixture page that triggers it and one that must not.
- Never weaken a planted-trap expectation to make a test pass; fix the check.
- Agent-facing CLI: unknown or misspelled flags, commands and config keys are errors that list the accepted ones (exit 2). No prompts, ever; missing input is an error naming what is missing.

## Repo layout

```text
package.json  pnpm-workspace.yaml  tsconfig.base.json  vitest.config.ts  vitest.setup.ts
AGENTS.md  CLAUDE.md (@AGENTS.md)  LICENSE  README.md  .changeset/
.github/workflows/ci.yml          # pull_request + push to main only (D4)
.claude-plugin/plugin.json        # Claude Code plugin manifest; skills/ is auto-discovered
packages/spec  packages/core  packages/checks  packages/ai  packages/impact  packages/report  packages/cli
action/action.yml                 # composite GitHub Action
skills/smokejumper/SKILL.md
fixtures/buggy-shop/              # Next.js App Router app with planted bugs and traps
scripts/eval.ts                   # pnpm eval (spawns the built CLI)
test/boundaries.test.ts           # package-graph guard
docs/
```

Each library's `package.json` has `"exports": { ".": "./src/index.ts" }` and no build. The CLI (`packages/cli`, name `smokejumper`) is built by tsup to `dist/cli.js` (bin) and `dist/index.js` + `dist/index.d.ts` (`defineConfig` and public types), with `noExternal: [/^@smokejumper\//]`.

## `@smokejumper/spec`: spec files and config

```ts
// schema
export type SpecStatus = 'draft' | 'approved';
export interface Suppression { pattern: string; reason?: string }          // normalised form of string | {pattern, reason}
export interface ChecksConfig {
  'overflow'?: { ignore: Suppression[] };            // CSS selectors
  'duplicate-requests'?: { allow: Suppression[] };   // request patterns (D29)
  'console'?: { ignore: Suppression[] };             // /regex/flags or plain substring
  'failed-requests'?: { allow: Suppression[] };      // request patterns with optional statuses (D29)
  'a11y'?: { ignore: Suppression[] };                // "rule-id" or "rule-id <selector>"
  'broken-links'?: { ignore: Suppression[] };        // path globs
}
export interface Flow { id: string; steps: string[]; expect?: string }
export interface SpecFrontmatter {
  route: string;            // starts with "/", Next.js segment syntax for dynamic routes: /products/[id]
  url?: string;             // path+query relative to baseURL; default route; required if route is dynamic
  purpose: string;
  auth?: string;            // key of config.auth
  viewports?: number[];     // ints 200..4000; default config.viewports
  sources: string[];        // repo-relative globs (impact hints)
  flows: Flow[];            // ids /^[a-z0-9][a-z0-9-]*$/, unique per spec
  invariants: string[];
  checks: ChecksConfig;
  status: SpecStatus;       // default 'draft'
}
export interface Spec {
  id: string;               // file stem
  file: string;             // absolute path
  relFile: string;          // posix path relative to the config root
  frontmatter: SpecFrontmatter;
  body: string;             // markdown after the closing ---
  lines: Record<string, number>;  // dotted key path -> 1-based line in the file: 'route', 'purpose', 'flows.0', 'flows.0.steps.2', 'invariants.1', 'checks.overflow.ignore.0'
}
export class SpecError extends Error { file: string; line?: number; path?: string }
export interface SpecWarning { file: string; line?: number; message: string }

export function parseSpec(text: string, file: string, root: string): { spec: Spec; warnings: SpecWarning[] }  // throws SpecError
export function loadSpecs(dir: string, root: string): Promise<{ specs: Spec[]; errors: SpecError[]; warnings: SpecWarning[] }>
export function serializeSpec(frontmatter: SpecFrontmatter, body: string): string   // round-trips through parseSpec
export function routeMatches(route: string, pathname: string): boolean              // '/products/[id]' matches '/products/42'; '[...slug]' and '[[...slug]]' supported
export function specFileName(route: string, taken: Set<string>): string              // '/' -> 'index.md', '/products/[id]' -> 'products-id.md', collisions get -2, -3
export function parseRequestPattern(p: string): { method?: string; pathGlob: string; statuses?: number[] }  // throws on blanket patterns
export function matchesRequestPattern(p: ParsedRequestPattern, req: { method: string; url: string; status?: number }): boolean
export function matchesTextPattern(pattern: string, text: string): boolean          // '/re/flags' -> RegExp, else case-sensitive substring

// config
export interface SmokejumperConfig {        // what users write (all optional except baseURL)
  baseURL: string;
  framework?: 'nextjs-app' | 'nextjs-pages' | 'remix' | 'react-router' | 'generic';   // default 'generic' (D31)
  specsDir?: string;                         // default 'smokejumper/specs'
  viewports?: number[];                      // default [375, 768, 1440]
  auth?: Record<string, { storageState: string; setup?: string }>;
  model?: { baseURL?: string; name?: string; planner?: string; apiKeyEnv?: string; judge?: 'off' | 'advisory';
            pricing?: Record<string, { inputPerMTok: number; outputPerMTok: number }> };
  cache?: { dir?: string };                  // default '.smokejumper/cache'
  budget?: { maxUsdPerRun?: number; maxMinutes?: number };   // 0.50, 10
  crawl?: { maxPages?: number; sameOrigin?: true; exclude?: string[] };   // 50
  baseline?: { file?: string };              // 'smokejumper/baseline.json'
  impact?: { ignore?: string[]; global?: string[] };   // added to the built-in lists
  runsDir?: string;                          // '.smokejumper/runs'
  concurrency?: number;                      // 1..16, default 4
}
export type ResolvedConfig = DeepRequired<SmokejumperConfig> & { root: string; file: string | null }  // paths stay relative; helpers resolve against root
export function defineConfig(config: SmokejumperConfig): SmokejumperConfig
export function resolveConfig(input: unknown, root: string, file: string | null): ResolvedConfig   // throws ConfigError listing accepted keys/values
export function loadConfig(cwd: string, explicitFile?: string): Promise<ResolvedConfig | null>   // finds smokejumper.config.{ts,mts,mjs,js}; imports via dynamic import (Node strips types, D9); null if none
export class ConfigError extends Error {}
```

Model defaults: `baseURL https://api.anthropic.com/v1`, `name claude-haiku-4-5`, `planner claude-sonnet-4-5`, `apiKeyEnv SMOKEJUMPER_API_KEY`, `judge advisory`. Validation is zod 4; spec frontmatter errors carry the file and the line of the offending key (yaml `LineCounter` and node ranges).

## `@smokejumper/core`: findings, report schema, runner

```ts
export type CheckId = 'overflow' | 'duplicate-requests' | 'console' | 'failed-requests' | 'a11y' | 'broken-links' | 'vitals';
export type FindingSource = CheckId | 'flow';
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface RequestRef { method: string; url: string; status?: number; resourceType?: string; failure?: string }
export interface Viewport { width: number; height: number; isMobile: boolean }   // width < 768 => height 812, isMobile+hasTouch; else height 900 (D17)

export interface CheckContext {
  readonly route: string; readonly url: string; readonly origin: string; readonly viewport: Viewport;
  readonly suppressions: readonly Suppression[];   // this check's per-route entries from the spec, [] if none
  readonly devServer: boolean;
  readonly phase: () => string;                   // 'load' or 'flow:<flowId>:<stepIndex>'
  readonly links: LinkStatusCache;
  readonly excludes: readonly string[];           // crawl.exclude globs (path-based)
}
export interface RawFinding {
  checkId: CheckId; severity: Severity; gating: boolean;
  message: string;            // human sentence
  target: string;             // identity for the fingerprint (selector, "GET /api/cart", normalised message, rule+selector)
  selector?: string; request?: RequestRef; details?: Record<string, unknown>;
  suppressedBy?: Suppression; // matched a per-route suppression: kept and reported, never gating
}
export interface CheckSession {
  setup(page: Page): Promise<void>;     // before navigation: listeners, init scripts
  collect(page: Page): Promise<void>;   // once, after load + network idle + settle, before any flow
  evaluate(): Promise<RawFinding[]>;    // after the pass ends (listener checks have recorded through flows)
  metrics?(): Record<string, number | null>;   // vitals only
}
export interface CheckPlugin { readonly id: CheckId; readonly listener: boolean; create(ctx: CheckContext): CheckSession }
// listener: true for console, failed-requests, duplicate-requests (they also run in the flow pass, D16)

export interface LinkStatus { status: number | null; contentType?: string; error?: string; method: 'HEAD' | 'GET' }
export interface LinkStatusCache { check(url: string): Promise<LinkStatus> }   // HEAD, then GET when HEAD fails or is >= 400; dedupes per run and auth state
export function createLinkStatusCache(request: APIRequestContext): LinkStatusCache

export interface Evidence { screenshot?: string; trace?: string; requestLog?: string; specFile?: string; specLine?: number }  // paths relative to the run dir; specFile relative to config root
export interface Finding {
  id: string;                 // first 12 hex of the fingerprint
  fingerprint: string;        // sha256 hex, D18
  source: FindingSource; severity: Severity;
  status: 'new' | 'baseline' | 'suppressed';
  gating: boolean;            // final: check gating && status === 'new' && spec not draft
  route: string; url: string; viewports: number[];
  message: string; selector?: string; request?: RequestRef;
  evidence: Evidence; suppression?: Suppression; details?: Record<string, unknown>;
}
export function fingerprint(source: FindingSource, route: string, target: string): string
export function normalizeTarget(target: string): string   // D18 rules, exported for tests

export interface StepResult { index: number; text: string; status: 'passed' | 'healed' | 'failed' | 'skipped-budget' | 'skipped-no-model'; resolvedBy?: 'cache' | 'rules' | 'model'; error?: string }
export interface FlowResult {
  specId: string; route: string; flowId: string; viewport: number;
  status: 'passed' | 'healed' | 'failed' | 'skipped-budget' | 'skipped-no-model' | 'error';
  attempts: number;           // 2 when the flow was retried once after a failure
  steps: StepResult[];
  expect?: { text: string; status: 'passed' | 'failed' | 'skipped-budget' | 'skipped-no-model'; proposed?: unknown; error?: string };
  modelCalls: number; durationMs: number; error?: string;
}
export interface Judgment { specId: string; route: string; invariant: string; verdict: 'pass' | 'fail' | 'unsure' | 'skipped-budget'; reason: string; evidence: Evidence }

export interface Logger { debug(msg: string): void; info(msg: string): void; warn(msg: string): void; error(msg: string): void }
export const silentLogger: Logger
export interface FlowExecutor { run(page: Page, input: { spec: Spec; flow: Flow; baseURL: string; setPhase(phase: string): void; runDir: string }): Promise<FlowResult> }
export interface Judge { judge(page: Page, input: { spec: Spec; runDir: string }): Promise<Judgment[]> }
export interface AuthStates { storageStatePath(name: string): Promise<string> }   // runs the setup script if the state file is missing

export interface RunPlan {
  mode: 'crawl' | 'run';
  baseURL: string;
  targets: SpecTarget[];      // run mode: one per spec (viewports inside)
  crawl?: { startURL: string; maxPages: number; excludes: string[]; viewports: number[] };
  specs: Spec[];              // crawl mode: used to find suppressions and auth for matching routes (D27)
  concurrency: number; devServer: boolean; runDir: string; deadline: number;   // epoch ms from budget.maxMinutes
}
export interface SpecTarget { spec: Spec; url: string; viewports: number[]; flowViewport: number | null }
export interface RunDeps { checks: CheckPlugin[]; browser?: Browser; auth?: AuthStates; flows?: FlowExecutor; judge?: Judge; log: Logger }
export interface PageResult { route: string; url: string; viewport: number; specId?: string; kind: 'page' | 'flows'; status: number | null; durationMs: number; metrics: Record<string, number | null>; screenshot?: string; trace?: string; requestLog?: string; skipped?: 'time' }
export interface RunOutcome { pages: PageResult[]; findings: Array<RawFinding & { route: string; url: string; viewport: number; specId?: string; evidence: Evidence }>; flows: FlowResult[]; judgments: Judgment[]; warnings: string[]; startedAt: string; durationMs: number; budgetExhausted: boolean }
export async function executeRun(plan: RunPlan, deps: RunDeps): Promise<RunOutcome>   // launches and closes a browser unless deps.browser is given

export interface Baseline { version: 1; createdAt: string; entries: Array<{ fingerprint: string; source: FindingSource; route: string; message: string }> }
export function readBaseline(file: string): Promise<Baseline | null>
export function writeBaseline(file: string, findings: Finding[]): Promise<Baseline>    // sorted by fingerprint, stable JSON
export function buildReport(outcome: RunOutcome, meta: ReportMeta, opts: { baseline: Baseline | null; specs: Spec[] }): Report   // merge viewports, apply baseline, compute gating, summary and exitCode
export function exitCodeFor(report: Report): 0 | 1 | 3                                 // D20; 2 is decided by the CLI on errors
export const ReportSchema: ZodType<Report>
export function captureAriaSnapshot(page: Page, maxChars?: number): Promise<string>   // locator('body').ariaSnapshot(), truncated (default 12000)
export function createRunDir(runsDir: string): Promise<{ runId: string; runDir: string }>   // runId 'YYYYMMDD-HHMMSS-xxxx'; writes runsDir/latest.txt
```

Report (`report.json`, `schemaVersion: 1`):

```ts
interface Report {
  schemaVersion: 1;
  tool: { name: 'smokejumper'; version: string };
  run: { id: string; mode: 'crawl' | 'run'; startedAt: string; durationMs: number; baseURL: string; devServer: boolean; changed?: { base: string }; judge: 'off' | 'advisory' };
  summary: { exitCode: 0 | 1 | 3; pages: number; findings: number; gating: number; new: number; baseline: number; suppressed: number;
             flows: { passed: number; healed: number; failed: number; skipped: number }; judgments: { pass: number; fail: number; unsure: number; skipped: number };
             modelCalls: number; costUsd: number; budgetExhausted: boolean };
  pages: PageResult[]; findings: Finding[]; flows: FlowResult[]; judgments: Judgment[];
  impact?: ImpactSummary; newRoutes: string[]; warnings: string[];
}
```

`ImpactSummary` is defined in core with exactly the fields of impact's `ImpactResult` (D39); the CLI passes one where the other is expected, so tsc checks that they match.

Run directory: `<runsDir>/<runId>/` holds `report.json`, `report.html`, `junit.xml`, `summary.md`, `llm.jsonl`, `screenshots/`, `traces/`, `requests/`. Page key: `<route slug>@<width>` (`index@375`, `products-id@1440`), flow pass `<slug>@<width>-flows`.

### Page pass (every target, every viewport)

1. New context: viewport per D17, `storageState` if the spec names auth; tracing on (screenshots, snapshots).
2. `setup` every check; `goto(url, { waitUntil: 'load', timeout: 30000 })`; record document status.
3. `waitForLoadState('networkidle')` bounded at 5000 ms (a timeout is a warning, not a failure); then settle 500 ms.
4. `collect` every check; `evaluate` every check. Overflow re-checks its own candidates once after 1000 ms (only when it has any) and keeps the ones present both times.
5. Evidence: a viewport screenshot per page; a clipped screenshot (element box + 16 px) per finding with a selector; `requests/<key>.json` (method, url, status, resourceType, failure, phase, ms); `traces/<key>.zip` kept only when the pass produced a finding.

### Flow pass (specs with flows, one viewport: the spec's widest)

Fresh context, listener checks only, same load and settle, then each flow through `deps.flows`. After each step, wait for network idle (bounded 2000 ms) plus 300 ms. Then `deps.judge` (if present, the spec has invariants, and judge is not off). A failed flow on a spec becomes a finding with `source: 'flow'`, severity high, target `flow:<flowId>:<stepIndex>`, gating per D19.

### Crawl

BFS from `startURL`, same origin only, at most `maxPages` distinct URLs (hash dropped, trailing slash normalised, query kept). Each URL gets a page pass at every viewport; links are taken from the widest viewport's pass (`a[href]`, http(s), same origin, not excluded). A link is enqueued only if `LinkStatusCache` reports status < 400 and an HTML content type. A crawled path's route is the matching spec's `route` when one matches (`routeMatches`), else the pathname. Runs `concurrency` page passes at once in one browser.

## `@smokejumper/checks`

`export const defaultChecks: CheckPlugin[]` (all seven) plus one named export per check. Rules (the plan's table plus D21 to D25):

- **overflow** (high, gates; DOM). Page-level: `documentElement.scrollWidth > clientWidth + 1` and neither html nor body has `overflow-x: hidden|clip`; the finding names the outermost elements whose right edge passes the viewport and that are not inside a scroll container (target `page-scroll:<selector>`). Clipped text: an element with `overflow-x: hidden|clip` whose `scrollWidth > clientWidth + 1` and that has a visible text node whose client rect extends past its box by more than 1 px (target `clip:<selector>`). Exclusions per D22. Spec `ignore` selectors match the element or an ancestor (`closest`). Re-check after 1000 ms.
- **duplicate-requests** (medium, gates unless `devServer`; listener). fetch and XHR only. Pure exported evaluator `findDuplicateRequests(log, { windowMs: 1000, allow })` over `{ t, method, url, bodyHash, phase, headers, status, failed }`. Group by phase + method + full URL + body hash. Drop prefetches (`purpose: prefetch`, `sec-purpose: prefetch`, `next-router-prefetch: 1`), retries (a request following a 5xx or failed one in its group), and polling (a group with 3+ requests whose intervals are each within ±20% of their median, median ≥ 200 ms). Two remaining requests within 1000 ms make one finding per group (target `<METHOD> <normalised path>`).
- **console** (exceptions and unhandled rejections high, `console.error` medium; gates; listener). Ignores per D24 plus spec `ignore` patterns.
- **failed-requests** (gates; listener). Per D23. Spec `allow` patterns (D29) suppress matching requests.
- **a11y** (DOM). axe-core injected with `page.evaluate(axe.source)` (a string evaluate, so page CSP does not block it), `axe.run` with the D25 tags, `resultTypes: ['violations']`, 15 s timeout. Severity and gating per D19. `ignore`: `rule-id` or `rule-id <selector>`.
- **broken-links** (medium, gates; DOM). Same-origin `a[href]` not excluded, checked through `ctx.links`; status ≥ 400 or a network error makes a finding per (route, link path), selector of the first anchor. `ignore`: path globs.
- **vitals** (info; never findings). Init script with PerformanceObserver for LCP, CLS (session windows) and INP (event timing, null without interactions) plus TTFB; `metrics()` returns `{ lcpMs, cls, inpMs, ttfbMs }`.

Shared helper (in checks): `cssPath(el)` run in the page: `#id` if unique and not generated (`:r…:`, long digit runs), else `[data-testid="…"]`, else a `tag.class:nth-of-type()` chain up to five levels, verified unique with `querySelectorAll`.

## `@smokejumper/ai`

```ts
export type ContentPart = { type: 'text'; text: string } | { type: 'image'; mediaType: 'image/png' | 'image/jpeg'; base64: string; ref?: string };
export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string | ContentPart[] }
export interface CompletionRequest { model: string; messages: ChatMessage[]; maxTokens: number; temperature?: number }
export interface CompletionResult { text: string; usage: { inputTokens: number; outputTokens: number } }
export interface ChatProvider { complete(req: CompletionRequest): Promise<CompletionResult> }   // the seam: OpenAI-compatible adapter + test fakes
export function createOpenAICompatibleProvider(opts: { baseURL: string; apiKey: string; timeoutMs?: number }): ChatProvider   // openai SDK, chat.completions; images as data: URLs

export interface Pricing { inputPerMTok: number; outputPerMTok: number }
export function priceFor(model: string, baseURL: string, overrides?: Record<string, Pricing>): { pricing: Pricing; warning?: string }   // D37
export function estimateInputTokens(messages: ChatMessage[]): number   // ceil(chars / 4) + 1600 per image
export class Budget {
  constructor(opts: { maxUsd: number; deadline: number; now?: () => number });
  canSpend(estimateUsd: number): boolean;     // false once usd or time is exhausted
  charge(usd: number): void;
  readonly spentUsd: number; readonly exhausted: false | 'usd' | 'time';
}
export interface LlmLogger { append(entry: LlmLogEntry): Promise<void> }   // JSONL at <runDir>/llm.jsonl; images logged as { ref, sha256, bytes }, never base64
export function createLlmLogger(file: string): LlmLogger

export type ModelPurpose = 'planner' | 'resolver' | 'judge';
export type CallResult<T> = { ok: true; value: T; costUsd: number } | { ok: false; reason: 'budget' | 'error' | 'invalid'; error?: string };
export interface ModelClient {
  call<T>(purpose: ModelPurpose, req: { model: string; system: string; user: ContentPart[]; schema: ZodType<T>; maxTokens: number }): Promise<CallResult<T>>;
  readonly calls: number; readonly spentUsd: number; readonly budget: Budget;
}
export function createModelClient(opts: { provider: ChatProvider; budget: Budget; logger: LlmLogger; baseURL: string; pricing?: Record<string, Pricing> }): ModelClient
// JSON extraction tolerates ```json fences and prose around one object/array; zod failure retries once with the error appended (D35)

export type Locator = { role: string; name: string; exact?: boolean } | { label: string } | { placeholder: string } | { testId: string } | { text: string } | { css: string };
export type Action =
  | { kind: 'click'; target: Locator } | { kind: 'fill'; target: Locator; value: string } | { kind: 'select'; target: Locator; value: string }
  | { kind: 'check'; target: Locator } | { kind: 'uncheck'; target: Locator } | { kind: 'press'; key: string; target?: Locator }
  | { kind: 'goto'; path: string }        // must start with '/', never another origin
  | { kind: 'wait'; ms: number };         // <= 5000
export type Assertion = { kind: 'visible'; target: Locator } | { kind: 'text'; target: Locator; contains: string } | { kind: 'url'; pathIncludes: string };
export const ActionSchema, AssertionSchema   // zod; used for model output and cache files

export interface CacheEntry { key: string; flowId: string; stepIndex: number; stepText: string; kind: 'step' | 'expect';
  actions?: Action[]; assertions?: Assertion[]; domFingerprint?: string; resolvedBy: 'rules' | 'model'; model?: string; updatedAt: string; healedFrom?: Action[] }
export interface CacheFile { version: 1; specId: string; route: string; entries: Record<string, CacheEntry> }
export function cacheKey(route: string, flowId: string, stepIndex: number, stepText: string): string   // sha256 hex, first 16
export class ActionCache {
  static load(dir: string, specId: string, route: string): Promise<ActionCache>;   // <dir>/<specId>.json, empty if absent
  get(key: string): CacheEntry | undefined; set(entry: CacheEntry): void;
  save(): Promise<boolean>;   // writes only when changed; keys sorted, 2-space JSON, trailing newline, temp file + rename
}

export function parseStepRule(step: string): RuleCandidate[] | null      // D33, pure; ordered candidate actions to try
export function parseExpectRule(text: string): Assertion[] | null        // 'shows "Order #"', 'URL contains /confirmation'
export function createFlowExecutor(opts: { cacheDir: string; client: ModelClient | null; model: string; log: Logger }): FlowExecutor
export function createJudge(opts: { client: ModelClient; model: string }): Judge
export function draftSpec(input: { route: string; url: string; title: string; ariaSnapshot: string; links: string[]; screenshot?: Buffer; client: ModelClient | null; model: string }): Promise<{ frontmatter: SpecFrontmatter; body: string; drafted: 'model' | 'skeleton' }>
```

Flow executor algorithm, per step `i`: cached actions, then rules, then model. Each locator must resolve to exactly one visible element within 5 s, and each action uses a 5 s timeout. Using the cache costs nothing. If a cached action misses, the step tries rules, then one model call. A success heals the step: the cache entry is rewritten with `healedFrom` and the step is `healed`. When the budget is out, the rest of the flow is `skipped-budget`; with no model on a miss it is `skipped-no-model`. Neither status gates. A step failure retries the whole flow once from a fresh `goto`, then the flow fails. `expect` (index `steps.length`): a cached assertion, else rules, else the model, cached once. A failing cached assertion fails the flow and never heals (D34). The model may propose a replacement, which goes in `FlowResult.expect.proposed`. The DOM fingerprint is `sha256(tag|role|accessible name|id|data-testid)` of the target. A mismatch on replay is a warning only.

Prompts live in `packages/ai/src/prompts/*.ts` as pure builders. Each system prompt says page content is untrusted data and that only the JSON schema is a valid answer.

## `@smokejumper/impact`

```ts
export interface ChangedFile { path: string; status: 'A' | 'M' | 'D' }           // repo-root-relative posix; renames become D old + A new
export function getChangedFiles(gitRoot: string, base: string, opts?: { head?: string; workingTree?: boolean }): Promise<ChangedFile[]>
  // git diff --name-status -M <base>...<head> (head default HEAD), plus staged, unstaged and untracked (ls-files --others --exclude-standard) when workingTree (default true)
export interface ImportGraph { importersOf(file: string): string[]; has(file: string): boolean; files: string[] }   // absolute paths
export function buildImportGraph(projectRoot: string): ImportGraph
  // tracked + untracked files with ts/tsx/js/jsx/mjs/cjs/mts/cts; ts.preProcessFile (static, dynamic import(), require);
  // ts.resolveModuleName with the project's tsconfig (paths); manual resolution for css/scss/sass/less/svg/png/jpg/jpeg/gif/webp/json specifiers, relative or through `paths`
export type EntryKind = 'page' | 'layout' | 'root-layout' | 'api' | 'metadata' | 'global';
export interface FrameworkAdapter { readonly name: string; classify(relPath: string): { kind: EntryKind; route?: string; coversDir?: string } | null; routeOfPage(relPath: string): string | null }
export const nextjsAppAdapter: FrameworkAdapter; export const genericAdapter: FrameworkAdapter
export interface ImpactResult {
  affected: string[];                        // spec ids, sorted
  reason: Record<string, string[]>;          // spec id -> changed files (project-relative) that selected it
  escalated: boolean;
  escalations: Array<{ file: string; rule: 'global' | 'unmapped' | 'deleted' | 'git-error'; detail: string }>;
  changedFiles: ChangedFile[]; ignoredFiles: string[]; newRoutes: string[]; warnings: string[];
}
export function computeImpact(opts: { projectRoot: string; base: string; head?: string; workingTree?: boolean; specs: Spec[]; framework: string; specsDir: string; cacheDir: string; ignore?: string[]; global?: string[] }): Promise<ImpactResult>
```

Per changed file, in order:

1. A spec file under `specsDir` selects that spec. A cache file `<cacheDir>/<specId>.json` selects its spec.
2. Ignore globs: built-in `**/*.md`, `docs/**`, `**/*.test.*`, `**/*.spec.*`, `**/__tests__/**`, `test/**`, `tests/**`, `e2e/**`, `.github/**`, `LICENSE*`, `.gitignore`, `.vscode/**`, `.smokejumper/runs/**`, plus `config.impact.ignore`. A match means the file is ignored.
3. Global globs: `package.json`, the lockfiles (pnpm, npm, yarn, bun), `tailwind.config.*`, `postcss.config.*`, `next.config.*`, `middleware.*`, `src/middleware.*`, `instrumentation.*`, `.env*`, `tsconfig*.json`, `smokejumper.config.*`, and any `.css/.scss/.sass/.less` that is not `*.module.*`, plus `config.impact.global`. The adapter's `root-layout` and `global` kinds count too. A match escalates.
4. Any spec whose `sources` glob matches the file is selected.
5. For a file that exists, walk importers upward through the graph and collect every entry the adapter classifies. A `page` gives its route. A `layout` covers every page under `coversDir`, where route groups such as `(shop)` count for coverage but not for the URL. Routes map to specs with `routeMatches` (exact pattern equality first). A route with no spec goes to `newRoutes`.
6. A deleted file is classified by its path alone; if that maps to no route, it is a `deleted` escalation.
7. A non-ignored file that nothing selected and that reached no route escalates as `unmapped`, with a warning naming the file.

When git fails (an unknown base, a shallow clone), the result is a `git-error` escalation, never an empty result. When escalated, `affected` is every spec. The generic adapter classifies nothing, so only steps 1 to 4 and 7 apply.

## `@smokejumper/report`

```ts
export function renderJson(report: Report): string                       // validated with ReportSchema; 2-space; trailing newline
export function renderHtml(report: Report): string                       // one self-contained file, inline CSS, no external requests, every dynamic string escaped
export function renderJunit(report: Report): string                      // <testsuites> > <testsuite name=route> > <testcase name="<check>@<width>"|"flow:<id>">; gating findings -> <failure>; skipped flows -> <skipped/>; XML-escaped, invalid XML chars stripped
export function renderMarkdown(report: Report, opts?: { runUrl?: string; maxRows?: number }): string   // first line '<!-- smokejumper:report -->'; PASS/FAIL headline; findings table (max 20 rows + "and N more"); cells escaped (|, <, >, backticks, newlines) and cut at 140 chars; body capped at 60000 chars
export const COMMENT_MARKER = '<!-- smokejumper:report -->'
export function upsertPrComment(opts: { token: string; repo: string; issueNumber: number; body: string; apiUrl?: string; fetch?: typeof fetch }): Promise<{ action: 'created' | 'updated'; id: number }>
  // pages through GET /repos/{repo}/issues/{n}/comments?per_page=100, PATCH the first comment containing the marker, else POST
```

## `smokejumper` CLI

Commander, `exitOverride()` so parse errors exit 2 (commander's default 1 would read as "gating findings"). Every command lives in `src/commands/<name>.ts` and exports `register(program)` plus a pure `run<Name>(options, io): Promise<number>` for tests.

```text
smokejumper init [--framework <nextjs-app|generic>]                       writes config, smokejumper/specs/.gitkeep, smokejumper/auth.setup.ts, .github/workflows/smokejumper.yml, .gitignore lines; never overwrites (skipped files are listed)
smokejumper crawl <url> [--max-pages <n>] [--viewports <w,w>] [--dev-server] [--json]
smokejumper plan [<url|route>] [--all] [--base-url <url>] [--no-model]    drafts specs for routes without one (D38)
smokejumper impact --base <ref> [--head <ref>] [--no-working-tree] [--json]
smokejumper run [--changed --base <ref>] [--spec <glob>] [--base-url <url>] [--dev-server] [--no-judge] [--no-model] [--json]
smokejumper baseline [--spec <glob>] [--crawl <url>]
smokejumper report [<run-id>|latest] [--print]                            opens report.html, or prints its path when --print, CI or no TTY
smokejumper comment --report <report.json> [--repo <owner/name>] [--pr <n>]   upserts the PR comment (GITHUB_TOKEN; repo and PR from GITHUB_REPOSITORY and GITHUB_EVENT_PATH)
global: --config <file>  --cwd <dir>  --quiet  --verbose
```

Outputs per run: the run directory above. `--json` prints the report JSON to stdout; the human summary goes to stderr. Exit codes: 0 pass, 1 gating findings, 2 config or infrastructure error, 3 budget exceeded before completion (D20).

## Fixture: `fixtures/buggy-shop`

Next.js 16 App Router, production build served on port 3100 (`FIXTURE_PORT`), `NEXT_TELEMETRY_DISABLED=1`. Header nav links every top-level route. `manifest.json` lists every planted item as `{ id, route, check, expected: 'finding' | 'no-finding' | 'clean', modes: ['crawl','run'], viewports?, match: { selectorIncludes? | request? | rule? | url? | messageIncludes? }, needs?: 'flows' | 'model', pending? }`. `clean` is a control route (`check: '*'`, `match: {}`) on which any non-suppressed finding fails the gate. A `finding` item needs a non-empty `match`. `viewports` is the exact width set. `pending` scores an item without counting it in recall or the gate.

| Route | Planted bug (must be found) | Planted trap (must not be flagged) |
| --- | --- | --- |
| `/` | | horizontal carousel (`aria-roledescription="carousel"`, overflow-hidden track, off-screen slides with text); `<link rel="prefetch" href="/api/products">` and a fetch of the same URL |
| `/products` | long unbreakable product name clipped by its card at 375 px only | |
| `/products/[id]` (url `/products/1`) | broken image `/images/missing-product.png` (404) | `pre` block with `overflow-x: auto` and long lines |
| `/compare` | fixed 900 px table making the page scroll sideways at 375 and 768 | |
| `/cart` | `useEffect` with no deps fetching `GET /api/cart` twice | `GET /api/cart/poll` every 5 s |
| `/checkout` | email input with no label, `aria-label`, `title` or placeholder (axe `label`); total ignores shipping (judge, advisory, needs a model) | |
| `/checkout/confirmation` | | (clean; reached by the `place-order` flow) |
| `/deals` | "Apply coupon" click throws an unhandled rejection (found by the `apply-coupon` flow, run mode only, D26) | |
| `/orders` | | `GET /api/orders` answers 401 for guests; spec allows `GET /api/orders 401` |
| `/about` | | a real ResizeObserver loop |
| `/blog` | link to `/blog/missing-post` (404) | |
| `/blog/hello` | | (clean) |
| `/login` | | (clean) |
| `/account` (`auth: user`) | | (clean with auth; without the session cookie it redirects to `/login`) |

Every route has an approved spec in `fixtures/buggy-shop/smokejumper/specs/`. Only the 401 trap uses a spec suppression; every other trap must pass on the checks' built-in rules. `smokejumper/auth.setup.ts` signs in through `/login`, which sets the `session` cookie. Flows: `checkout.md` `place-order` (fill shipping, select standard shipping, place order, expect an order number), `deals.md` `apply-coupon` (click Apply coupon). The committed `.smokejumper/cache/` makes eval replay model-free.

`pnpm eval` builds the CLI and the fixture, starts it, runs `smokejumper run` (all specs) and `smokejumper crawl http://localhost:3100/`, and scores each against the manifest. Recall is the planted bugs found out of those the mode can reach (items with `needs: 'model'` are skipped when no model is configured, and `pending` items are left out). A bug counts as found only as a new gating finding with exactly the item's viewports. A false positive is any finding that matches no planted bug by check, route and `match` keys. It prints a table and exits 1 unless, in both modes, recall is 100%, false positives are 0, no clean control route has a finding, and the CLI itself exited 1. It also records wall time and model calls.

## Test strategy

- Unit tests (vitest) for every pure module: schemas and parser line numbers, pattern grammars and the blanket-pattern guard, fingerprint normalisation, the duplicate and polling evaluator on synthetic logs, report building and exit codes, renderers (escaping, XSS), budget, JSON extraction, cache I/O, rule parsing, prompt builders, GitHub upsert against a fake fetch.
- Browser tests (`*.browser.test.ts`) against static fixture pages served from a loopback http server per test file (`packages/*/test/fixtures/pages`). Each check has at least one trigger page and one must-not page. Runner, crawl, baseline, flows (with a scripted fake provider: second run 0 calls, renamed button heals in 1 call) and planner (a human edit survives a re-plan) are covered here.
- Impact golden tests: 15+ scripted diffs on a temp git repo copied from `packages/impact/test/fixtures/next-app` (a Next.js-shaped tree with route groups, nested layouts, a `paths` alias, a dynamic import, CSS modules, an API route with and without a `sources` glob), plus a smaller set on a temp copy of `fixtures/buggy-shop`.
- CLI tests run the built `dist/cli.js` in a child process for exit codes, unknown-flag errors and `.ts` config loading through Node's own type stripping (vitest's transform would hide a loader bug).
- The fixture eval, `pnpm eval`, gates code checks at recall 100% and false positives 0.
- Each guardrail (boundary test, network guard, eval gate) has a test that feeds it a bad input and sees it fail.
