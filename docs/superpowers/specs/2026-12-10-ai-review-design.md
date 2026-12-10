# AI review mode: a tester's eye on top of the code checks

Date: 2026-12-10. Status: approved by the owner's decisions of 2026-12-10 (see Decisions taken), built on `feat/v0.1`.

## Intent

The code checks catch what a rule can describe: overflow, console errors, failed requests, axe violations, broken links. A manual tester catches more: copy that reads wrong (typos, grammar, placeholder text, a date in the wrong format, a heading that contradicts the page), a layout that is technically inside the viewport but looks broken (overlap, misalignment, a card cut in half, an empty section), confusing UX (two buttons with the same label going to different places, a dead end), and pages that disagree with each other (a product called two names). The owner's words: "does the wording look ok, or just how a manual tester's brain looks at a site to see issues".

AI review mode adds that second pair of eyes. The deterministic run still decides pass or fail; the model only adds advisory findings, in the same report.

## Goals

- One flow a user can follow in any coding agent (Claude Code, Codex, GitHub Copilot, others): run the code checks, then have the agent's own model review every page like a manual tester, then see both in one report.
- No API key needed when an agent does the review: the agent's model reads files the CLI saved.
- Repeatable inputs: the CLI saves what the reviewer reads (screenshots and page text), so two reviewers see the same evidence.
- The cheap model does the bulk work: Haiku 5.5 (`claude-haiku-5-5`) by default in Claude; the skill tells other harnesses to use their small vision model, and to ask the user when unsure.

## Non-goals

- AI findings never gate. No flag makes them gate in this version.
- No new model call inside the CLI for review (that is the "model call" option the owner did not pick). A CI job without an agent gets the pack, not a review.
- No crawling or clicking by the model. It reviews what the deterministic run captured.

## Anti-goals (failure even if it works)

- A review that repeats the code-check findings back. The pack lists them so the reviewer skips them.
- Findings with no evidence. Every finding names its route and quotes the text or names the screenshot.
- A skill that only works in Claude Code (Claude-only tool names, plugin-only paths).
- Secrets in the pack or the report: page text goes through the existing redaction.

## Decisions taken (owner, 2026-12-10)

1. Shape: skill plus a CLI review pack (not skill-only, not a CLI model call).
2. Gating: advisory only.
3. Model defaults: `model.name` becomes `claude-haiku-5-5` and `model.planner` becomes `claude-sonnet-5-5`; built-in prices for both are added (Haiku 5.5: $0.10 input, $0.50 output per MTok for prompts up to 100K; Sonnet 5.5: $2 and $10). The 4.5 entries stay for users who pin them. Builder's call, forced by the new models: Haiku 5.5 rejects any non-default `temperature` (the provider sends `temperature: 0` today) and both models think by default, which counts toward `max_tokens`; so the provider sends `temperature` only when a caller sets one, and the per-call output caps rise.
4. Testing: allowed against the live abhijitbansal.com and a throwaway copy of `~/projects/foundry`.

## Approaches considered

- **A. Skill only.** The agent opens screenshots and fetches pages itself. Smallest change, but no page text is saved (wording review needs it), every harness gathers different evidence, and nothing lands in the report. Rejected.
- **B. Skill plus CLI pack and ingest (chosen).** The CLI saves page text, writes a self-contained review pack, and validates and attaches the agent's findings to the report. Works in any harness that can read files and images; the report shows both halves.
- **C. B plus a CLI model call.** Also works in CI without an agent, but needs a key, a new prompt and budget path, and is the part most likely to produce noise. Deferred.

## Design

### 1. Page text is saved with every page pass

Each `page` pass writes the page's accessibility snapshot (`page.locator('body').ariaSnapshot()`, which carries the visible text with roles and headings) to `snapshots/<key>.yml` in the run directory, capped at 50,000 characters with a `[truncated]` marker and a 10 s timeout (like the screenshot), passed through the existing URL and credential redaction first. `pages[].snapshot` (optional string, a path relative to the run directory) points at it. Flow passes do not save one. A snapshot failure adds a warning and never fails the page. This is an additive report-schema change (schemaVersion stays 1) with a note in `docs/report-schema.md`.

### 2. `smokejumper review [run]` writes a review pack

