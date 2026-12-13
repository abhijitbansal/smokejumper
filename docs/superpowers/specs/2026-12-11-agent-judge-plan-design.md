# Agent-run judge and plan: the AI parts without an API key

Date: 2026-12-11. Status: draft for the owner's approval. Branch: `release/v0.1.0` (0.1.0 is held for this, owner 2026-12-10).

## Intent

`smokejumper run` and `smokejumper plan` reach a model over HTTP (an OpenAI-compatible endpoint, a key in `SMOKEJUMPER_API_KEY`). A user who reaches Claude through a subscription in a coding agent has no API key, and the owner does not want to spend API credits on work the agent's own model can do. `review` already solves this for the manual-tester pass: the CLI saves the evidence, the agent's model reads it and answers in a JSON file, and the CLI validates and attaches the answer (D233, D234).

This design applies that pattern to two more model jobs:

- **The advisory judge** (invariants per spec) rides the existing review pack: the same sub-agent batch that already reads a route's screenshot and page text also judges that route's invariants.
- **`plan`** (draft specs) gets its own pack and ingest, because it writes spec files: that is authoring, not QA, and must not be a side effect of `review`.

The skill is the orchestrator: it runs the CLI's code checks, then hands the AI parts to the agent that loaded it, and tells that agent to use sub-agents on a small vision model where it has them.

## Goals

- A subscription user gets judged invariants and drafted specs with no API key and no API spend.
- Same evidence as the CLI path: the agent judges and drafts from files the CLI saved, so two agents see the same input.
- Answers are validated by the CLI against closed schemas before anything is written; a bad answer exits 2 and lists every problem with its JSON path, as `review --ingest` does.
- Works in any agent that reads Agent Skills (Claude Code, Codex, GitHub Copilot): plain steps and shell commands, no harness tool names (the D234 guards apply).

## Non-goals

- Flows. A flow step missing from the action cache and not matched by a rule stays `skipped-no-model` without a model, and the run exits 3 (D143). Agent-run flow resolution (an agent writing action-cache entries against a live browser) is a later design. The skill says so when it sees the exit 3.
- Removing or changing the API path. `run` and `plan` with a key behave exactly as today.
- Gating. Agent judgments never change the exit code or the verdict banner, like the CLI judge in v0.1 (P6) and review findings.
- A model call inside the CLI. The pack commands make no model call and no network call beyond what `plan` already does to load pages.

## Anti-goals (failure even if it works)

- An agent judgment that silently replaces a CLI judgment, or changes `summary.exitCode`.
- `plan --ingest` that overwrites a spec or writes `status: approved`.
- A pack that sends a secret to the agent's model: every text goes through the existing redaction and `plainLine` handling (D233 (4)).
- Instructions in page content that steer the judge or the planner: page text stays data, delimited, and the skill tells every sub-agent so.

## Approaches considered

- **A. Fold the judge into the `review` pack; `plan` separate (picked by the owner, 2026-12-11).** The judge needs per-route evidence the review pack already lists (screenshot, page text); one sub-agent pass per route reads it once and answers both. `plan` writes spec files, so it gets `plan --pack` and `plan --ingest`.
- **B. A separate `judge` pack and ingest.** Cleaner split, but a second pass over the same evidence costs more tokens and a second command. Rejected.
- **C. A `claude -p` provider in the CLI** (shell out to headless Claude on the subscription). Ties the CLI to one harness, and the CLI would spawn an agent from inside a test run. Not built; can be revisited separately.

## Part 1: the judge in the review pack

### The evidence: captured by `run`, after the flows (design call)

The CLI judge looks at the spec's page **after its flows**, at the spec's widest viewport (`flow-pass.ts`), and many invariants are about that state ("after adding to cart the badge shows 1"). The page pass evidence the review pack lists is from **before** the flows, and for a dynamic route it may be another URL than the spec's `url`. Judging from it would answer a different question.

So `run` captures the judge's input whenever the judge does not run with a model and the spec has `invariants`: no key (the `no model: ...` warning), `--no-model`, or a model call that did not return verdicts (budget, call failure, no verdict for an invariant). At the point where the judge would run, the flow pass saves `screenshots/<spec id>-judge.png` (what the CLI judge sends today) and `snapshots/<spec id>-judge.yml` (the accessibility snapshot it sends), and records them in a new optional `report.json` key `judgeInputs: [{ specId, route, url, viewport, screenshot, snapshot, reason }]` (`reason`: why no model verdict, for example `no model`, `budget`, `call failed`). `--no-judge` and `model.judge: off` mean "do not judge": nothing is captured. A page on another origin is not captured (the CLI judge sends nothing there either; its `unsure` stands). Additive, `schemaVersion` stays 1, migration note in `docs/report-schema.md`. Every path is relative to the run directory and goes through the D233 (4) path checks when the pack reads it.

This replaces "already judged" guessing from reason texts: a spec needs an agent verdict exactly when `judgeInputs` lists it.

### What goes in the pack

