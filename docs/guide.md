# The whole tool on one page

Smokejumper is a QA agent for web apps. It opens the pages of your app in a real browser at phone, tablet and 16-inch laptop sizes, runs code checks on every one, and fails the build on what is broken. Code decides pass or fail: no model and no API key is needed for the verdict. A model, or your coding agent's own model, is used only where a rule cannot decide: to draft specs, to run written flows, and to review the pages like a manual tester, and what it says never fails a build.

This page covers everything the tool does today, part by part. A part marked **New in 0.3.0**, **New in 0.4.0**, **New in 0.5.0**, **New in 0.6.0**, **New in 0.7.0**, **New in 0.8.0**, **New in 0.8.1**, **New in 0.8.2** or **New in 0.9.0** changed or arrived in that release. Each part ends with where the full reference is. For the first run, go to the [quickstart](quickstart.md), or to the [Try it page](https://abhijitbansal.github.io/smokejumper/try.html) of the [showcase site](https://abhijitbansal.github.io/smokejumper/), which walks through a first run with your coding agent; for an index of every doc, to [docs/README.md](README.md).

| Part | What it is |
| --- | --- |
| [1. Check a site](#1-check-a-site-crawl) | `crawl`: no setup |
| [2. Specs and the config](#2-specs) | One file per page, or many in one `specs.yaml`; `init` and its config |
| [3. Run the specs](#3-run-the-specs-run) | `run`, tags, `impact` and `run --changed` |
| [4. Draft and refresh specs](#4-draft-and-refresh-specs-plan-and-spec) | `plan`, `plan --refresh`, `spec` |
| [5. Existing apps](#5-existing-apps-baseline) | `baseline` |
| [6. Signed-in pages](#6-signed-in-pages-auth) | `auth`, `crawl --auth`, signed-in safety |
| [7. The checks](#7-the-checks) | What fails a build and what only advises |
| [8. The report](#8-the-report) | `report.html`, `report.json`, the run folder |
| [9. AI review and analysis](#9-ai-review-and-analysis-review-and-analyze) | `review`, `analyze` |
| [10. The terminal and the run log](#10-the-terminal-and-the-run-log) | The live bar, `logs` |
| [11. Pull requests and CI](#11-pull-requests-and-ci) | `comment`, exit codes |
| [12. The agent skill](#12-the-agent-skill) | `skills install`, how an agent uses it |
| [13. Compare runs](#13-compare-runs-compare-and-history) | What is new, fixed, slower and faster since any earlier run |

## 1. Check a site: `crawl`

```sh
npx smokejumper crawl http://localhost:3000 --dev-server
```

`crawl <url>` follows the same-origin links from the start page (up to 50 pages, `--max-pages` changes it), loads each page at four sizes: phone, tablet, 16-inch Windows laptop and 16-inch MacBook Pro (`--viewports`, or your own list in the config's [`viewports`](config.md#viewports)), and runs every check. It needs no config and no spec, and it never clicks or submits anything. `--dev-server` marks a development server, where React fires effects twice and a slow page only warns. The run ends with a verdict line, the path of `report.html` and an exit code ([part 11](#11-pull-requests-and-ci)).

**New in 0.3.0.** A crawl says when it stopped at its page limit and how many more pages it found (`run.crawl` in `report.json`); the CLI reports and never asks to raise the limit. `crawl --auth <name>` crawls signed in with one saved sign-in ([part 6](#6-signed-in-pages-auth)).

**New in 0.4.0.** In a subfolder of a project, a crawl uses the project's config and its runs folder ([part 2](#2-specs)).

**New in 0.5.0.**

- A link whose query makes a visit do something, such as `?add-to-cart=5` or `?action=delete`, is neither visited nor requested. `crawl.excludeQuery` sets the list.
- A crawl of a site that is not your `baseURL` obeys its `robots.txt` and says how many links it left out. `--ignore-robots` or `crawl.robots` changes that.
- `/about` and `/about/` are checked once when they are the same page, and both when they differ.

Reference: [cli.md, crawl](cli.md#crawl), [config.md](config.md#crawl).

## 2. Specs

A spec says what a page is for and where it is. Many specs go in one `smokejumper/specs/specs.yaml` (an entry per route), or one Markdown file per route:

```yaml
products-id:
  route: /products/[id]
  url: /products/1
  purpose: Show one product with price and add-to-cart.
```

A spec carries per-route suppressions (with a reason), a sign-in (`auth`), budgets for the performance check, flows written in plain English, and invariants a judge can check. A spec without `status: approved` is a draft: it runs and reports, and never fails the build. `smokejumper init` writes the config, the specs folder and the `.gitignore` lines, and never overwrites a file.

**New in 0.3.0.**

- Four fields that describe a route for people and for the report: `summary`, `criticality` (`high`, `normal` or `low`), `tags` and `reviewed` (who refreshed the spec, and when). The report shows them, and a high criticality route comes first among equal fixes.
- A legend at the top of a spec file and a `# from:` comment on a field say what each key is and who wrote it (you, the plan, an AI). A field that is yours is never changed in place; a change to it is a proposal ([part 4](#4-draft-and-refresh-specs-plan-and-spec)). `init` writes the legend, and every first draft carries it.

**New in 0.4.0.**

- **`init` writes every setting**, each at its default, commented out and explained in a line. To change one, remove the `# ` in front of its line; a block is commented as a whole. Reading the file runs no code. `init --print-config` prints it, to compare with a config you have.
- **Any folder of the project works.** A command looks for the config in the folder you are in, then in the folders above it, up to the one that holds `.git`. It says which file it found (`config: <path>`), and uses only files you own.

Reference: [specs.md](specs.md), [config.md](config.md).

## 3. Run the specs: `run`

```sh
npx smokejumper run
npx smokejumper run --tag checkout
npx smokejumper run --changed --base origin/main
```

`run` runs the code checks, then the flows, then the advisory judge, for the specs in the config, against its `baseURL`. `routes` lists every route the CLI can find and the spec that covers it, `impact` prints the specs a git diff affects and why, and `run --changed` runs only those. It fails open: when it cannot tell, every spec runs. A new route gets a draft spec in the run folder, and the report lists it.

**New in 0.3.0.**

- `--tag <tag>` runs the specs that carry a tag, on `run`, `review` and `plan --refresh`. A tag no spec carries is an error that lists the tags in use, so a typo never passes as an empty run.
- The flows a model drafts for a new route are a proposal in the run folder, never written into the draft. Every flow change is a proposal on every path, and a flow is a step a later run performs ([part 4](#4-draft-and-refresh-specs-plan-and-spec)).
- A run records the commit, the branch and whether the working tree had uncommitted changes (`run.git`), and the version of the app under test (`run.app`, from `SMOKEJUMPER_APP_VERSION`, the config's `app.version`, `package.json` or the first page). The report marks a dirty tree; it never changes the exit code.

**New in 0.5.0.**

- A click in a flow that opens a new tab on your app is followed there, with the same guards. A tab on another site is closed and the flow goes on where it was, with a warning; a later step that needs that site fails and says why.
- A step is matched against the names of buttons and links first, a whole name before a part of one, then against plain text. A step that is skipped says why.
- The summary counts user journeys by how they ended. A run that passes only because its specs are drafts says what would fail an approved spec.

**New in 0.8.0.**

- Each later flow of a spec starts clean, with empty cookies and storage and the saved sign-in put back. A flow that relied on an earlier one must be joined with it.
- A step can say which of several it means: `Click "Start" (nth 2)`, also for `Fill`, `Select`, `Check` and `Uncheck`. A step that stops because a name stands twice says so.

Reference: [cli.md, run](cli.md#run), [ai.md](ai.md#flows), [impact.md](impact.md).

## 4. Draft and refresh specs: `plan` and `spec`

`plan` drafts a `status: draft` spec for a route that has none (`plan /checkout`, or `plan --all` to crawl first). With an API key it asks the planner model; without one, `plan --pack` writes the pages and the screenshots for your coding agent's model, and `plan --ingest` writes the answer it wrote. An existing spec is never overwritten.

**New in 0.3.0.**

- `plan --refresh` is the inverse: it packs the pages of the specs you already have, so an agent can bring them back in line with the app. The AI review does the same for the specs of the routes it reviewed.
- A refresh changes only what the tool wrote: the `purpose`, `summary`, `criticality`, `tags` and invariants of a draft are rewritten in place, with a parse-and-compare guard. Everything else is a proposal: a change to an approved spec, to a field you wrote, and every change to `flows`.
- `spec proposals` lists the proposals of a run (what the spec holds now and what is proposed), and never writes. `spec accept <run> <spec-id> --proposal <digest>` applies exactly one, after your yes. `review --no-spec-refresh` leaves the spec files alone.

Reference: [cli.md, plan](cli.md#plan), [cli.md, spec](cli.md#spec), [specs.md](specs.md#refreshing-specs).

## 5. Existing apps: `baseline`

On an app that already has problems, `smokejumper baseline` records today's findings in a file, so that later runs fail only on new ones. A baselined finding is shown and never gates. Findings on one route that you accept for a reason are suppressed in its spec instead, and stay in the report as suppressed. `smokejumper ignore <id> --reason "..."` ignores one finding you have seen, on its page or everywhere, and the config's `ignore` takes rules; the report's Ignore button writes the command for you (and saves it itself under `smokejumper report --live`). A page you do not want looked at goes in `exclude` ([config](config.md#exclude)).

Reference: [cli.md, baseline](cli.md#baseline).

## 6. Signed-in pages: `auth`

A spec with `auth: <name>` runs with a saved sign-in. `smokejumper auth from-chrome <name>` copies the sign-in of your running Chrome (Chrome shows an Allow dialog); `smokejumper auth login <name>` opens a window where you sign in by hand when that cannot be copied. The state file is written with mode 0600 and is git-ignored. Use a test account: the traces of a run hold the session cookie.

**New in 0.3.0.**

- `crawl --auth <name>`, or `crawl.auth` in the config, crawls every page with that saved sign-in, so the pages behind a login are checked and not the login page. `report.json` records the name in `run.crawlAuth`.
- **Signed-in safety.** A run that carries credentials (a saved sign-in, `http.headers`, `http.credentials`) never requests a logout or delete path, in any pass or probe. `report.json` lists what was skipped (`run.safety`). This also covers a run that only sends a preview-bypass header, which 0.2 did not.
- `auth from-chrome` has `--default-port`, and names the other host when a sign-in lands on one, so a sign-in copied for one site is not saved for another by mistake.
- A saved sign-in goes only to its own site: `crawl --auth` on another origin is refused.

Reference: [cli.md, auth](cli.md#auth), [cli.md, signed-in safety](cli.md#signed-in-safety), [config.md](config.md#auth-sign-in-states).

## 7. The checks

| Check | What it finds | Fails the build |
| --- | --- | --- |
| `overflow` | Content cut off or scrolling sideways at one of the widths | yes |
| `console` | Uncaught exceptions, unhandled rejections, `console.error` | yes |
| `failed-requests` | Requests to your own origin that fail, answer 4xx or 5xx, or are blocked by CORS | yes |
| `broken-links` | Links of your own site that answer 400 or more, except 401 | yes |
| `a11y` | axe-core violations (WCAG 2.2 AA) | none by default; critical and serious with `checks.a11y.gate: true` |
| `duplicate-requests` | The same API call sent twice within a second | yes, except with `--dev-server` |
| `perf` | Nine audits and two time rules (heavy pages, large scripts, slow calls) and your own budgets | a page load over 10 s twice, or a request over 10 s; budgets, if you opt in |
| `security` | Secrets in URLs and pages, weak cookies, missing headers, open CORS | never (advisory) |
| `layout` | A fixed or sticky box over text or a button; content that runs into the next block | never (advisory) |
| `content` | `undefined`, `NaN`, unfilled `{{marks}}`, lorem ipsum, translation keys, loaders that never stop | never (advisory) |
| `page-basics` | Missing or repeated titles; no description, language, icon or link preview | never (advisory) |
| `outside-links` | Dead links to other sites: 404, 410, or a domain that no longer exists | never (advisory) |
| `keyboard` | Controls the Tab key cannot reach, focus nobody can see, places where Tab gets stuck | never (advisory) |

`vitals` also records the Web Vitals of each page and gates on nothing. Every check ships with a page that triggers it and one that must not, and a tool-wide evaluation runs against two fixture apps with planted bugs and traps: it needs every planted bug found, no false positive and no model call.

**New in 0.3.0.** The slow rule: a page load or a finished request over 5 s warns and over 10 s fails the run, to the page's own origin or an `apiOrigins` origin. Another company's server only warns, a stream is skipped, and a request that never got an answer warns and never fails. `perf.longRequests` lists the polling paths of your app. The network idle wait is 10 s.

**New in 0.5.0.**

- **`layout`**, a new check for what a person sees at once: a box that stays on screen over text or a button, and content that runs into the next block. It is a tip and never fails a run.
- A page over the load limit is loaded a second time and fails only when it is over both times. The second load sends only `GET` and `HEAD`.
- Accessibility problems that one change would fix are one row. A contrast finding says what was measured and what is needed.

**New in 0.6.0.**

- One fault is one row: a browser message that names the page it was written on is one problem with its pages, and five or more dead links on the same page are one card.
- Three things no longer fail a run: a browser message about a report-only security policy, a script or stylesheet of another site that fails once and then loads, and a row of cards that moves sideways while the page scrolls.
- `layout` also points out a page whose data calls came back empty and that says nothing about it.
- A page that cannot be closed, or that answers a navigation with nothing, no longer holds the run.

**New in 0.7.0.**

- Four new checks, all advice: `content`, `page-basics`, `outside-links` and `keyboard`. A run of a public app asks the addresses its pages link on other sites (100 at most), with no cookies; for an app on your own machine or network, and in a signed-in run, it does not.
- Every check has a switch, `checks.<check>.enabled`, and the report says which were off.
- `colorSchemes: [light, dark]` checks each page in dark mode too, at its narrowest and widest screen.
- A link that answers 429, and a page that turns automated visits away with 405, read "not checked" and fail nothing.

**New in 0.8.0.**

- Missing headers are reported only where a password, personal data, a form that sends or a session is at stake. A box the visitor can close is not `covered`, and the 401 of a signed-out visitor is no problem.
- The full-page pictures wait for what scrolling starts, such as a fade-in, and a slice shows what the full picture shows.

Reference: [checks.md](checks.md).

## 8. The report

Every `run`, `crawl` and `baseline` writes `report.json` (the schema is versioned), `report.html`, `junit.xml`, `summary.md` and the evidence of each finding (screenshot, trace, request log) into `.smokejumper/runs/<run id>/`. Known secret shapes are masked in all of it. `--run-id <name>` groups the runs of one task, `smokejumper runs` lists them and `smokejumper report` opens one.

`report.html` is one self-contained file that opens from disk, with no network at view time. Its tabs: Overview, Findings, Compare, Routes, Performance, Network, Anomalies and Review.

**New in 0.3.0.**

- **A new page.** The first screen answers four questions: did it pass, what to fix first, is it slow, and did an AI look. Under the title it shows the address that was scanned, large, and one line of numbers: URLs visited, routes, screen sizes, checks, Must fix, Should fix, how long it took and when.
- **Four levels**, the same words in the report, the terminal box, `summary.md` and the pull request comment: Must fix (gates), Should fix, Worth a look, Ignored. A level is a word, a shape and a colour, never a colour alone. Findings are cards that say what to do for every rule.
- **Day and Night.** The page is Day by default, whatever the computer prefers. A button switches to Night and remembers the choice in the browser; a printed page is Day.
- **Routes as rows**, with a mark for each screen size, the criticality, tags and summary of a spec, and the date of its last AI refresh. The Performance tab says what is slow and, in "Since the previous run", which pages got slower or heavier than the earlier run, with the same limits `analyze` uses. The Network tab lists problems only, each failed request with the reason in plain words; requests that the browser cancelled are listed apart. The Anomalies tab lists the numbers that stand out, from a scan without a model that every run makes.
- **A shareable copy.** A run id carries your user name, and the page is also written as `smokejumper-<run id>.html` for sending, since 0.4.0 with its screenshots and logs inside, so that one file is enough. `runIdHost: false` in the config, or `SMOKEJUMPER_RUN_ID_HOST=0` for any one command, leaves the name out. Read a page before you send it: a signed-in run shows what the session saw. `smokejumper report --zip` writes a run as one zip, without the browser traces and the comparison with an earlier run.
- `report.json` has no schema change for the new page.

**New in 0.4.0.**

- **How this run was set up.** A block of the Overview, in "Run details", shows the config file, the screen sizes, the git state and how many settings differ from the default. Open it for every setting with its value (or how many entries it has) and, when changed, its default, then the flags you typed, the names of the environment variables that changed the run, the commit, the branch and the uncommitted files under the folder of the config (up to 30, with their status; the rest of the repository is a number). The values of headers, credentials and keys are never stored. This list is in the report and its shareable copy, and not in `summary.md` or the pull request comment, where `run --changed` names only the changed files that selected a spec. A crawl of an address that is not your project's `baseURL` records less: no git state and no config file name.
- **A card shows the page you filtered to.** Filter the Findings tab by a route, a screen size or a word, and each card shows that page's own message, pictures and files; "Also on" lists the others. Before, a card always showed the first page it was seen on.
- **Ignore.** A button on each card collects findings you accept and writes the `smokejumper ignore` command to paste, for this page or everywhere, with your reason.
- **The Compare tab** ([part 13](#13-compare-runs-compare-and-history)), and pages that got faster beside the ones that got slower.

**New in 0.5.0.**

- A card under "Fix these first" names the element and the amount, such as `button.next, 7 px past the edge at 375 px`. Findings that read the same are one card.
- When an AI reviewed the pages, the Overview shows its strongest suggestions in that list, marked AI. A finding can say what a visitor loses.
- The Review tab folds its `low` findings under `Small things`.

**New in 0.6.0.**

- After an AI review, a short summary stands on top: what was found and what to do first. It can leave out or overstate a problem, so read the list too.
- A suggestion shows its screenshot, with a box round the text when the tool is sure of the place.
- On the Routes tab each screenshot names its screen width, and counts are links to the findings.
- A button at the top opens the one file to send, and says how large it is and what it holds.
- `capture.hide` in the config leaves boxes, such as a cookie notice, out of the full-page pictures. The checks still see them.

**New in 0.7.0.**

- A problem of most pages or of the server is one row, with the likely owner and the pages. Those that cost a visitor nothing are in the closed "Site-wide and platform".
- Beside the verdict stands how strong the gate was: pages checked of pages tried, approved specs, journeys, the judge and draft failures.
- A missing header finding shows the headers the page did send, never the value of a cookie or a sign-in.

**New in 0.8.0.**

- "Fix these first" is one list: the problems of the checks and what the AI review saw, in the order of what a visitor loses, with a picture of the marked element where the run has one. `summary.md`, the pull request comment and the terminal use the same order.
- Small polish, problems that cost a visitor nothing, the setup of the run, the counts and the warnings are closed lines below it.

Reference: [cli.md, outputs](cli.md#outputs), [cli.md, report.html](cli.md#reporthtml), [report-schema.md](report-schema.md).

## 9. AI review and analysis: `review` and `analyze`

`smokejumper review` writes a pack for a coding agent to review the pages the way a manual tester would: wording, layout that looks wrong, confusing UX. It makes no model call itself and runs no browser. `review --ingest <file>` attaches the agent's answer to the report as an advisory "AI review" section, and `review --judge-only` is the same for spec invariants when no API key judged them. A review never gates.

`smokejumper analyze` computes network and performance statistics for a run, compares them with an earlier run, and writes a pack for an agent to find anomalies; `analyze --ingest` attaches the answer.

**New in 0.3.0.**

- The pack lists the routes with problems first and names every route it left out. `review --variants <n>` offers more than one URL of a route that stands for many pages, and an answer may name the URL it saw and list the pages it reviewed.
- `review --not-run unattended|declined` records why no review ran. With nobody to ask, a review never runs.
- The summary and the pull request comment carry one AI review line, and the Review tab says what the review covered.
- An answer may carry spec updates ([part 4](#4-draft-and-refresh-specs-plan-and-spec)), and an AI review may report the version of the app that a page shows.

**New in 0.5.0.**

- **A visual pass.** `review` writes picture jobs, `visual-1.md` and so on, one for every two routes, that judge the pictures: the first screen, the slices of a long page and the whole page, at the narrowest and the widest width, with ten questions for each page. `--no-visual` leaves them out.
- `review --ingest` takes several answer files and merges them. `review` and `analyze` say what they attached.
- The packs are much shorter, and a full-page picture is taken after the page was scrolled, so lazy content is in it.
- A spec rule is judged on a narrow screen as well as a wide one and passes only when it holds in both.

**New in 0.6.0.**

- `review --ingest <file> --check` checks an answer without writing anything, lists the problems of the code checks with their ids, and shows findings that may be one problem.
- The answer may hold a `summary` of up to 5 bullets for the top of the report.
- The pack holds as many routes as `--max-pages` says, and slices of a wide page go to 12,000 px (7,000 before).

**New in 0.7.0.**

- `review.instructions` in the config, or `review` in a spec, is your own wish in plain words. The report shows it beside each finding that rests on it, and says of every wish: broken, holds, could not be judged, or not checked.
- The review may give usability ideas, at most three for a page and ten for a run. They are no problems and are never counted.
- Small findings stay in. `leaveOut` of an answer needs a `kind`: the finding is wrong, or it repeats another.
- A summary that names a page that is not there is refused, and a failing problem it does not mention is listed beside it.

**New in 0.8.0.**

- A code finding that several routes have stands once in the pack, with its routes.
- `--check` pairs two findings only where one fix would settle both, and names the findings without a box in one line.
- `same` keeps what each finding adds, in a short form when the whole does not fit, and says which it shortened.
- `leaveOut` can say that a finding repeats one of an earlier run.
- Findings that only look less tidy share one line for each kind, with every place kept. `small` names them. A finding above low keeps its own line.
- A picture job gives full paths, and the whole page first where one picture of it can be read.
- A picture job that shows what one of an earlier run showed is not read again: its earlier answer is used, and the report says so. `--fresh` has it read anew.
- `review` says what the review will cost, in tokens, before anything is read, and the skill asks you: thorough, economy or the code checks only. `--level economy` has a small model do the reading; it finds fewer faults, and the report says which level it was.
- `--skip-unchanged` leaves out the pages that look and read exactly as an earlier review read them, and keeps what was reported on them. `--max-pictures <n>` is for a host that takes only so many pictures at once.
- `skills install` also writes `.claude/agents/smokejumper-reader.md`, a small helper for the economy level that can only read and write files.
- A usability idea is dropped as a repeat only when it asks for what a finding asks for.
- `plan --pack` shows each page at the widest and the narrowest width of your config, the widths a run uses.
- `analyze` flags only what costs time or data, never a page that is lighter than the others, and leaves the set-up of a connection out of a call's time.

**New in 0.8.1.**

- At the thorough level helpers on your strongest model read the pages, two each, with the pictures first and then the texts. Your own agent only joins what they found. In Claude Code this takes fewer tokens with the agent `smokejumper-reader`.
- Every low finding about layout, looks or consistency shares a line without being sorted; `small` names those of the other kinds. In the report each point of such a line has its own pictures.
- `fixes` of an answer says what to do for a finding that does not say it, and `--check` lists the findings above low that still have none.
- `--check` names the model that each answer file says it is from.

**New in 0.8.2.** The review of a public site changes no spec file unless you ask for it, because a public site gets no question first.

Reference: [cli.md, review](cli.md#review), [review.md](review.md), [analyze.md](analyze.md).

## 10. The terminal and the run log

**New in 0.3.0.** On a terminal, `run`, `crawl` and `baseline` show a banner, a live progress bar and a closing box (the verdict, the count of routes, screen sizes and checks, Must fix and Should fix, the first fixes, the slowest pages and the path of the report). `NO_COLOR`, `FORCE_COLOR` and `SMOKEJUMPER_PLAIN` change it; a pipe, CI and `--json` get the plain lines (the verdict line now counts routes, screen sizes and checks and says `fail the run` where 0.2 said `gating`, and there are new `dirty:`, `shareable copy:` and page limit lines).

`run`, `crawl`, `baseline`, `plan`, `review`, `analyze` and `auth` (`from-chrome` and `login`) write a private log of what they did in `~/.smokejumper/logs` (`logs.keep` files stay; `SMOKEJUMPER_LOG_DIR` moves the folder). A line holds no header, cookie, body or page text. `smokejumper logs` lists them, and `smokejumper logs show --slowest 5` shows the slowest passes of one run.

**New in 0.4.0.** A command ends with a suggestion for what to do next (one since 0.8.0, up to three before), most with a command to paste as it stands: inside the closing box on a terminal, as a `next:` line otherwise. It goes to stderr, never appears with `--json`, `--quiet` or in CI, and is for a person: an agent follows the steps of the skill.

Reference: [cli.md, the run log](cli.md#the-run-log), [cli.md, logs](cli.md#logs).

## 11. Pull requests and CI

`smokejumper comment` posts the summary of a report as a pull request comment, redacted. Exit codes: 0 pass, 1 a gating finding, 2 a config, spec or usage error, 3 a run that did not complete and nothing gates (a budget ran out, or a check threw). For GitHub, `npx smokejumper init --ci` writes a workflow that runs `npx smokejumper ci` on each pull request ([docs/action.md](action.md)).

**New in 0.3.0.** `summary.md` and the comment use the four levels of the report, and carry one line for the commit and the dirty state, one for the version of the app, and one for the AI review. `comment` posts the redacted report, so a hand-edited `report.json` cannot put a secret into a comment.

**New in 0.7.0.** The [GitHub Action](action.md) is released, and `init --ci` writes the workflow for it. A `ci` block in the config says what CI runs: which checks, only what changed or everything, AI off (the default) or on. The report names what a CI run left out, and a pull request from a fork does not fail for having no model key.

**New in 0.9.0.** `npx smokejumper ci` is the whole job in one command: it starts your app or serves a folder of HTML files, runs the specs or a crawl, and stops the app. The `ci` block of the config says all of it, so the workflow stays a few fixed lines and you can run the job on your computer first. A project with no approved spec is crawled. `ci.gate: false` reports and fails nothing. A repository with no `package.json` needs no install: the Action brings its own Smokejumper.

Reference: [cli.md, ci](cli.md#ci), [cli.md, comment](cli.md#comment), [cli.md, exit codes](cli.md#exit-codes).

## 12. The agent skill

`npx smokejumper skills install` copies a skill for Claude Code, Codex and others (Cursor: unconfirmed) into your repository. It never overwrites a file you edited, and `skills status` says whether it is current. The skill runs the CLI, reads `report.json`, fixes the gating findings, and reviews the pages afterwards.

**New in 0.3.0.**

- The skill asks once, before the first run, whether the review may run, and apart from it whether to draft specs for routes that have none. One yes covers a site's runs, and names its sign-in.
- It defines what a public site is, and asks before a signed-in crawl. A host is public only if anyone on the internet can open it without a VPN, tunnel or sign-in.
- It opens a screenshot only for a public run that did not sign in, or after the yes, and never a trace.

**New in 0.4.0.**

- **Slash commands in Claude Code**, one for each job: `setup`, `qa`, `crawl`, `ai-review`, `compare` and `specs`. `skills install` writes them as `/smokejumper-qa` and so on, into `.claude/commands`; the plugin has them as `/smokejumper:qa`. In any agent with the skill, `/smokejumper qa` does the same, and in Codex `$smokejumper qa`. A command you edited is never overwritten. Typing one is a yes to that job only: the skill still asks before pages go to a model.
- The questions come after `impact`, when it is known that something will run.

**New in 0.5.0.** The skill runs the visual pass on its own. It no longer takes a `.dev` address for a test site, and asks before it reviews a preview on `vercel.app`, `netlify.app`, `pages.dev` or `workers.dev`. It runs more than one browser only when you allow it.

Reference: [review.md](review.md), the skill's own [SKILL.md](../skills/smokejumper/SKILL.md).

## 13. Compare runs: `compare` and `history`

**New in 0.4.0.** Every run stays on your disk under `.smokejumper/runs/`, and the report compares the new one with the ones before it.

- **The Compare tab** of `report.html` says what is new, what is fixed, what fails the run now and did not then, which pages got slower or faster, and which settings differ. A list picks the earlier run: up to 10 of the group, else of the same command and address. The file still opens with no network, because every comparison is written into it.
- **Checked less.** A run can pass because it looked at less: a new `exclude`, a deleted step, a budget that was removed, a check that no longer gates. The tab says so at the top, names what is gone and why, and shows the lines that changed in each spec and each list setting. The Overview, the terminal, `summary.md` and the pull request comment say it too. Each problem that failed the earlier run and is gone without being fixed is named, with the reason: accepted in the baseline, ignored, or not looked for. It never changes the verdict. Both runs must be made by 0.4.0 or later to see changes inside a spec.
- **Any past run.** `smokejumper compare --with <run>` compares the latest run with any other, prints the result and draws the report again with it. Two run names compare any two: `smokejumper compare <run> --with <run>`. The older one is always "then".
- **Charts.** The tab draws the problems and the median load time of each run, before and now for the pages that changed most, and one page over the runs. The same numbers are in the tables below.
- **"Fixed" means looked for and gone.** A run records which checks it ran, on which pages and screen sizes. A problem that is gone is called fixed only when the later run looked for it there, inside a user journey too. Else it is "not checked in this run", so a crawl of one page never "fixes" the other forty. The tab also says what this run left out: pages, screen sizes, checks, rules that are now off, journeys that stopped earlier.
- **Over time.** `smokejumper history` lists the runs of the group, with problems counted as the page header counts them, and `history --route /checkout` shows LCP, CLS, INP and transfer of one page for each screen size. The Performance tab holds each page's LCP against the median of its own earlier runs, from three earlier runs on.
- `run`, `crawl` and `baseline` print one `compare:` line when there is an earlier run. There is none right after an upgrade to a new minor version, when the earlier run was made by the old one.

One comparison is one sample: a page can be slower once for no reason. AI review results are not compared, a run made before 0.4.0 did not record what it looked at (the page says that the comparison is weaker), and there is no history across computers.

Reference: [cli.md, compare](cli.md#compare), [cli.md, history](cli.md#history), [analyze.md, comparing runs](analyze.md#comparing-runs).
