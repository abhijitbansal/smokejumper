# smokejumper

## 0.1.0

### Minor Changes

- 8f10b66: First release. smokejumper is a QA agent for web apps: code checks decide pass or fail, a model is used only for cache misses and advisory judgments, and a pull request tests only the specs its diff touches. It needs Node.js 22.18 or later.

  - CLI commands `init`, `crawl`, `run`, `baseline`, `report`, `review`, `impact`, `plan` and `comment`, with exit codes 0 (pass), 1 (gating findings), 2 (config or infrastructure error) and 3 (the run did not complete: the time or model budget ran out, a check threw on a page, or a flow of an approved spec had nothing to run it with).
  - Seven code checks: layout overflow, console errors, failed requests, duplicate requests, accessibility (axe-core), broken links, and Core Web Vitals (recorded, never gating). A page that does not load, or lands on a login page or another origin, is a gating `page` finding, and a defect that a page template repeats is one row in the report and the pull request comment.
  - Page specs in `smokejumper/specs/*.md`, with per-check suppressions that carry a reason, and a baseline so known findings stop gating. `baseline` merges by route and can prune.
  - Spec flows that run plain steps by rule and cache what a model resolves, an advisory judge for invariants that never gates, and `plan` to draft specs.
  - Config for protected previews and other hosts: `http` (headers, basic auth, invalid TLS certificates), `apiOrigins` and `loginPaths`.
  - `run --changed` with a precise impact map for Next.js App Router and Astro, and a coarser one for every other framework; new routes get a draft spec in the run directory.
  - An AI review mode that never gates: `review` writes a review pack (screenshots, page text and the code findings of each route) for a coding agent's own model to review like a manual tester, and `review --ingest` validates the agent's answer and adds an "AI review (advisory)" section to `report.html`. It makes no model call itself.
  - Judging invariants without an API key: when a run has specs with `invariants` and no model verdict, `report.json` lists `judgeInputs` (a screenshot and an accessibility snapshot of the page after the flows), `review` puts them in the pack with the invariants, `review --judge-only` writes that section alone, and the agent's `judgments` (`pass`, `fail` or `unsure` per invariant) are attached with `review --ingest` as advisory verdicts under `review.judgments`.
  - Drafting specs without an API key: `plan --pack <route>` (or `--all`) writes the page evidence for your coding agent's own model to draft from, and `plan --ingest` checks its drafts and writes them as `status: draft` specs, never over an existing file. `plan` with a key is unchanged.
  - Two agent skills shipped in the package: `skills/smokejumper/` runs the code checks against the local dev server, fixes the gating findings, and has your agent's model judge invariants and draft specs for new routes; `skills/smokejumper-review/` drives the AI review. Both run the CLI the project installed and, when it is missing, offer a pinned install only after the user says yes.
  - `defineConfig` and the config types for a typed config file: `init` writes `smokejumper.config.mts`, or `smokejumper.config.ts` in a `"type": "module"` package.
  - No CI support yet: the GitHub Action is not part of this release and `init` writes no workflow. Run `npx --no-install smokejumper run --changed --base origin/main` from your own CI job until it ships.