`run` is a run directory or `latest` (default `latest`, resolved like `report latest`). It reads `report.json` and writes `<run>/review/`:

- `pack.md`: self-contained instructions any agent can follow without the skill: what to look for (the tester's checklist), what not to report (the code-check findings, listed per route), the evidence per route (URL, screenshot paths for the chosen widths, snapshot path), the answer format, and the ingest command.
- `pack.json`: the same evidence as data.
- `findings.schema.json`: the JSON Schema of the answer.

Routes are de-duplicated (one entry per route, several widths). Default widths: the smallest and the largest in the run. `--max-pages <n>` caps routes (default 25; the pack says how many were left out). Prints the pack path on stdout. Exit 0; exit 2 when the run or its `report.json` is missing, or has no page with a screenshot.

### 3. `smokejumper review [run] --ingest <file>` attaches the findings

Validates the agent's answer (a closed schema, unknown keys rejected, every error listed, exit 2 on any error), redacts its text fields, and writes it into `report.json` as an optional top-level `review` object: `{ reviewer: { model?, harness? }, ingestedAt, findings: [...] }`. Each finding: `route` (must be a route in the run), `viewport?` (a width in the run), `category` (`wording`, `visual`, `layout`, `ux`, `content`, `consistency`, `accessibility`, `other`), `severity` (`high`, `medium`, `low`), `confidence` (`high`, `medium`, `low`), `title`, `detail`, `evidence` (quoted text or a screenshot path), `suggestion?`. Re-ingesting replaces the previous review. Then it re-renders `report.html` with an "AI review (advisory)" section after the judgments. `summary.md` stays the deterministic summary: it is the PR comment body, and re-rendering it needs the run's draft texts, which a later command no longer has. The exit code of the run is never changed; `summary` counts are unchanged. Report-schema note added.

### 4. The skills

- New `skills/smokejumper-review/SKILL.md` (Agent Skills format: `name`, `description` frontmatter; no harness-specific tool names), with `references/checklist.md` (the tester's eye) and `references/answer.md` (format and an example). The skill runs the CLI the project installed (`npx --no-install smokejumper`, which never fetches from npm), or a path the user gives. Steps: check for another browser run; run the code checks (`crawl <url>` for any site, or `run` in a project); `npx smokejumper review`; read `pack.md`; review each route's screenshots and snapshot, fanning out to sub-agents on a small vision model when the harness supports it (Claude: Haiku 5.5; elsewhere the harness's small vision model; ask the user once when unsure); merge and de-duplicate with the main model; write the answer file; `npx smokejumper review --ingest <file>`; report the deterministic verdict and the advisory list separately; never change code for an AI finding without the user's yes.
- The existing `skills/smokejumper/SKILL.md` gets one line pointing to the review skill.
- The skill and the guide say plainly that page text and screenshots go to the reviewing model.
- Screenshots are viewport-only (the page pass does not take full-page shots), so the checklist takes wording from the snapshot and visual findings only from what the screenshots show.
- `docs/review.md`: the user guide (both halves, the commands, where each harness loads skills from, cost notes).

### 5. Docs and guards

`docs/cli.md` documents `review` and its flags (test/docs.test.ts guards them); README lists the command; `docs/ai.md` and `docs/config.md` show the new model defaults. Decisions D231 (model defaults), D232 (page text capture), D233 (review pack and ingest), D234 (the harness-agnostic review skill).

## Left to the builder

File layout inside packages, helper names, the exact pack wording, the HTML styling of the new section (match the judgments table), test fixtures (a loopback site with a typo, a placeholder and a duplicated label is a natural fixture for the field test, not for unit tests: the unit tests assert the pack and the ingest contract, never a model's opinion).

## Verification

- Unit and browser tests for the snapshot capture, pack builder, schema validation, ingest and rendering; full gates and eval unchanged (0 model calls).
- Field test by the controller: crawl abhijitbansal.com, build the pack, review it in Claude Code following the skill with Haiku sub-agents, ingest, read the report. Repeat in a throwaway copy of foundry with `init`, `plan`, `run`, `review`. Codex and Copilot runs are not part of this verification (they bill the owner's accounts); the skill is checked for portability by a guard test (no harness-specific tool names, valid frontmatter).
