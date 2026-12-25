# Documentation index

## Using smokejumper

| Doc | What it is |
| --- | --- |
| [../README.md](../README.md) | The overview, and the page npm shows. |
| [guide.md](guide.md) | The whole tool on one page: every command, the report, specs, the run log and the skill, with what is new in 0.3.0, 0.4.0, 0.5.0 and 0.6.0 marked on each part. |
| [quickstart.md](quickstart.md) | The step-by-step walkthrough: requirements, what is supported, install, crawl, specs, baseline, impact, CI, the skill. |
| [Start from the agent skill](quickstart.md#start-from-the-agent-skill) | `npx smokejumper skills install` with the package, or `npx skills add abhijitbansal/smokejumper --skill smokejumper` from the public repository before it. |
| [The showcase site](https://abhijitbansal.github.io/smokejumper/) | What 0.6.0 does, in pictures, with captures of a real run. Its source is [../site/README.md](../site/README.md). It replaces the 0.2 explainer page. |
| [Try it](https://abhijitbansal.github.io/smokejumper/try.html) | A page of the site: install the skill in your own app, start it, ask your agent. Three steps, six prompts to copy, and the CLI on its own. |
| [uninstall.md](uninstall.md) | How to remove smokejumper, in an order that leaves no saved sign-in behind and touches no file of yours. |
| [cli.md](cli.md) | Every command and flag, outputs, the run directory, the run log, exit codes, environment variables. |
| [specs.md](specs.md) | The spec file format, suppressions, flows and invariants, drafts and approval, refreshing specs and proposals. |
| [config.md](config.md) | Every config key and default, sign-in states (`auth`), environment variables, quoting. |
| [checks.md](checks.md) | What each check detects, severity and gating, false-positive rules, limits. |
| [impact.md](impact.md) | How a git diff maps to specs, escalation, new routes. |
| [ai.md](ai.md) | Flows, the action cache, the advisory judge, `plan`, providers, budget and pricing, `llm.jsonl`, prompt-injection mitigations. |
| [review.md](review.md) | AI review: the review pack and the `smokejumper` skill's review reference, which has any coding agent review the pages like a manual tester, the visual pass over the pictures, the answer format, where each agent loads it from, cost notes. |
| [analyze.md](analyze.md) | `analyze`: what `stats.json` holds, the thresholds, what each flag means, and the data rules; the pack an agent reads to find anomalies. |
| [action.md](action.md) | The planned GitHub Action (unreleased): design, example workflows (build in the job, Netlify, Vercel), preview URLs. |
| [report-schema.md](report-schema.md) | The `report.json` schema and its migration notes. |
| [../skills/smokejumper/SKILL.md](../skills/smokejumper/SKILL.md) | The agent skill and its references (`references/`); `references/commands.md` is generated from the CLI. |

## How it is built and released

| Doc | What it is |
| --- | --- |
| [PLAN.md](PLAN.md) | The product spec (the owner's; unchanged). |
| [architecture.md](architecture.md) | Architecture diagrams: context, package graph, run pipeline, page pass, flow step, impact decision, review and spec refresh, the run log, comparing runs, CI run (planned, unreleased), how a crawl finds pages, what is written on disk; design principles and the code that enforces them. |
| [diagrams/architecture.html](diagrams/architecture.html) | Interactive version of the run pipeline (spec: [diagrams/architecture.diagram.json](diagrams/architecture.diagram.json)). |
| [releasing.md](releasing.md) | Versioning with changesets and publishing the package, with the 0.6.0 note. |
| [ci/README.md](ci/README.md) | How long our own CI takes, before and after 0.6.0, and the tests that sometimes failed. |
| [going-public.md](going-public.md) | Branch protection on `main`, and the owner's steps to make the repository public, in order. |
| [DECISIONS.md](DECISIONS.md) | Every judgment call made while building, numbered D1 onward (binding). |
| [decisions-pending.md](decisions-pending.md) | Owner-level questions with the default this build applied. |
| [superpowers/specs/2026-12-19-v0.4-notes.md](superpowers/specs/2026-12-19-v0.4-notes.md) | The notes 0.4.0 started from: performance history and trends, and the follow-ups carried over from 0.3.0. |
| [superpowers/specs/2026-12-21-v0.4-design.md](superpowers/specs/2026-12-21-v0.4-design.md), [superpowers/plans/2026-12-21-v0.4.md](superpowers/plans/2026-12-21-v0.4.md) | The design and the plan of 0.4.0: the config file, next steps, the run setup, comparing runs, slash commands. |
| [test-checklists/feat-v0.5-test-checklist.html](test-checklists/feat-v0.5-test-checklist.html) | Manual test checklist for 0.5.0, for what automation could not cover (Markdown twin and spec beside it). |
| [superpowers/plans/2026-12-22-real-site-accuracy.md](superpowers/plans/2026-12-22-real-site-accuracy.md) | The plan of 0.5.0: fewer false alarms, safer crawls, a visual pass and clearer cards. |
| [test-checklists/feat-v0.4-test-checklist.html](test-checklists/feat-v0.4-test-checklist.html) | Manual test checklist for 0.4.0, for what automation could not cover (Markdown twin and spec beside it). |
| [test-checklists/feat-v0.3-test-checklist.html](test-checklists/feat-v0.3-test-checklist.html) | Manual test checklist for 0.3.0, for what automation could not cover (Markdown twin and spec beside it). |
| [../CONTRIBUTING.md](../CONTRIBUTING.md), [../AGENTS.md](../AGENTS.md), [../SECURITY.md](../SECURITY.md), [../action/README.md](../action/README.md) | Building and testing; rules for agent sessions; reporting a vulnerability; the unreleased Action. |

## Launch material

| File | What it is |
| --- | --- |
| [launch/launch-posts.md](launch/launch-posts.md) | Draft announcement posts, for the owner to edit: the 0.2.0 drafts and a 0.3.0 draft section, each with the only numbers it may quote. |
| [launch/promo/video/README.md](launch/promo/video/README.md) | The 0.3.0 showcase videos: how to rebuild the assets the two film specs ([teaser](launch/promo/video/teaser.film.json), [walkthrough](launch/promo/video/walkthrough.film.json)) need. The videos are not committed. |
| [launch/promo/sample-report/report.html](launch/promo/sample-report/report.html) | A sample `report.html` of the 0.3.0 page (the address under the title, a Day page with a Night switch), with the screenshots it shows in `screenshots/`: a crawl of `fixtures/buggy-shop` made with `SMOKEJUMPER_RUN_ID_HOST=0` (no computer name in it) and drawn again with the 0.3.0 build. It shows the AI review, the AI anomalies and "Since the previous run". **The text of the review and of the anomalies, and the previous run it is compared with, are sample data written for this page**, not the output of a model or of an earlier real run, and the page says so itself: the reviewer of the review and of the anomalies is "sample data (not a model run)", and the App row of the run details reads "sample-data-not-a-real-run" (both set in the run's own data and drawn again with `review --ingest` and `analyze --ingest`, not edited in the HTML). The branch in the run details is `feat/v0.3`, and the footer says `smokejumper 0.3.0`, which the stored run data (`tool.version`) of the copy carries. The traces and the request logs are not copied, so the links to them do not open (the report has no switch that leaves the links out). The "Of 117 pages in both runs" line counts page passes, while the header counts 40 URLs and 120 checks (a 0.4.0 follow-up, D382). |

### 0.2 material, replaced by the site

The site replaces the 0.2 explainer page. These files are kept as history and are not rewritten, so they describe 0.2.0 (the older report page, no signed-in safety, no run log):

| File | What it is |
| --- | --- |
| [launch/smokejumper-explainer.html](launch/smokejumper-explainer.html) | The 0.2 explainer page: how it works, a sample report, setup. Open it from disk. |
| [launch/promo/smokejumper.explainer.json](launch/promo/smokejumper.explainer.json) | The source of the explainer page. |
| [launch/promo/film.json](launch/promo/film.json) | The source of the 0.2 film (`launch/smokejumper-explainer.assets/the-whole-tool-in-90-seconds.mp4`). |
| [launch/promo/assets/](launch/promo/assets/) | The 0.2 report screenshots the explainer and the film use. |
| [launch/smokejumper-how-it-works.html](launch/smokejumper-how-it-works.html), [launch/smokejumper-launch-explainer.html](launch/smokejumper-launch-explainer.html), [launch/smokejumper-v0.1-recap.html](launch/smokejumper-v0.1-recap.html) | Earlier explainer pages (0.1). |

## History of 0.1 and 0.2

| Doc | What it is |
| --- | --- |
| [Feature audit](feature-audit-GPT-6.2-Astra-High-Thinking.md) | v0.1 feature inventory, observed behavior, user-facing gaps and recommended release criteria. |
| [Branch review](branch-review-GPT-6.2-Astra-Medium-Thinking.md) | Companion review of PR gating, security and milestone readiness. |
| [test-checklists/feat-v0.1-test-checklist.html](test-checklists/feat-v0.1-test-checklist.html) | Manual test checklist of 0.1 (Markdown twin and spec beside it). |
| [superpowers/specs/2026-12-03-smokejumper-v0.1-design.md](superpowers/specs/2026-12-03-smokejumper-v0.1-design.md) | Historical design record for v0.1. |
| [superpowers/plans/2026-12-03-smokejumper-v0.1.md](superpowers/plans/2026-12-03-smokejumper-v0.1.md) | Historical task plan for v0.1. |
| [superpowers/specs/](superpowers/specs/), [superpowers/plans/](superpowers/plans/) | The design records and plans of 0.2 and 0.3 (the 0.3 design is `2026-12-19-v0.3-design.md`). |
