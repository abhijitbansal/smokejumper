# Architecture

How Smokejumper is put together, as diagrams with the code that implements each. The diagrams are Mermaid, which GitHub renders. An interactive version of the run pipeline is at [diagrams/architecture.html](diagrams/architecture.html) (built from [diagrams/architecture.diagram.json](diagrams/architecture.diagram.json); see the end of this page).

## 1. System context

```mermaid
flowchart LR
  subgraph drivers[What drives it]
    CLI["CLI: packages/cli"]
    ACT["GitHub Action: action/action.yml"]
    SKILL["Claude Code skill: skills/smokejumper/SKILL.md"]
  end
  SJ(["smokejumper run"])
  APP["App under test: preview URL or localhost"]
  MODEL["Model endpoint: any OpenAI-compatible API (optional)"]
  GH["GitHub API: one pull request comment"]
  GIT[("Git repo: diff, specs, action cache, baseline")]
  CHROME["One headless Chromium"]
  ACT --> CLI
  SKILL --> CLI
  CLI --> SJ
  SJ --> CHROME --> APP
  SJ -.-> MODEL
  SJ --> GIT
  ACT --> GH
```

The CLI is the only built package (`packages/cli`); the Claude Code skill and the GitHub Action both run it, so there is one behaviour to test. A run opens the app in one headless Chromium (`launchBrowser` in [packages/cli/src/commands/shared.ts](../packages/cli/src/commands/shared.ts)) whose contexts run in parallel. A spec with `auth` loads a saved sign-in state. Two commands save one before a run: `smokejumper auth from-chrome` copies it from your running Chrome, and `smokejumper auth login` has you sign in by hand in a window. A `setup` script is the third way, and it signs in during a run ([config.md](config.md#auth-sign-in-states)). The model is optional and only used for flow steps missing from the action cache, the advisory judge and drafting specs ([ai.md](ai.md)). The repo supplies the diff (`computeImpact`), the spec files, the committed action cache and the baseline file. The comment is posted by the Action's `comment` step through `upsertPrComment` in [packages/report/src/github.ts](../packages/report/src/github.ts).

## 2. Package graph

```mermaid
flowchart BT
  spec["@smokejumper/spec: specs, config, patterns"]
  core["core: runner, findings, report schema"]
  checks["checks: the ten code checks"]
  ai["ai: model client, flows, judge, planner"]
  report["report: json, html, junit, markdown, GitHub comment"]
  impact["impact: diff to specs"]
  cli["smokejumper (packages/cli): the only built package"]
  fixture["fixtures/buggy-shop, fixtures/held-out-vite"]
  core --> spec
  checks --> core & spec
  ai --> core & spec
  report --> core
  impact --> spec
  cli --> spec & core & checks & ai & report & impact
  fixture --> cli
```

The edges are decision D14. The rule that matters most is that **`checks` never imports `ai`**: the code checks decide pass or fail and cannot depend on a model. `core` imports none of checks, ai, impact or report. [test/boundaries.test.ts](../test/boundaries.test.ts) (with [test/boundaries.ts](../test/boundaries.ts)) fails on any import outside this graph and on an undeclared workspace import. Libraries export TypeScript source and have no build; `tsup` bundles them into `packages/cli/dist` ([packages/cli/tsup.config.ts](../packages/cli/tsup.config.ts)).

## 3. Run pipeline

```mermaid
flowchart TD
  A["loadConfig + loadSpecs (spec)"] --> B{"--changed?"}
  B -- yes --> C["computeImpact (impact)"]
  C -- "git error or unmapped file" --> C2["escalate: every spec runs"]
  C --> D
  C2 --> D
  B -- no --> D["targets: spec x viewports"]
  D --> E["executeRun (core/run.ts)"]
  E --> F["runPagePass per target x viewport: ten checks"]
  E --> G["runFlowPass at the widest viewport: flow executor + judge"]
  F --> H["raw findings"]
  G --> H
  H --> I["buildReport: merge viewports, suppressions, ignores, baseline, draft specs, gating, exit code"]
  I --> J["renderers: json, html, junit, summary.md"]
  C --> K["draftNewRoutes: drafts for new routes"]
  K --> J
  J --> L["comment: upsert one PR comment"]
```

`run` in [packages/cli/src/commands/run.ts](../packages/cli/src/commands/run.ts) loads the config and specs, and with `--changed` asks `computeImpact` ([packages/impact/src/impact.ts](../packages/impact/src/impact.ts)) which specs to keep; anything it cannot map escalates to every spec (fail open). `buildRunReport` in [shared.ts](../packages/cli/src/commands/shared.ts) calls `executeRun` ([packages/core/src/run.ts](../packages/core/src/run.ts)): one `runPagePass` per target and viewport through a pool of `concurrency` workers, then, in run mode, a `runFlowPass` per spec with flows. A viewport is a width. The run's screens (the config's [`viewports`](config.md#viewports), or `--viewports`) give each width its height ([viewport.ts](../packages/core/src/viewport.ts)), and the report records them in `run.screens`. `buildReport` ([report-builder.ts](../packages/core/src/report-builder.ts)) merges a finding seen at several viewports by fingerprint, applies suppressions, `smokejumper/ignore.json` and the config's `ignore` ([ignore-apply.ts](../packages/core/src/ignore-apply.ts)) and the baseline, never gates a draft spec, and sets the exit code (`exitCodeFor`, D20). `draftNewRoutes` ([drafts.ts](../packages/cli/src/commands/drafts.ts)) writes a draft spec per new route into the run directory. The renderers are in [packages/report/src](../packages/report/src) and `comment` posts the Markdown.

## 4. One page pass

```mermaid
sequenceDiagram
  participant R as runPagePass
  participant B as Chromium context
  participant C as Checks
  R->>B: newContext at the viewport, start tracing
  R->>C: create sessions, setup(page) attaches listeners
  R->>B: goto the URL, once more on a fresh page when it fails
  B-->>R: load, or no page: gating page finding (no collect)
  R->>R: landed on a login path or another origin? gating page finding, no collect or evaluate
  R->>B: wait for network idle, at most 10 s
  R->>B: settle 500 ms
  R->>R: landing checked again: a script may have sent the page on
  R->>C: collect(page): in-page scans, overflow and layout measure twice and keep what is stable
  R->>C: evaluate(): raw findings
  R->>B: screenshot, then after the trace a marked picture of each finding
  R->>B: stop tracing, keep the trace only when a finding is not suppressed
```

[packages/core/src/page-pass.ts](../packages/core/src/page-pass.ts) owns the sequence: a fresh context at the viewport (`viewportFor`), the request log, `setup` for the listener checks, navigation (tried twice: a page that still does not load is a gating `page` finding, D139), a landing check ([landing.ts](../packages/core/src/landing.ts): a page that ended on a `loginPaths` path it did not ask for, or on another origin, is a gating `page` finding and no check measures it, D141), a bounded wait for network idle (a page that never idles gets a warning, not a failure), a 500 ms settle and a second landing check, then `collect` and `evaluate` per check ([packages/checks/src](../packages/checks/src)). The overflow check ([overflow.ts](../packages/checks/src/overflow.ts)) and the layout check ([layout.ts](../packages/checks/src/layout.ts)) measure twice and keep only what is there both times, which drops transient layout. Evidence is a full screenshot, a Playwright trace that is written only when there is a finding that is not suppressed, and then a picture for each finding that names an element, with a box round it (at most 20, layout findings first).

## 5. One flow step

```mermaid
flowchart TD
  S["step text"] --> K{"cached actions?"}
  K -- yes --> RUN["run them"]
  RUN -- works --> OK["passed (resolvedBy cache)"]
  RUN -- "target gone" --> RL
  K -- no --> RL["rule alternatives (parseStepRule): first that names one visible element"]
  RL -- found --> W["write cache entry; passed, or healed if a cached entry failed"]
  RL -- none --> M{"client and budget?"}
  M -- "no client" --> SN["skipped-no-model: never gates"]
  M -- "reserve fails" --> SB["skipped-budget: never gates"]
  M -- ok --> MC["one model call, reservation settled"]
  MC -- actions run --> H["healed: entry rewritten with healedFrom"]
  MC -- "invalid or fails" --> F["failed: retry the whole flow once"]
  X["expect"] --> XC{"cached assertion?"}
  XC -- fails --> XF["flow failed; model may only propose (expect.proposed); cache untouched"]
```

[packages/ai/src/flow-executor.ts](../packages/ai/src/flow-executor.ts) implements the ladder. Rules come from [rules.ts](../packages/ai/src/rules.ts), the cache from [cache.ts](../packages/ai/src/cache.ts) (stable JSON, `healedFrom`), and a model call goes through `createModelClient` ([model-client.ts](../packages/ai/src/model-client.ts)), which reserves cost with `Budget` ([budget.ts](../packages/ai/src/budget.ts), D93) before the call and settles after it. A skipped step makes the rest of the flow skipped with the same status. An assertion never heals (D34): a failing cached one fails the flow and the model's replacement is only proposed. After a failed step the whole flow retries once from a fresh page load. A step that opens a tab on the app's origin goes on in that tab ([flow-tabs.ts](../packages/ai/src/flow-tabs.ts)), and a tab on another origin fails the step.

## 6. Impact decision

```mermaid
flowchart TD
  F["each changed file"] --> A{"under specsDir or cache.dir?"}
  A -- spec or cache file --> SEL["select that spec"]
  A -- no --> B{"ignore glob?"}
  B -- yes --> IGN["ignored"]
  B -- no --> C{"global file? (lockfile, config, middleware, global CSS)"}
  C -- yes --> ESC["escalate: every spec"]
  C -- no --> D{"sources glob matches?"}
  D -- yes --> SEL
  D --> E["walk the import graph up to routes"]
  E -- "route has a spec" --> SEL
  E -- "route has no spec" --> NEW["new route"]
  E -- "reaches an API route no glob covers" --> ESC
  E -- "reaches nothing" --> UN{"mapped by anything?"}
  UN -- no --> ESC
  G["deleted file"] --> DEL["classified by its path alone; unmapped: escalate"]
  GIT["git failure"] --> ESC
```

The order is the numbered comments in `computeImpact` ([impact.ts](../packages/impact/src/impact.ts)): smokejumper's own files, ignore globs, global files, `sources` globs, the import graph ([graph.ts](../packages/impact/src/graph.ts), framework rules in [adapters.ts](../packages/impact/src/adapters.ts), route matching in [routes.ts](../packages/impact/src/routes.ts)), then "nothing selected it". Unsure always means every spec (fail open); a git failure is a `git-error` escalation ([git.ts](../packages/impact/src/git.ts)). See [impact.md](impact.md).

## 7. CI run

Everything the job does comes from the `ci` block of the config ([config.md](config.md#ci)), and `smokejumper ci` does it, on a runner as on a laptop.

```mermaid
sequenceDiagram
  participant PR as Pull request
  participant A as Action
  participant S as smokejumper ci
  participant P as App or preview
  participant G as GitHub API
  PR->>A: workflow starts
  A->>A: validate inputs, find or install smokejumper
  A->>S: ci --print
  S-->>A: folders to cache, or a config error
  A->>A: restore the action cache, install Chromium
  A->>S: ci
  S->>P: start or serve, ask until 2xx or 3xx
  S->>P: specs, a crawl or both
  S->>P: stop what it started
  S-->>A: outputs, job summary, exit code
  A->>A: save cache, upload the run folder
  A->>G: comment (upsert, found by the marker)
  A-->>PR: exit with the CLI's exit code
```

[action/action.yml](../action/action.yml) is a composite action: input validation, finding or installing the CLI, cache restore and save, Chromium install, the run step that keeps the exit code, the artifact upload, the comment step (only on `pull_request` events) and a final step that exits with the saved code. `upsertPrComment` finds its earlier comment by `COMMENT_MARKER`, so repeated runs leave one comment. The command is [ci.ts](../packages/cli/src/commands/ci.ts): the settings, the app and the files for GitHub are in [packages/cli/src/ci](../packages/cli/src/ci), and the runs are those of `run` and `crawl`. See [action.md](action.md).

## 8. AI review and spec refresh

```mermaid
flowchart TD
  R["run or crawl: report.json decides pass or fail"] --> P["review: write the pack, no browser and no model call"]
  P --> Q{"a person asked and said yes? (the skill's one question)"}
  Q -- "no, or nobody to ask" --> NR["review --not-run unattended|declined: recorded, no review"]
  Q -- yes --> A["the agent's own model reads pack.md and writes review/answer.json"]
  A --> I["review --ingest: validate, redact, attach to report.json and report.html"]
  I --> S["spec updates in the answer"]
  S --> D{"a draft, and a field the tool wrote?"}
  D -- yes --> W["rewrite in place, parse-and-compare guard"]
  D -- "an approved spec, a field you wrote, flows" --> PR["spec-proposals.json in the run folder"]
  PR --> L["spec proposals: list, never writes"]
  L --> AC["spec accept: one proposal, after your yes"]
```

The review never changes the verdict: the code checks already set the exit code, and the review is stored apart (`review` in `report.json`), advisory, and changes neither the counts nor the exit code. `review` ([packages/cli/src/commands/review.ts](../packages/cli/src/commands/review.ts), pack in [review-pack.ts](../packages/cli/src/commands/review-pack.ts)) lists the routes with problems first and names every route it left out. It also writes `review/read-<n>.md`, one file for each reader ([review-readers.ts](../packages/cli/src/commands/review-readers.ts)), who does a picture job and then the texts of the same pages (`pages-<n>.md`, [review-economy.ts](../packages/cli/src/commands/review-economy.ts)), and `review/visual-<n>.md`, picture jobs of two routes each that judge the pictures ([review-visual.ts](../packages/cli/src/commands/review-visual.ts)); `review --ingest` takes all the answers. The model is the coding agent's own; the CLI calls none. `review --ingest` checks the answer against its schema, redacts it and writes it into the report. An answer may carry spec updates: [review-refresh.ts](../packages/cli/src/commands/review-refresh.ts) sorts each into an in-place rewrite of a tool-written field of a draft, or a proposal, and [spec-refresh-write.ts](../packages/cli/src/commands/spec-refresh-write.ts) holds the write (through the file `loadSpecs` returned, a temporary file, and a check that the file still holds what was read). `plan --refresh` runs the same pass for the specs no review covered, and `spec proposals` and `spec accept` ([spec.ts](../packages/cli/src/commands/spec.ts)) read and apply `spec-proposals.json`. See [review.md](review.md) and [specs.md](specs.md#refreshing-specs).

## 9. The run log and the provenance of a run

```mermaid
flowchart LR
  C["run, crawl, baseline, plan, review, analyze, auth from-chrome, auth login"] --> O["openRunLog: one JSON line per event"]
  O --> F["~/.smokejumper/logs/run id.jsonl, newest 200 kept"]
  F --> LG["logs list, logs show --slowest n"]
  C --> G["readRunGit and resolveAppVersion: commit, branch, dirty, app version"]
  G --> RJ["report.json: run.git, run.app, run.config, run.looked"]
  C --> S["runSetup: config, flags and names of environment variables, through two allowlists"]
  S --> RJ
  RJ --> OUT["report.html, summary.md, terminal box, PR comment"]
```

The eight commands that write a run log open it at the start ([packages/cli/src/log/run-log.ts](../packages/cli/src/log/run-log.ts)); a line holds no header, cookie, body or page text ([secrets.ts](../packages/cli/src/log/secrets.ts)), and a log that cannot be written turns itself off with one warning and never changes an exit code. `logs` ([logs.ts](../packages/cli/src/commands/logs.ts)) only reads. The commit, the branch, whether the working tree was dirty and the version of the app under test ([provenance/](../packages/cli/src/provenance)) go into `report.json` as `run.git` and `run.app`, and the report, `summary.md`, the terminal box and the pull request comment mark a dirty tree and never fail a run for it. A run that carries credentials skips logout and delete paths ([destructive-paths.ts](../packages/core/src/destructive-paths.ts)) and records what it skipped in `run.safety`. See [cli.md](cli.md#the-run-log).

## 10. Comparing runs

```mermaid
flowchart LR
  N["the run being drawn"] --> SC["scanEarlier: at most 60 folders, 20 matching runs, 60 MB"]
  SC --> D["one digest per run: findings, pages, what it looked at"]
  D --> RU["rule: still, ignored, fixed, not checked, not compared, new, not seen before"]
  D --> H["history and trends: median of at least 3 earlier runs"]
  RU --> X["CompareExtras, redacted"]
  H --> X
  X --> P["report.html: Compare tab, Performance tab"]
  X --> T["the compare: line of run, crawl and baseline"]
  K["compare --with: any run"] --> D
  K --> CJ["compare.json in the newer run"]
  CJ --> P
```

A run records what it looked at (`run.looked`, `pages[].unfinished`, `pages[].capped`), so the rule can tell a fixed problem from one that was not looked for (D394). The rule is a pure module ([rule.ts](../packages/cli/src/compare/rule.ts), [looked.ts](../packages/cli/src/compare/looked.ts)) with property tests. One scan ([scan.ts](../packages/cli/src/compare/scan.ts)) serves the tab, "Since the previous run", the terminal line, `analyze` and `history`. An earlier run is input: it is read by the bounded reader that never follows a link, redacted, and escaped on the page (D270, D395). `report` gets plain data and reads no file.

The charts of the Compare tab are drawn by Chart.js, which is inside the page and never loaded (D415). `npx -y pnpm@12.23.0 gen:chart-bundle` ([scripts/chart-bundle.ts](../scripts/chart-bundle.ts)) builds [scripts/chart-entry.ts](../scripts/chart-entry.ts), the parts of Chart.js the page uses, with `tsup` into one minified script, and writes it with its versions and licences to [vendor/chart-bundle.ts](../packages/report/src/html/vendor/chart-bundle.ts), which is committed. A unit test fails when that file differs from what the generator makes, so run the generator after a change of the `chart.js` version or of the entry. `chart.js` is a development dependency only: the published package holds the text, and `dist/THIRD-PARTY-LICENSES.txt` holds the licences. [chart-data.ts](../packages/report/src/html/chart-data.ts) makes what the charts show, as a pure function of the same comparison the tables are made from. [chart-draw.ts](../packages/report/src/html/chart-draw.ts) draws it. The bundle and the drawing code are one second `<script>` with its own hash in the page's policy, and a page with nothing to draw has neither.

## 11. How a crawl finds and visits pages

```mermaid
sequenceDiagram
  participant C as runCrawl
  participant Q as Probe (HTTP request, no page)
  participant B as Page passes (Chromium)
  participant A as App
  C->>Q: the start URL, and only it
  Q->>A: HEAD, then GET when HEAD fails
  A-->>Q: status, content type, redirects
  Q-->>C: admitted, or the crawl stops with an error
  loop a round, until no page is new
    C->>B: each new page at each screen size, concurrency at a time
    B->>A: load the page, run the checks
    B-->>C: the links of the widest screen size pass
    loop each link, in sorted order
      C->>Q: probe it when its origin and path are allowed
      Q->>A: HEAD, then GET when HEAD fails
      A-->>Q: status, content type, redirects
      alt HTML under 400, not visited yet, under the page limit
        C->>C: add it to the next round
      else over the page limit
        C->>C: count it for the warning
      else
        C->>C: not visited
      end
    end
  end
```

[packages/core/src/run-crawl.ts](../packages/core/src/run-crawl.ts) is a breadth-first walk from the start URL:

- **Only links lead anywhere.** The links are the `a[href]` elements of the loaded page, read by the pass at the widest screen size ([page-pass-reads.ts](../packages/core/src/page-pass-reads.ts)). Nothing is clicked or submitted. The routes of your specs are not added: a page that no other page links to is visited by `run`, not by a crawl. A crawled page that a spec covers is judged with that spec's suppressions and sign-in.
- **What is never visited:** another origin, the built-in logout and sign-out paths, `crawl.exclude`, the `exclude` of the config and `--exclude` (specs left out before the run, redirects into them stopped by a probe), and, when the request would carry a sign-in or HTTP access, logout and delete paths ([cli.md](cli.md#signed-in-safety)). A link whose query makes a visit do something (`crawl.excludeQuery`) is not visited either, nor, for a site that is not your `baseURL` by default, a link that its `robots.txt` leaves out (`crawl.robots`).
- **The probe** ([link-status.ts](../packages/core/src/link-status.ts)) follows at most 5 redirects by hand and never requests another origin. A link that answers 400 or more, or that is not HTML, is not visited.
- **Redirects.** The start URL may move to another scheme or `www.` name of the same site, at most 3 times; a move to another site is an error. A link that redirects to another origin is not visited, unless a spec covers it: then the page is kept and the redirect is a finding.
- **The same page** is the same URL without its `#` part. A query makes another page. `/x` and `/x/` are one page when both answer with the same title and nearly the same length.
- **The limit** is `crawl.maxPages` or `--max-pages` (50 by default). The warning says how many more pages were found.

## 12. What is written on disk

```text
your project/                                  made by                                  git
  smokejumper.config.yaml                      init                                     commit
  .gitignore                                   init (adds two lines)                    commit
  smokejumper/
    specs/                                     init, plan, spec accept, review --ingest commit
    auth.setup.ts                              init                                     commit
    baseline.json                              baseline                                 commit
    ignore.json                                ignore, report --live                    commit
  .auth/<name>.json                            auth, or a setup script during a run     ignored by init
  .claude/skills/  .agents/skills/             skills install                           your choice
  .claude/commands/smokejumper-*.md            skills install                           your choice
  .claude/agents/smokejumper-reader.md         skills install                           your choice
  .smokejumper/
    cache/<spec id>.json                       run and baseline: the actions of a flow  commit
    runs/                                                                               ignored by init
      latest.txt                               the last run or plan pack
      <name>/latest.txt, <name>/<run id>/      --run-id <name>: a group of runs
      <run id>/
        report.json, report.html               run, crawl, baseline
        smokejumper-<run id>.html              run, crawl, baseline: the copy to send, files inside
        junit.xml, summary.md                  run, crawl, baseline
        screenshots/ snapshots/ requests/      run, crawl, baseline
        traces/                                a pass with a finding; holds the session
        lighthouse/                            --lighthouse
        llm.jsonl                              a model call
        drafts/                                run --changed
        review/                                review
        analysis/                              analyze
        plan/                                  plan --pack, plan --refresh (a folder of its own)
        spec-proposals.json                    review --ingest, plan, run --changed
        compare.json                           compare

~/.smokejumper/logs/<run id>.jsonl             run, crawl, baseline, plan, review, analyze, auth
```

The folders under your project are the defaults; `specsDir`, `runsDir`, `cache.dir` and `baseline.file` move them ([config.md](config.md)). `init` adds `**/.smokejumper/runs/` and `.auth/` to `.gitignore` and nothing else, so the action cache is committed with the specs. `routes`, `impact`, `report`, `runs`, `logs` and `history` write nothing into the project, except that `report --zip` writes one zip of a run into the current folder. A `plan` pack takes `latest.txt` although it holds no report: name the run for `report`, `review`, `analyze` or `compare` after one. The files of a run folder are listed one by one in [cli.md](cli.md#the-run-directory).

**The copy to send** is `report.html` with the pictures, request logs, page snapshots, draft specs and `report.json` in it as base64 elements that a script of the page opens (at most 25 MB, counted as the file is written; [cli.md](cli.md#the-run-directory)). Its logs and page texts are masked for secret shapes when they are added (a JSON file keeps the layout it had). A run replaces the secret values it knows (the values of headers whose name says they are secrets, the password, the model key) in the request logs and snapshots it writes, and in the free text and addresses of the report's findings and pages (after the fingerprints are made); it does not write the home folder as `~` there (the run id holds the user name on purpose, D409). It holds no trace, no Lighthouse report and no model log. It shows the screens of the app to whoever gets it, and the terminal says so each time it names the copy.

## Design principles in code

| Principle (PLAN.md) | What enforces it |
| --- | --- |
| Code checks decide, a model never fails a build alone | `checks` cannot import `ai` (D14, `test/boundaries.test.ts`); the judge is advisory and cannot change the exit code (D36); skipped flows never gate (D20) |
| Unsure means run everything | `computeImpact` escalates on git errors, unmapped files and uncovered API routes (D95) |
| No silent failure | a budget stop exits 3 and `skipped-budget` is reported (D20), and so does a check that threw (`pages[].incomplete`, D140); an unreadable cache is exit 2 |
| Agent-facing CLI | unknown flags, commands and config keys exit 2 listing the accepted ones; no prompts (D86) |
| Reviewable output | stable, sorted JSON for the action cache and the baseline (D34); one PR comment per PR (marker upsert) |
| Page content is untrusted | closed action set, same-origin goto checked before and after navigation, JSON-schema validated model output, escaped Markdown and HTML (D33, D36, R5) |
| A trap is never weakened to pass | every check ships a trigger and a must-not page; the eval scores the planted bugs and traps and gates on recall and false positives (D90) |
| No network surprises in tests | `vitest.setup.ts` blocks non-loopback `fetch`; test contexts abort non-loopback requests |
| Cheap model use | cache first, rules second, one model call last; reservations make overspend impossible (D93, D123) |

## Interactive diagram

[diagrams/architecture.html](diagrams/architecture.html) walks one pull-request run through the pipeline in section 3, step by step. It is built from [diagrams/architecture.diagram.json](diagrams/architecture.diagram.json) with the make-diagram tool; edit the spec, not the HTML.
