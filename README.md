# smokejumper
**The QA pass your coding agent skips.** It opens every page of your app at phone, tablet and laptop sizes and fails the build on what is broken. Code decides: no model and no API key in the verdict.

[![npm](https://img.shields.io/npm/v/smokejumper)](https://www.npmjs.com/package/smokejumper) [![license](https://img.shields.io/npm/l/smokejumper)](LICENSE)
[![ci](https://github.com/abhijitbansal/smokejumper/actions/workflows/ci.yml/badge.svg)](https://github.com/abhijitbansal/smokejumper/actions/workflows/ci.yml)

[![The report of a failing run: the verdict and the first fixes](https://raw.githubusercontent.com/abhijitbansal/smokejumper/main/site/public/captures/report-overview.png)][site]

- **No specs to start.** `smokejumper crawl <url>` checks every page your links reach, but follows no link that acts, such as `?add-to-cart=5`. The [showcase site][site] shows a run.
- **A report that says what to fix first.** A card per finding names the element and the fix; known secrets are masked. It shows the run setup, and what is new, fixed or slower since an earlier run.
- **An AI review that never decides.** After your yes, your agent's model reviews like a manual tester and may refresh draft specs. It never fails the build ([docs/review.md](docs/review.md)).
- **Signed-in crawls that stay safe.** `auth from-chrome` copies the sign-in of your running Chrome; `crawl --auth` skips logout and delete paths and reports each one it skipped.
- **Tests what you changed, in CI too.** `run --changed` runs only the pages a git diff touches ([how](docs/impact.md)); `init --ci` writes the GitHub workflow ([how](docs/action.md)).
- **Made for agents.** A bundled skill lets Claude Code or Codex run it (Cursor is unconfirmed), read `report.json`, fix and rerun. Nothing prompts.
## What it catches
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

Each check, its false-positive rules and its limits: [docs/checks.md](docs/checks.md). An optional model runs written flows and advisory judgments ([docs/ai.md](docs/ai.md)).
## Install
```sh
npm i -D smokejumper
npx playwright install chromium
npx smokejumper skills install
```
- Needs Node.js 22.18 or later (23.6 or later on the 23 line), Chromium (the second command), and git (for `impact` and `run --changed`).
- pnpm or Yarn, or your own Playwright: [quickstart](docs/quickstart.md#1-install). With your coding agent, step by step: [Try it](https://abhijitbansal.github.io/smokejumper/try.html).
## Quickstart
```sh
npx smokejumper init                                        # 1. write the config, the specs folder and .gitignore lines
npx smokejumper crawl http://localhost:3000 --dev-server    # 2. check every linked page of the running app; no specs needed
npx smokejumper plan --all                                  # 3. draft a spec for each page (the app runs at the baseURL of the config)
npx smokejumper run                                         # 4. run the page specs in smokejumper/specs/
npx smokejumper baseline                                    # 5. on an existing app: record today's findings so only new ones fail
npx smokejumper run --changed --base origin/main            # 6. test only the specs your diff touches
```
## Config
`smokejumper.config.yaml` holds the settings. Only `baseURL` is required. The ones people change first:
```yaml
baseURL: ${PREVIEW_URL:-http://localhost:3000}
viewports: [phone, tablet, macbook-16]
exclude: ['/blog/**']
ignore:
  - check: console
    match: ResizeObserver
    reason: Noise from a third-party widget.
checks:
  a11y:
    gate: true
```
- `${NAME}` reads an environment variable; `${NAME:-text}` has a fallback. `npx smokejumper init --print-config` prints every setting. Each one: [docs/config.md](docs/config.md).
## Commands
| Command | What it does |
| --- | --- |
| `smokejumper init` | Write the config with every setting at its default, commented out, the specs folder and `.gitignore` lines; never overwrites. |
| `smokejumper auth` | Save a sign-in for specs with `auth`: copy it from your running Chrome (`from-chrome`) or sign in by hand in a window (`login`). |
| `smokejumper crawl` | Crawl a site from a URL and run the code checks; no specs needed. On a site that is not yours it obeys `robots.txt`. |
| `smokejumper run` | Run the code checks, flows and judge for the page specs; `--changed` runs only what a diff touches. |
| `smokejumper ci` | Run a whole CI job from the config: start the app, run the specs or a crawl, stop the app (`--print` shows the settings). |
| `smokejumper impact` | Print the specs a git diff affects and why; no browser. |
| `smokejumper routes` | List every route the CLI can find and the spec that covers it; `--crawl` adds linked pages. |
| `smokejumper baseline` | Record today's findings so later runs fail only on new ones. |
| `smokejumper ignore` | Record findings to ignore in `smokejumper/ignore.json`, take them back, or list them. |
| `smokejumper report` | Open the HTML report of a run, or print its path; `--live` can save ignores, `--zip` packs it. |
| `smokejumper runs` | List the runs on disk, newest first (`--json` for an agent). |
| `smokejumper compare` | Compare a run with any earlier one: what is new, fixed, slower and faster, and whether this run checked less; the report is drawn again with it. |
| `smokejumper history` | The runs of a group over time; `--route` shows the times of one page for each screen size. |
| `smokejumper logs` | List the run logs in your home folder (`logs list`), or show the passes of one with their times (`logs show`). |
| `smokejumper review` | Write a review pack for a coding agent to review the pages like a manual tester. |
| `smokejumper analyze` | Statistics for a run, a comparison with the previous run, and a pack for your agent to find anomalies; `--ingest` attaches its answer to the report. |
| `smokejumper plan` | Draft specs for routes that have none; `--refresh` packs the specs you have for your agent to bring up to date. |
| `smokejumper spec` | Show or accept the spec edits that a review proposed. |
| `smokejumper comment` | Post the run summary as a pull request comment. |
| `smokejumper skills` | Install the bundled agent skill, or check the installed copies. |
## Specs
Many routes in one `.yaml` file in `smokejumper/specs/` (or one Markdown file per route, such as `checkout.md`):
```yaml
products-id:
  route: /products/[id]
  url: /products/1
  purpose: Show one product with price and add-to-cart.
```
- A spec without `status: approved` is a draft: it runs and reports, but never fails the build. A dynamic route needs a concrete `url`. Every key and rule: [docs/specs.md](docs/specs.md).
## Output
Each run writes `report.json`, `report.html`, `junit.xml`, `summary.md` and evidence under `.smokejumper/runs/`; `--run-id <name>` groups runs ([docs/cli.md](docs/cli.md#the-run-directory)).
To share one, send `smokejumper-<run id>.html`; it holds the screenshots, logs and your user name ([`runIdHost: false`](docs/config.md#runidhost) or `SMOKEJUMPER_RUN_ID_HOST=0` drops the name).
## With a coding agent
- Ask your agent "QA my change" or "review the site like a manual tester". Before the first run it asks if it may draft specs for routes with none; approved specs change only on your yes.
- `skills install` adds `/smokejumper-qa` and five more to Claude Code (`/smokejumper:qa` as a plugin); it keeps a file you edited. More: [docs/review.md](docs/review.md).
## Exit codes
| Code | Meaning |
| --- | --- |
| 0 | Pass: no gating findings. |
| 1 | At least one gating finding (it outranks a budget stop: a run with both exits 1). For `auth`: nothing was saved. |
| 2 | Config, spec or infrastructure error, or a usage error (unknown command or flag, missing argument), or a run that stopped early on an error (the browser disconnected): the partial `report.json` then has `exitCode` 2. |
| 3 | The run did not complete and nothing gates: the time budget (`budget.maxMinutes`, page passes not started in time are skipped) or the model budget (`budget.maxUsdPerRun`, flow steps and judgments are reported as `skipped-budget`) ran out; a check threw on a page, or the page stopped answering (listed in `pages[].incomplete` and shown as a JUnit `<error>`); a crawl could not read the links of its start page, every link of a signed-in crawl was sent to another site, or the site refused a page of a crawl (403 or 429); a flow of an approved spec had no model or cached action to run it with; or `run --changed` had only new routes and no page of them could be opened. For `auth`: the state was saved, but its sign-in was not confirmed (see [docs/cli.md](docs/cli.md#auth)). |
## What changed

Each release, newest first. Every change in full: [CHANGELOG](https://github.com/abhijitbansal/smokejumper/blob/main/packages/cli/CHANGELOG.md).

### 0.10.0

- **This can leave you without an artifact:** when your CI signs in and the repository is public, the run is no longer uploaded, because its screenshots show the account. The comment and the page of the job stay. To upload it all the same, set `upload-signed-in: 'true'` in the workflow.
- **New: CI can check an app with a login.** Your script signs in with a test account, and the email and password are GitHub secrets ([how](docs/action.md#an-app-with-a-login)).
- **New: `auth.<name>.env` in the config names the variables of your sign-in script.** Smokejumper hides their values in the report and the logs, and says at once which one is missing.
- **New: pull requests from forks and Dependabot get your public pages checked.** GitHub gives them no secrets, so the signed-in pages are left out, and the report says so. This was not yet shown on a real fork.
- **New: `init --ci` writes every CI setting with its default,** so you see what you can change.
- **New: your agent can set up the login in CI** when you say "set up CI". It never asks for the password.
- **Fixed: a sign-in that fails says why.** Before, the run waited and ended with "unexpected failure".
- **Fixed: a machine that lacks the system libraries of Chromium gets the right command.** Before, it was told to install the browser again.
- **The AI review is that of 0.8.2,** so there is no new score.

### 0.9.2

- **Fixed: CI tells you when your app crashed during the tests,** with its last lines. The message could be missing when it died just before the job ended, or ran under `npm start`.
- **Fixed: no draft spec for a new page that opens a window on a page you excluded.** One could slip through on a busy computer, or when the window got there by a slow redirect.
- **Fixed: a journey step no longer gives up early on a slow computer.** It could fail within a second with "Timeout 5000ms exceeded", while it waited for a button to be free.
- **The AI review is that of 0.8.2,** so there is no new score.

### 0.9.1

- **New: a CI page on the site.** It shows [how to set up GitHub Actions](https://abhijitbansal.github.io/smokejumper/ci.html) by asking your coding agent, or by hand.
- **Fixed: the accessibility check no longer gives up after 15 seconds.** A very large page could need longer in CI, and the job ended as incomplete. It now has up to 10 minutes.
- **Fixed: "set up CI" loads the skill.** Before, an agent could miss it. The skill also says what to do when a job did not check everything.
- **The AI review is that of 0.8.2,** so there is no new score.

### 0.9.0

- **This can turn a green job red:** the GitHub Action now crawls a project that has no approved spec. Before, such a job tested nothing and passed. To only report, set `ci.gate: false`.
- **Update the package in your project together with the Action.** With an older one the job stops and says so.
- **New: all CI settings stand in the config,** in the `ci` block: specs, a crawl or both, fail or only report, and how your app starts.
- **New: `smokejumper ci`** runs the same job on your computer, and `ci --print` shows what it will do.
- **New: `init --ci` writes both files,** report only at first; for a config you have it prints the lines to add. It also sets up a site of plain HTML files.
- **New: one secret, `SMOKEJUMPER_API_KEY`, for any AI provider.** AI stays off in CI until you write `ci.ai: on`. It works on approved specs, not in a crawl; the comment estimates the cost.
- **Changed: one comment with a part for the specs and one for the crawl,** when a job runs both.
- **Changed: an old workflow keeps working, but** `start-command` runs in the folder of the config, its address must be free, and `wait-timeout` takes 1 to 3600 seconds.
- **Changed: the app that the job starts gets no GitHub token and no model key.** If your app needs the key itself, give it a second variable with another name.
- **Fixed: text that moves into view as you scroll** is no longer called clipped far down a long page, or on a slow machine such as a CI runner.
- **Fixed: notes about missing response headers** no longer come and go between two runs on a slow machine.
- **The AI review is that of 0.8.2,** so there is no new score. In CI it was tried with a self-hosted model, not yet with a paid provider.

### 0.8.2

- **Changed: the AI review of a public site leaves your spec files alone,** unless you ask for a refresh. Before, it could rewrite draft specs and only told you.
- **Changed: your agent no longer runs `skills install` with `--global` or `--force`.** It gives you the command.
- **Fixed: a journey right after a page that did not load** starts in an empty tab.
- **The checks and the review are those of 0.8.1,** so there is no new score.

### 0.8.1

- **The thorough AI review takes fewer tokens in Claude Code,** 45 percent fewer on three sites, with the agent `smokejumper-reader` (plugin or `skills install`). Without it nothing is saved.
- **Score: 82.8 and 76.7 of 100, no better than 0.8.0,** which got 84.5 and 79.4 in the same sitting. Expect less on your site: [sites and method](https://abhijitbansal.github.io/smokejumper/#tested).
- **The score is of a build before the last changes.** It lost points for long reports and for cards without a fix. Both are better since then, but have no score of their own.
- **It finds more, and the report is longer.** Your strongest model now reads the texts too. Of its findings 45 of 100 are useful, as before, but there are about 1,130 in place of 860.
- **On four sites it had never seen,** 4 of 8 "Must fix" rows were real and 3 were false: text hidden on purpose was called cut off. That is fixed. About 4 of 10 AI findings were real.
- **New: every card above low says what to do,** also when the fault was found in a picture.
- **Changed: small faults share a line.** Low findings about layout, looks and consistency stand in one line for each kind, each with its own picture. Typos of several pages make one card.
- **Fixed: "not signed in" no longer fails a run** after an earlier journey signed in, or because a page sent something by itself. A 401 is shown again when the page breaks on it.
- **Fixed: journeys** no longer start while the browser is still being cleared, and a step that finds two fields says how to write which one you mean.
- **Fixed: what earlier reviews reported** is found again after more than 20 runs that nobody reviewed.
- **Fixed: `report --zip`** also takes out the folder of a project outside your home folder.
- **Changed: `(nth 2)` at the end of `expect`** now fails the spec. Before, it was read as words.

### 0.8.0

- **Score: 83.1 and 80.8 of 100 (two reviewers),** 74.7 and 72.1 for 0.7.0. We tuned on these sites, so expect less: [sites and method](https://abhijitbansal.github.io/smokejumper/#tested).
- **By the rules of 0.7.0 it is 81.3 and 78.9,** before 72.5 and 70.4. The score is for a thorough AI review, and part of the gain is a stronger model for the pictures.
- **It names 89 of 100 known problems,** 72 before, and more that is small: 47 of 100 AI findings are useful, 63 before. The small ones now share a line.
- **On four sites it had never seen,** about 9 of 10 "Must fix" rows and 4 of 10 AI findings were real. No "Must fix" row was false. A fifth site refused the browser.
- **New: one list says what to fix first.** It mixes the problems of the checks with what the AI review saw, by what a visitor loses, each with a picture where there is one.
- **New: see what an AI review costs before it starts,** in tokens, and choose. The thorough level costs more than in 0.7.0. The economy level finds fewer faults and has no score.
- **New: less is read twice.** A picture job that shows nothing new keeps its earlier answer, and `review --skip-unchanged` leaves out pages that did not change.
- **New: `(nth 2)` in a step,** as in `Click "Start" (nth 2)`, says which of several equal buttons or fields you mean.
- **Fixed: less noise.** No missing-header advice where nothing needs protection, and nothing about a box the visitor can close or a sign-in check that answers "not signed in".
- **Fixed: pictures** wait until fade-ins have ended, and no longer miss an image or a part that the browser draws late.
- **Fixed: journeys** go on after a link opens another site in a new tab. `report --zip` no longer names the folders of your machine.
- **Changed: each later journey of a spec starts clean,** with empty cookies and storage and your saved sign-in. Join a journey that relied on an earlier one with it.

### 0.7.0

- **Score: 74.3 of 100, 72.5 for 0.6.0 in the same sitting:** no proven gain. We tuned on these sites, so expect less: [sites and method](https://abhijitbansal.github.io/smokejumper/#tested).
- **It finds more, and more that is small.** It named 72 of 100 known problems, 56 before. Of its AI suggestions 57 of 100 are useful, 68 before, and the first item is less often the right one.
- **On five sites it had never seen,** 5 to 7 of 342 rows were false. Half of the AI suggestions were real, and most "Must fix" rows were real for one reviewer and trivial for the other.
- **New: the report starts with causes.** Problems on most pages, or caused by your server, stand together with who can likely fix them. Beside the verdict you see how much was really checked.
- **New: checks on your pull requests.** `smokejumper init --ci` writes the GitHub workflow for the new [Action](docs/action.md). A `ci` block in the config says what runs; AI is off by default.
- **New: four more checks, all advice:** `content` (text such as `undefined`), `page-basics`, `outside-links` and `keyboard`. Switch off any check with `checks.<check>.enabled: false`.
- **New: tell the AI review what matters to you,** in plain words (`review.instructions`). The report says if each wish holds. The review also gives ideas to make a page easier.
- **New: dark mode and expected redirects.** `colorSchemes: [light, dark]` checks dark mode too, on two screens. `redirectsTo` in a spec says where a page should send a visitor.
- **Fixed: false failures** from a lost connection, from a link that answers "too many requests" and, mostly, from a page that turns automated visits away (405) or asks for data on a timer.
- **Fixed: the AI summary** can no longer name a page that is not there. A failing problem it leaves out is listed beside it.
- **Changed: a run asks more.** On a public app the linked addresses of other sites (100 at most) are asked, with no cookies, and the Tab key is pressed through each page, which takes a little longer.
- **Changed: a review answer** that leaves a finding out must say that it is wrong or a repeat. The old form is refused.

### 0.6.0

- **Score: 71 of 100, no better than 0.5.0,** which got 72 in the same sitting. We tuned on these nine sites, so expect less: [sites and method](https://abhijitbansal.github.io/smokejumper/#tested).
- **It finds fewer of the known problems there:** 57 of 100, 65 before. The AI review makes fewer suggestions, and more of them are useful: 67 of 100, 60 before.
- **On four sites it had never seen,** 11 or 12 of 18 "Must fix" rows and 45 of 100 AI suggestions were real; 4 rows were false. A fifth site refused the browser and was wrongly called broken.
- **New: a summary on top of the report.** After an AI review your agent writes what was found and what to do first. It can leave out or overstate a problem, so read the list too.
- **New: see what a suggestion is about.** It shows its screenshot, with a box round the text when the tool is sure of the place.
- **New:** each screenshot on the Routes tab names its screen width, counts are links to the findings, and one button opens the file to send.
- **Fixed: one fault, one row.** A browser message that repeats on every page is one problem with its pages, and five or more dead links on the same page are one card.
- **Fixed: false failures** from a report-only security policy, from another site's script or stylesheet that fails once and then loads, and from a row of cards that moves sideways while you scroll.
- **Fixed: runs that hang.** A page that cannot be closed no longer holds the whole run, and a page that answers with nothing no longer waits 10 s.
- **New: check a review before it is saved.** `smokejumper review --ingest <file> --check` writes nothing and shows findings that may be one problem.
- **New: hide a cookie notice.** `capture.hide` in the config leaves boxes out of the full-page pictures. The checks still see them.
- **Changed:** the AI review sees more of a long page on wide screens (12,000 px, 7,000 before) and holds as many pages as `--max-pages` says, the start page among them.

### 0.5.0

- **Better than 0.4.0 on the same nine public sites:** "Must fix" went from 49 problems, about half of them false, to 15 with none false. The whole list went from 2,940 to 805.
- **Score: 71 of 100 on those nine sites,** 64 when a repeated fault counts once. We tuned on them, so expect less: [sites and method](https://abhijitbansal.github.io/smokejumper/#tested).
- **On five sites it had never seen,** 36 of 85 "Must fix" rows were real, 47 trivial and 2 false. 28 of the 36 were one fault, listed once per page and message.
- **Fixed: fewer false alarms.** One wide element is one problem. A picture is "too large" only when 100 KB can be saved, and missing security headers count only where there is something to protect.
- **Fixed: what other sites refuse.** A site that refuses the crawler reads "not checked", not broken. A file another site refuses, or a 401 with no sign-in, no longer fails a run.
- **New: apps behind `#/`.** A crawl visits pages such as `/#/products`, and spends its page limit on one spelling and one language of each page.
- **New: layout tips and a visual pass.** The report names a box that covers text or a button. Your agent looks at pictures of the whole page, and one fault on several pages is one finding.
- **New: clearer cards, worst first.** "Fix these first" starts with what breaks for a visitor and names the element. Accessibility cards say what to change, such as a colour that can be read.
- **Changed: safer crawls.** A crawl skips links that act, such as `add-to-cart`, and obeys the `robots.txt` of a site that is not your base URL (`--ignore-robots` turns that off).
- **Fixed: user journeys.** A click that opens a new tab is followed, `Click "Save"` presses the button and not a heading, and `URL contains /page` also holds on `/page.html`.
- **Changed:** problems that one change would fix are one row. What you ignored stays ignored; save an `everywhere` entry again before the next release.
- **Changed: slow pages.** A page over 10 s is loaded again, and fails only when slow both times. Full-page pictures scroll first, which adds about 2.5 seconds to a long page.

### 0.4.0

- **New: compare runs** with charts (`smokejumper compare`, `smokejumper history`), and one file to send with screenshots and logs (`report --zip` packs a run).
- **Changed:** the config is a YAML file, `smokejumper.config.yaml`. An old `.ts` one stops the command: run `smokejumper init` and copy your settings over.
- **New: ignore and exclude.** An Ignore button on each finding writes the command that hides it; under `smokejumper report --live` one click saves it. `exclude` in the config leaves pages out.
- **New:** the report shows how a run was set up, every setting with its default, and `init` writes them all, commented out and explained.
- **New:** a layout problem shows a picture with a box round the element, a failed request says why, and every run checks its own numbers for anything odd, with no AI.
- **New:** commands end with what to do next, and Claude Code gets six commands, such as `/smokejumper-qa`.
- **Changed: screen sizes.** Pages are checked as phone, tablet, 16-inch Windows laptop and 16-inch MacBook Pro. 1440 px is no longer a default; set your own list with `viewports`.
- **Changed:** accessibility problems are "Should fix" and no longer fail a run. Set `checks.a11y.gate` to `true` to bring that back. A request that the browser cancelled no longer counts as failed.
- **Changed:** run ids hold your user name, not your computer's, and the report names your uncommitted files. Look before you send one.
- **Changed:** in a subfolder, a command uses the project's config and runs folder. `init` prints next steps on stderr.
- **Fixed:** filter the findings by a page and each card shows that page, not the first one it was seen on. After a plain `plan`, `latest` no longer names a folder with no report.
- **Fixed:** installs. `npx smokejumper init` works with nothing installed, strict peer checks pass, and `skills install` updates an unedited skill that `npx skills add` had copied.

### 0.3.0

- **New:** a redesigned report, crawls with a saved sign-in (`--auth`), a run log (`logs`), `--tag`, and spec edits you accept.
- **Fixed:** a page that polls evenly could be reported as a duplicate request because your computer was busy.
- **Changed:** a page load or a request over 10 s now fails the run (over 5 s warns).
- **Changed:** a run that signs in or sends your headers never requests a logout or delete path.
- **Changed:** the verdict line says `fail the run`, not `gating`. Update a script that matched it, or `pages`.
- **Changed:** run ids now hold your computer's name; `runIdHost: false` leaves it out.

### 0.2.0

- **New:** a tabbed report, `perf` and `security` checks, `analyze`, `auth from-chrome`, `skills install`, specs in one YAML file.
- **Fixed:** a page that stopped answering could hang a check or read as clean. It is now reported.
- **Fixed:** `review` could write or read outside a downloaded run folder through a link.
- **Changed:** every `.yaml` and `.yml` file in your specs folder is read as specs.

### 0.1.0

- First release: crawl or spec-run a web app, code checks that decide pass or fail, a baseline, and an AI review that never does.

## Docs
- [docs/guide.md](docs/guide.md): the whole tool on one page; [docs/quickstart.md](docs/quickstart.md): the walkthrough; [docs/specs.md](docs/specs.md): the spec format and approval.
- [docs/cli.md](docs/cli.md): every command, flag and environment variable; [docs/impact.md](docs/impact.md): how a diff maps to specs; [docs/action.md](docs/action.md): the GitHub Action.
- [docs/config.md](docs/config.md): every config key, sign-in states (`auth`); [docs/checks.md](docs/checks.md): each check, its gating, false-positive rules and limits.
- [docs/report-schema.md](docs/report-schema.md): the `report.json` schema; [docs/ai.md](docs/ai.md): flows, the judge and budget; [docs/review.md](docs/review.md): AI review.
- [docs/README.md](docs/README.md): index of every doc; [CONTRIBUTING.md](CONTRIBUTING.md): building, testing and the fixture eval; [SECURITY.md](SECURITY.md): reporting a vulnerability.
## License
Apache-2.0. See [LICENSE](LICENSE).

[site]: https://abhijitbansal.github.io/smokejumper/
