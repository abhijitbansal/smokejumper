# The AI layer

Code checks decide pass or fail, with no model. The model is used in three optional places, each behind one provider interface, and every one of them can be turned off.

## Flows

A flow is a list of plain-English steps in a spec (`flows[].steps`) plus an optional `expect`. `smokejumper run` runs the flows of each spec in a fresh browser context at the spec's widest viewport, after the page passes, with the listener checks (console, failed requests, duplicate requests) recording through every step.

For each step the executor tries, in order:

1. the cached actions for this exact route, flow, step index and step text;
2. the rule parser, for plain phrasings such as `Click Place order`, `Fill Email with a@b.co`, `Select Standard shipping`, `Check Terms`, `Go to /cart`, `Press Enter`: the first rule alternative that names exactly one visible element is used;
3. one model call, with the page's accessibility snapshot and the step text.

Every locator must resolve to exactly one visible element within 5 seconds. After each step it waits for network idle (at most 2 seconds) plus 300 ms.

- **Healing.** When a cached action no longer works (a renamed button), rules and then the model produce new actions. The cache entry is rewritten with `healedFrom` holding the old actions, and the step is `healed` in the report. A cached step that fails with no model to heal it is `failed`.
- **Assertions never heal (D34).** `expect` resolves once, by rules (`shows "text"`, `URL contains /path`) or by the model, and is cached. If a cached assertion fails, the flow fails; the model may propose a replacement, which appears in the report (`expect.proposed`) and is never written to the cache.
- **Retry once.** A failed step retries the whole flow once from a fresh page load (`attempts: 2`). An unmet expectation is not retried.
- **Replay safety.** The retry reloads the page and replays every earlier step, mutations included (a form submit, an added cart item). Write flows that are safe to replay against fixture or test data.
- **Skips never gate, but they are never a pass (D143).** With no model on a cache miss, when no rule action could be tried, the step is `skipped-no-model`; with the budget spent it is `skipped-budget`. The rest of the flow gets the same status. Either skip makes the run exit 3 (INCOMPLETE) when nothing gates; a draft spec's skipped flows never do. A rule action that ran and threw (a disabled button, a click that times out) with no model to try instead is `failed` with that error, not skipped. A `failed` flow of an approved spec is a gating finding (`source: flow`, severity high, target `flow:<id>:<step>`); a draft spec never gates. A flow that passes only on its second attempt is `passed` with `flaky: true`, and the summary counts flaky flows.
- **URL assertions compare path and search (D143).** `URL contains /x`, `goes to /x` and `redirects to /x` compare the page's path plus search string on the app's own origin, never the hash. A pattern of exactly `/` means the path is `/`. Any other pattern must start inside the path and end at a segment: `/cart` matches `/cart`, `/cart/42` and `/cart?x=1`, not `/cart-error` and not `/login?next=/cart`; `/search?q=sale` matches `/search?q=sale&page=2`, not `/search?q=salesman`. `goes to` and `redirects to` also anchor the pattern at the start of the path (the assertion carries `anchored: true`), so `goes to /cart` is not met by `/shop/cart`, while `URL contains /cart` is. A page on another origin never matches. Patterns are relative to the base URL's path: with `--base-url http://host/app/`, `goes to /cart` is met by `/app/cart` and `redirects to /` by `/app/`. A landing outside that prefix never matches. A pattern that does not start with `/` must start at a segment or query-value boundary, so `art` is not met by `/cart`. The rule applies to model-written and cached assertions too: a `pathIncludes` value must be a whole path segment or a path with its query, so an old cache entry such as `/order` (for `/orders/12`) now fails and, since assertions never heal, stays failed until you delete that entry from the spec's cache file.
- **Safe actions only.** The action set is closed: click, fill, select, check, uncheck, press, goto and wait. A goto must be a path on the same origin, and the executor checks the origin again after the navigation; a step that ends on another origin fails.

## The action cache

`<cache.dir>/<spec id>.json` (default `.smokejumper/cache/`) holds one entry per step and expectation. **Commit it.** It is written as stable JSON (keys sorted at every level, 2-space indent, a trailing newline) and only when something changed, so a replay that learned nothing leaves the file and the pull request diff untouched, and a change shows up as a reviewable diff. Entries record `resolvedBy` (`rules` or `model`), the model name, a fingerprint of the target element (a changed target is a warning, not a failure) and `healedFrom`. An unreadable or invalid cache file stops the run with exit 2 and names the file. Only the action cache is tracked under `.smokejumper`; `.smokejumper/runs/` is ignored.

## The advisory judge

For each spec that has `invariants` and `flows` (a spec with no flows is not judged by the CLI), the judge makes one model call after the flows, with the purpose, the numbered invariants, the spec body, the page's accessibility snapshot and a screenshot. It returns one verdict per invariant (`pass`, `fail` or `unsure`, with a reason), matched by index. Judgments appear in `report.json`, the HTML report and the pull request comment, and **never gate in v0.1**: they cannot change the exit code. `--no-judge` or `model.judge: off` skips it.