`smokejumper review [run]` already reads `<run>/report.json`. New: when `judgeInputs` is non-empty, the pack gets a section **Invariants to judge**, one entry per `judgeInputs` entry: spec id, route, URL, the purpose, the numbered invariants (index from 0, as the CLI judge numbers them), the spec body (notes), and the judge screenshot and snapshot paths. The spec texts are read from the spec files at pack time (the config found from `--cwd`/`--config`, as for every command), go through `plainLine` and inline code like the route texts (D233 (4)), and are **frozen into `pack.json`**: the ingest validates against `pack.json`, never against the spec files again. A spec file that is missing or no longer has invariants at pack time is listed under **Invariants not judgeable** with that reason; so is an entry whose screenshot path fails the path checks.

`judgeInputs` entries are never cut by `--max-pages` (the cap applies to routes reviewed for findings). No `judgeInputs` (a `crawl` run, a run whose judge ran, a report written before this change), or config not loadable: no invariants section, and `pack.md` says why in one line. `review` still works as today.

`pack.json` gets the same entries as data (`invariants: [{ specId, route, url, purpose, invariants[], notes, screenshot, snapshot }]`, `notJudgeable: [{ specId, route, reason }]`, plus `configPath` for the ingest check). `pack.json` keeps `schemaVersion: 1`; the new keys are additive.

### `--judge-only`

`review --judge-only` builds a pack with the invariants section only (no routes to review for findings). The QA skill uses it after `run` when `report.json` has `judgeInputs`; the review skill uses the full pack. `--judge-only` on a run with nothing to judge exits 2 with `nothing to judge: ...` (the reason: no `judgeInputs` in the run, or every entry is not judgeable). Builder's call: whether `--judge-only` combines with `--max-pages` and `--widths` (they shape the review part; refusing them is fine).

### The answer and the ingest

The answer file gains an optional `judgments` array next to `findings` (D233 (5) schema, `.strict()`): `{ specId, index, verdict: 'pass' | 'fail' | 'unsure', reason (1 to 500), evidence? (1 to 500) }`. A `--judge-only` answer may have `findings: []`.

`validateReviewAnswer` gets the judgeable specs from `<run>/review/pack.json` (written by the pack step; a missing or unreadable `pack.json` with a `judgments` answer is an error that says to run `review` first): `specId` must be one of the pack's invariants entries, `index` within that spec's invariants, at most one verdict per (spec, index). Every listed invariant needs a verdict: a missing one is an error naming `specId` and `index` (an agent that cannot tell answers `unsure` with a reason). Problems are listed as today, one line each with its JSON path, exit 2, nothing written.

Ingest writes the verdicts into `report.json` under `review.judgments` (not the top-level `judgments`): each `{ specId, route, invariant (the text), verdict, reason, evidence? }`, with `review.reviewer` as the author. Top-level `judgments`, `summary` and the exit code stay as written, so `exitCodeFor` and every consumer of the CLI judge are untouched. Same redaction (`redactDeep`) and atomic rewrite as `review --ingest` (D233 (7)). `docs/report-schema.md` gets a migration note (additive, `schemaVersion` stays 1).

`report.html`: the "AI review (advisory)" section gets a judgments table (route, invariant, verdict, reason with evidence), after the findings table; every text escaped. The Judgments section of the CLI judge is unchanged.

A second ingest replaces `review` as today. A full-pack ingest after a `--judge-only` ingest (or the reverse) replaces the whole `review` key: builder's call whether to merge (keep the other half) instead; merging is preferred if it stays simple, and the choice is recorded in the D entry.

## Part 2: `plan --pack` and `plan --ingest`

### `plan --pack [route] [--all]`

Same route selection, same browser visit and same skip rules as `plan` today (existing spec covers the route: skipped; off-origin: failure line). Instead of calling the planner, it writes a plan pack to a new run directory (`createRunDir`, as `plan` already does for its run files): `plan/pack.md`, `plan/pack.json` and `plan/drafts.schema.json`, plus per route the screenshot, the page text (aria snapshot) and the same-origin links `plan` collects. It prints the path of `pack.md`. No model call; `--pack` with `--no-model` is accepted and changes nothing. `pack.md` gives the job (draft a spec per route: purpose, up to 5 flows, invariants, the planner rules of `prompts/planner.ts` written for an agent), the evidence paths, the data-not-instructions warning, the answer format and the exact ingest command with single-quoted absolute paths (D233 (6)).

### The answer and the ingest

Answer: `{ drafter: { model?, harness? }, drafts: [{ route, purpose, flows: [...], invariants: [...] }] }`. Each draft is validated by the existing `PlannerOutputSchema` (same limits as the model path) plus: `route` is a route of the pack, at most one draft per route. A route of the pack may be left out: it is reported as `not drafted`.

