# Documentation index

| Doc | What it is |
| --- | --- |
| [PLAN.md](PLAN.md) | The product spec (the owner's; unchanged). |
| [Feature audit](feature-audit-GPT-6.2-Astra-High-Thinking.md) | v0.1 feature inventory, observed behavior, user-facing gaps and recommended release criteria. |
| [Branch review](branch-review-GPT-6.2-Astra-Medium-Thinking.md) | Companion review of PR gating, security and milestone readiness. |
| [architecture.md](architecture.md) | Architecture diagrams: context, package graph, run pipeline, page pass, flow step, impact decision, CI run (planned, unreleased); design principles and the code that enforces them. |
| [diagrams/architecture.html](diagrams/architecture.html) | Interactive version of the run pipeline (spec: [diagrams/architecture.diagram.json](diagrams/architecture.diagram.json)). |
| [guide.md](guide.md) | The whole tool on one page: every command, the report, specs, the run log and the skill, with "New in 0.3.0" marked on each part and what is planned for 0.4.0. |
| [quickstart.md](quickstart.md) | The step-by-step walkthrough: requirements, what is supported, install, crawl, specs, baseline, impact, CI, the skill. |
| [Start from the agent skill](quickstart.md#start-from-the-agent-skill) | `npx smokejumper skills install` with the package, or `npx skills add abhijitbansal/smokejumper --skill smokejumper` from the public repository before it. |
| [cli.md](cli.md) | Every command and flag, outputs, the run directory, exit codes, environment variables. |
| [specs.md](specs.md) | The spec file format, suppressions, flows and invariants, drafts and approval. |
| [config.md](config.md) | Every config key and default, sign-in states (`auth`), `.ts` versus `.mts`. |
| [checks.md](checks.md) | What each check detects, severity and gating, false-positive rules, limits. |
| [impact.md](impact.md) | How a git diff maps to specs, escalation, new routes. |
| [ai.md](ai.md) | Flows, the action cache, the advisory judge, `plan`, providers, budget and pricing, `llm.jsonl`, prompt-injection mitigations. |
| [review.md](review.md) | AI review: the review pack and the `smokejumper` skill's review reference, which has any coding agent review the pages like a manual tester, the answer format, where each agent loads the skill from, cost notes. |
| [analyze.md](analyze.md) | `analyze`: what `stats.json` holds, the thresholds, what each flag means, and the data rules; the pack an agent reads to find anomalies. |
| [action.md](action.md) | The planned GitHub Action (unreleased): design, example workflows (build in the job, Netlify, Vercel), preview URLs. |
| [report-schema.md](report-schema.md) | The `report.json` schema and its migration notes. |
| [releasing.md](releasing.md) | Versioning with changesets and publishing the package. |
| [going-public.md](going-public.md) | Branch protection on `main`, and the owner's steps to make the repository public, in order. |
| [launch/launch-posts.md](launch/launch-posts.md) | Draft announcement posts, with the only numbers they may quote. |
| [DECISIONS.md](DECISIONS.md) | Every judgment call made while building v0.1, numbered D1 onward (binding). |
| [decisions-pending.md](decisions-pending.md) | Owner-level questions with the default this build applied. |
| [test-checklists/feat-v0.1-test-checklist.html](test-checklists/feat-v0.1-test-checklist.html) | Manual test checklist for what automation could not cover (Markdown twin and spec beside it). |
| [superpowers/specs/2026-12-03-smokejumper-v0.1-design.md](superpowers/specs/2026-12-03-smokejumper-v0.1-design.md) | Historical design record for v0.1. |
| [superpowers/plans/2026-12-03-smokejumper-v0.1.md](superpowers/plans/2026-12-03-smokejumper-v0.1.md) | Historical task plan for v0.1. |

## Launch material

| File | What it is |
| --- | --- |
| [launch/smokejumper-explainer.html](launch/smokejumper-explainer.html) | Explainer page: how it works, a sample report, setup. Open it from disk. |
| [launch/promo/smokejumper.explainer.json](launch/promo/smokejumper.explainer.json) | The source of the explainer page. |
| [launch/promo/film.json](launch/promo/film.json) | The source of the film. |
| [launch/promo/sample-report/report.html](launch/promo/sample-report/report.html) | A sample `report.html` of the 0.3.0 page (the address under the title, a Day page with a Night switch), with the screenshots it shows in `screenshots/`: a crawl of `fixtures/buggy-shop` made with `SMOKEJUMPER_RUN_ID_HOST=0` (no computer name in it) and drawn again with the build of this branch. It shows the AI review, the AI anomalies and "Since the previous run". **The text of the review and of the anomalies, and the previous run it is compared with, are sample data written for this page**, not the output of a model or of an earlier real run, and the page says so itself: the reviewer of the review and of the anomalies is "sample data (not a model run)", and the App row of the run details reads "sample-data-not-a-real-run" (both set in the run's own data and drawn again with `review --ingest` and `analyze --ingest`, not edited in the HTML). The branch in the run details is `feat/v0.3`. The traces and the request logs are not copied, so the links to them do not open (the report has no switch that leaves the links out). The "Of 117 pages in both runs" line counts page passes, while the header counts 40 URLs and 120 checks (a 0.4.0 follow-up, D382). The footer says `smokejumper 0.2.0`, the version in `package.json` until `changeset version` runs at the release. |

Outside `docs/`: [../README.md](../README.md) (overview), [../CONTRIBUTING.md](../CONTRIBUTING.md), [../AGENTS.md](../AGENTS.md) (rules for agent sessions), [../action/README.md](../action/README.md) and [../skills/smokejumper/SKILL.md](../skills/smokejumper/SKILL.md).
