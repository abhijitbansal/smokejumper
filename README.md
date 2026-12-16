# smokejumper

- A QA agent for web apps: it opens each page in headless Chromium at phone, tablet and desktop widths and runs code checks, plus advisory performance and security audits that never fail a run.
- Code checks decide pass or fail, with no model and no API key. A model is an optional fallback ([docs/ai.md](docs/ai.md)).
- On npm as [`smokejumper`](https://www.npmjs.com/package/smokejumper).

## Install

```sh
npm i -D smokejumper
npx playwright install chromium
npx smokejumper skills install
```

- Needs Node.js 22.18 or later (23.6 or later on the 23 line), Chromium (the second command), and git (for `impact` and `run --changed`).
- The third command copies the agent skill into `.claude/skills/` and `.agents/skills/`; it never overwrites a file you edited.
- pnpm, Yarn or a project with its own Playwright: see [step 2 of the quickstart](docs/quickstart.md#2-install-chromium).
- What is supported: [docs/quickstart.md](docs/quickstart.md#what-it-supports). Optional: `npm i -D lighthouse@13.8.0`, then `--lighthouse` ([docs](docs/checks.md#lighthouse-opt-in)).

## Quickstart

```sh
npx smokejumper init                                        # 1. write the config, the specs folder and .gitignore lines
npx smokejumper crawl http://localhost:3000 --dev-server    # 2. check every linked page of the running app; no specs needed
npx smokejumper run                                         # 3. run the page specs in smokejumper/specs/
npx smokejumper baseline                                    # 4. on an existing app: record today's findings so only new ones fail
npx smokejumper run --changed --base origin/main            # 5. test only the specs your diff touches
```

The full walkthrough, with every caveat: [docs/quickstart.md](docs/quickstart.md).

## Commands

| Command | What it does |
| --- | --- |
| `smokejumper init` | Write the config, the specs folder and `.gitignore` lines; never overwrites. |
| `smokejumper auth` | Save a sign-in for specs with `auth`: copy it from your running Chrome (`from-chrome`) or sign in by hand in a window (`login`). |
| `smokejumper crawl` | Crawl a site from a URL and run the code checks; no specs needed. |
| `smokejumper run` | Run the code checks, flows and judge for the page specs; `--changed` runs only what a diff touches. |
| `smokejumper impact` | Print the specs a git diff affects and why; no browser. |
| `smokejumper routes` | List every route the CLI can find and the spec that covers it; `--crawl` adds linked pages. |
| `smokejumper baseline` | Record today's findings so later runs fail only on new ones. |
| `smokejumper report` | Open the HTML report of a run, or print its path. |
| `smokejumper runs` | List the runs on disk, newest first (`--json` for an agent). |
| `smokejumper review` | Write a review pack for a coding agent to review the pages like a manual tester. |
| `smokejumper analyze` | Statistics for a run, a comparison with the previous run, and a pack for your agent to find anomalies; `--ingest` attaches its answer to the report. |
| `smokejumper plan` | Draft specs for routes that have none. |
| `smokejumper comment` | Post the run summary as a pull request comment. |
| `smokejumper skills` | Install the bundled agent skill, or check the installed copies. |

Every command and flag: [docs/cli.md](docs/cli.md).

## Specs

Many routes in one `.yaml` file in `smokejumper/specs/` (or one Markdown file per route, such as `checkout.md`):

```yaml
about:
  route: /about
  purpose: Tell visitors who runs the shop.
products-id:
  route: /products/[id]
  url: /products/1
  purpose: Show one product with price and add-to-cart.
```

- A spec without `status: approved` is a draft: it runs and reports, but never fails the build. A dynamic route needs a concrete `url`. Every key and rule: [docs/specs.md](docs/specs.md).

## Output

```text
.smokejumper/runs/
  latest.txt                the latest run: an id, or <name>/<id>
  <run id>/
    report.json             the report
    report.html             the report as one page: verdict, tabs, search, evidence
    junit.xml               one test suite per route
    summary.md              the pull request comment body
    screenshots/            the viewport of each page pass and of each finding
    snapshots/              the text of each page pass
    requests/               every request of each page pass
    traces/                 Playwright traces of passes with a finding
    review/                 the review pack, written by `smokejumper review`
    analysis/               statistics and a pack, written by `smokejumper analyze`
```

Add `--run-id <name>` (or set `SMOKEJUMPER_RUN_ID`) to keep the runs of one task together in `.smokejumper/runs/<name>/`. The run directory in full: [docs/cli.md](docs/cli.md#the-run-directory).

## With a coding agent

- `npx smokejumper skills install` puts the skill in `.claude/skills/` and `.agents/skills/`. This repository is also a Claude Code plugin (`.claude-plugin/plugin.json`).
- Ask your agent "QA my change" or "review the site like a manual tester". With no API key, its own model judges the invariants and drafts specs.
- Where each agent loads the skill from, the answer format, cost: [docs/review.md](docs/review.md).

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Pass: no gating findings. |
| 1 | At least one gating finding. For `auth`: nothing was saved. |
| 2 | Config, spec or infrastructure error, or a usage error (unknown command or flag, missing argument), or a run that stopped early on an error (the browser disconnected): the partial `report.json` then has `exitCode` 2. |
| 3 | The run did not complete and nothing gates: the time budget (`budget.maxMinutes`, page passes not started in time are skipped) or the model budget (`budget.maxUsdPerRun`, flow steps and judgments are reported as `skipped-budget`) ran out; a check threw on a page, or the page stopped answering (listed in `pages[].incomplete` and shown as a JUnit `<error>`); or a flow of an approved spec had no model or cached action to run it with. For `auth`: the state was saved, but its sign-in was not confirmed (see [docs/cli.md](docs/cli.md#auth)). |

A gating finding outranks a budget stop: a run with both exits 1.

## Docs

- [docs/quickstart.md](docs/quickstart.md): the step-by-step walkthrough; [docs/specs.md](docs/specs.md): the spec format, suppressions, drafts and approval.
- [docs/cli.md](docs/cli.md): every command and flag, outputs, the run directory, exit codes and environment variables.
- [docs/config.md](docs/config.md): every config key and default, sign-in states (`auth`).
- [docs/checks.md](docs/checks.md): what each check detects, severity and gating, built-in false-positive rules, limitations.
- [docs/impact.md](docs/impact.md): how a diff maps to specs; [docs/action.md](docs/action.md): the planned GitHub Action (unreleased).
- [docs/report-schema.md](docs/report-schema.md): the `report.json` schema; [docs/ai.md](docs/ai.md): flows, the judge, `plan`, providers and budget.
- [docs/review.md](docs/review.md): AI review of the pages, judging invariants with your agent (no API key), the review skill and the answer format.
- [docs/architecture.md](docs/architecture.md): architecture diagrams; [docs/README.md](docs/README.md): index of every doc; [CONTRIBUTING.md](CONTRIBUTING.md): building, testing and the fixture eval.

## License

Apache-2.0. See [LICENSE](LICENSE).