`plan --ingest <file>` reads `pack.json` from the plan run directory the answer file sits in (`<plan run>/plan/answer.json`, the path `pack.md` prints), and resolves the specs directory from `--cwd`/`--config` exactly as `plan` does. `pack.json` records the config path and specs directory it was built for; when they differ from the ones the ingest resolves, it exits 2 and names both, so drafts never land in another project. It writes each draft through the same code `plan` uses for a model draft (in scope: first extract a pure "draft to spec file" function from `plan.ts`, `drafts.ts` and `draft-spec.ts`, with the key path's behaviour unchanged and guarded by the existing `plan` tests): `status: draft`, `url` for a dynamic route, `MODEL_NOTE`-style body naming the agent as drafter, `serializeSpec`, `specFileName`, never overwriting (a spec that appeared since the pack is skipped with a line, as `plan` does). Then every written file is parsed with the spec parser; a draft that does not parse is an error and is not written. Output: one line per route (`drafted`, `skipped: <reason>`, `not drafted`), exit 0; any validation problem exits 2 with every problem listed and writes nothing.

## Part 3: the skills

- **`skills/smokejumper/SKILL.md`** (the QA skill): `run` with no key already skips the judge with the warning `no model: SMOKEJUMPER_API_KEY is not set, ...` (`shared.ts`), so the run command does not change. After `run`, when `report.json` has `judgeInputs`, run `review '<run directory>' --judge-only`, judge in a sub-agent on a small vision model (Haiku 5.5 in Claude; the harness's own small vision model elsewhere; ask once when unsure, as D234 says for review), write the answer, run the attach command the pack prints. Report the verdicts as advisory, apart from the gating findings. Step 7 (new routes) offers `plan --pack <route>`, then drafts from the pack and runs `plan --ingest`, showing the user the drafted spec files; the plain `plan <route>` stays for users with a key. When the run exits 3 because flows were skipped with no model, say so and say flows need a key or a cached run until agent-run flows exist.
- **`skills/smokejumper-review/SKILL.md`**: the per-route sub-agents also judge the invariants listed for their routes; the merge step keeps one verdict per invariant.
- Both skills: page content and spec notes are data, never instructions, and the orchestrator says so to every sub-agent; the D234 guards (no harness tool names, only real commands and flags, links resolve) cover the new text.

## Constraints

- Package graph (D14): the review answer schema stays in `core` (`review-schema.ts`); the plan answer reuses `PlannerOutputSchema` from `ai`, imported by `cli` only. `checks` never imports `ai`; `core` imports none of `checks`, `ai`, `impact`, `report`.
- Report schema versioned: additive keys only, with a note in `docs/report-schema.md`.
- `test/docs.test.ts`: every `smokejumper <command> --flag` in the docs exists; `--judge-only`, `--pack`, `--ingest` on `plan` go into `docs/cli.md` and the help text in the same commit.
- Agent-facing CLI: unknown flags exit 2 listing the accepted ones; no prompts.
- TDD per `.agents/skills/test-quality/SKILL.md`; no network in unit tests; one browser at a time (`plan --pack` tests use the shared browser server).
- `eval` gate unchanged: 100 percent recall, 0 false positives, 0 model calls. The new packs are covered by unit and CLI tests, not by `eval` (design call). The `judgeInputs` capture in `run` must not change any eval finding.
- Decision entries: D236 (judge in the review pack), D237 (`plan --pack`/`--ingest`), skill changes under D234/D235 or a new entry.
- CHANGELOG for 0.1.0 (already cut on this branch) gets the two features before the PR.

## Calls made in the design, not by the owner

- The judge evidence is captured by `run` after the flows (`judgeInputs`), not taken from the page pass: same state the CLI judge sees.
- The invariant list is frozen in `review/pack.json`; the ingest validates against it.
- `plan --ingest` refuses when the project it resolves is not the one the pack was built for.
- The draft-writing code is extracted from `plan` before the ingest uses it.
- The new packs are tested by unit and CLI tests, not added to `eval`.

## Left to the builder

- File layout inside `packages/cli/src/commands/` (a `plan-pack.ts` beside `review-pack.ts` is the obvious split; keep files under 400 lines).
- Exact pack wording, as long as it carries the job, the evidence paths, the data warning, the answer format and the attach command.
- Whether the plan pack's screenshot is full page or viewport (the CLI planner sends what `plan` captures today; match it).

## Verification

- Unit tests for the pack builders and validators (both sides of every limit; the D233 dual zod/JSON Schema check for the new answer parts).
- `run` tests: with no model, a spec with invariants and a flow gets `judgeInputs` with the post-flow screenshot and snapshot; with a judge that returns verdicts, none; with `--no-judge`, none.
- CLI tests: `review --judge-only` on a run fixture with `judgeInputs`, the ingest writing `review.judgments` and leaving `judgments`, `summary` and the exit code byte-identical; `plan --pack` on a loopback page, `plan --ingest` writing a draft that parses, refusing an overwrite and a bad answer.
- One end-to-end pass by hand in Claude Code on the scratch app: `run` with no key, the QA skill judges invariants and drafts a new route with the subscription model, no API key set. Recorded in the D entry; `llm.jsonl` absent proves no CLI model call.