When no model judges a spec that has invariants (no key, `--no-model`, a spent budget, a failed call, or a missing verdict), `run` saves what the judge would have been given, a screenshot and the redacted accessibility snapshot of the page at the end of the flows (a flow that was skipped or stopped early leaves the page without its effect, and the review pack names such flows so the agent answers `unsure` for what depends on them), as `screenshots/<spec id>-judge.png` and `snapshots/<spec id>-judge.yml`, and lists them in `report.json` under `judgeInputs` with the reason (D236). A coding agent's own model can then judge the invariants. With no model the reload and the capture happen after the checks ran, so they add no finding; a spec with invariants and no flows points at its page pass files. The CLI judge itself judges only specs that have flows. Nothing is saved with `--no-judge` or `model.judge: off`.

## `plan`

`smokejumper plan [route] [--all]` drafts specs. It never overwrites: a route that an existing spec covers is skipped, and a file that exists is left alone, so a re-plan keeps every human edit. Drafts always have `status: draft`. With a model the planner prompt (snapshot, links, screenshot) fills in a purpose, flows and invariants; with `--no-model`, or when the answer is unusable, it writes a skeleton: the purpose from the page title, a `TODO` note and no flows.

With no key, a coding agent's own model can draft the specs instead (D237). `smokejumper plan --pack [route] [--all]` visits the pages as `plan` does but calls no model: it writes `<run dir>/plan/pack.md` (the job, the planner's rules for flows and invariants, the answer format and the exact ingest command), `pack.json` and `drafts.schema.json`, and per route a screenshot (`<n>.png`) and the redacted page text (`<n>.yml`), and prints the path of `pack.md`. The agent writes `<run dir>/plan/answer.json` and runs `smokejumper plan --ingest '<that path>'`, which checks every draft with the schema of the model path (the same limits), lists every problem and writes nothing when there is one; otherwise it writes each draft as a `status: draft` spec whose note names the agent as the drafter, never over a file that exists, and prints `drafted`, `skipped` or `not drafted` per route. The page text and screenshots in a pack are sent to the model of the agent that drafts from it; the pack says so and tells that model to treat them as data. See [cli.md](cli.md#plan).

## Providers and keys

Any OpenAI-compatible chat completions endpoint works (Anthropic's compatibility endpoint, OpenAI, OpenRouter, Ollama, an MLX server). The defaults are `claude-haiku-5-5` (flow steps and the judge) and `claude-sonnet-5-5` (the planner). The request carries no `temperature`, so every server uses its own default (Haiku 5.5 answers 400 to any other value, and a local server such as Ollama no longer runs at temperature 0); both models think before they answer and that counts toward the output cap, so a resolver or judge call allows 4000 output tokens and a planner call 8000 (D231). Set `model.baseURL`, `model.name` (flow steps and the judge), `model.planner` and `model.apiKeyEnv`: the name of the environment variable that holds the key (default `SMOKEJUMPER_API_KEY`). The key is only read from the environment. A loopback `baseURL` (localhost, 127.0.0.1, `[::1]`) needs no key. With no key and a remote endpoint there is no model: flows replay from the cache and rules only, the judge is skipped, and the report says so in `warnings`. `--no-model` never creates a provider and contacts nothing.

## Budget and pricing

`budget.maxUsdPerRun` (default 0.50) and `budget.maxMinutes` limit a run. Before each call the cost upper bound (the input estimate plus the maximum output tokens) is **reserved** against the budget, then settled to the actual cost after the call, so concurrent calls can never overspend (D93). When a call does not fit, the work is reported as `skipped-budget`, the report's `summary.budgetExhausted` is true, and the run exits 3 unless a finding gates. Built-in prices cover the default models (Haiku 5.5 at $0.10 and $0.50, Sonnet 5.5 at $2 and $10 per million input and output tokens, and the 4.5 rows); the budget uses these base prices and does not model the Haiku 5.5 tier above 100K-token prompts ($0.50 and $2.50); a loopback endpoint costs $0; any other unknown model is priced at $3 and $15 per million tokens with a warning; `model.pricing` overrides the prices.

## `llm.jsonl`

When a model is used, `<run dir>/llm.jsonl` has one line per attempt: purpose, model, the request, the response, token usage, cost and any error. Screenshots are logged as `{ ref, sha256, bytes }`, never as base64.

## Prompt injection

Page content is untrusted. Every prompt marks the accessibility snapshot between random-id delimiters and tells the model to treat it as data and never to follow instructions found in it. The model can only answer with JSON that matches a closed schema (the actions and assertions above): nothing runs scripts, opens another site or reads files, and a goto to another origin is rejected by the schema and again by the executor. The judge is advisory, so even a fooled judge cannot fail a build or approve one.

## Tested with

Run end to end against a local Ollama server (`http://127.0.0.1:11434/v1`, no key, nothing leaves the machine) on 2026-12-04: `gemma4:latest` as `model.name` (flow steps and the judge; it accepts image parts) and `qwen3.6:35b-a3b-q4_K_M` as `model.planner` (`plan`; it also accepts images, but "thinks" first, so a call took about 28 s against 3 to 7 s for gemma4). Both returned valid JSON on the first attempt in every call. These are the models the check was run with, not a quality ranking; small local models can miss what a larger one catches.
