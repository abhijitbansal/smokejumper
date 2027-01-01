# smokejumper

## 0.10.0

### Minor Changes

- 0292ef4: An app with a login is checked signed in by `smokejumper ci`, with the login in GitHub secrets.
  
  - **Changed: a run that used a sign-in of the config is not uploaded by the GitHub Action,** unless the repository is private or the new input `upload-signed-in` is `'true'`. Its screenshots show the account, and other GitHub users can download the artifact of a public repository. The page of the job and the comment are written all the same, and can quote a page behind the login.
  - **New: `auth.<name>.env` names the variables that a sign-in script reads.** Their values are masked in the report, the saved page text, the logs and the comment. One that is not set ends the command with exit 2 and its name. Before, the script waited for half a minute and the run ended with "unexpected failure".
  - **New: a pull request without secrets (a fork, Dependabot) gets its public pages checked.** What needs the sign-in is left out, and the report says so. This needs the `env` line in the config.
  - **New: `init --ci` writes every `ci` setting with its default,** the inputs of the Action that the config does not know, and the lines that pass the login to the Action. For a config that has no `ci` block it prints the whole block to add, and for a workflow that is there the lines of the login.
  - **New in the docs and the skill:** how to set up CI for an app with a login, and on which runners the Action was tested.
  - **Changed: a sign-in script that fails is named,** with the first line of its error and the page where the browser stood. A crawl that is sent to the login page says which `crawl.auth` to set.
  - **Changed: with `ci.test: both` a run is no longer compared with the other run of its job,** and a `cache.dir` that holds the runs or a saved sign-in ends a job on GitHub with exit 2.
  - **Fixed: a runner without the system libraries of Chromium is told how to install them.** Before, it was told to install the browser, which was there.

## 0.9.2

### Patch Changes

- 33637c2: - `smokejumper ci` tells of an app that was gone before the job stopped it, with the last lines it printed. The message was lost when the app died just before the stop, when a command such as `npm start` was still ending after it, and when the app ended with exit code 0. When only the command in `ci.app.start` failed and the app stayed, it says that instead of "the app ended" (#37).
- 7eb0082: - A new page that opens a window on an excluded page gets no draft spec, also when the browser tells of the window only after the page was read, or when the window gets there through a slow redirect of the server. A window that a script sends on later can still be missed. As before, a redirect of the server can request the excluded page once (#36).
- A step of a journey that waits for a button, a link or a box to be enabled or uncovered now has its whole time limit. On a slow computer one late answer of the page ended the wait after half a second or more, with an error that named the whole limit, and the journey failed (D699).

## 0.9.1

### Patch Changes

- a886653: - The accessibility check no longer gives up after 15 seconds. On a slow machine such as a CI runner a page of thousands of elements can take longer, and the run then ended with exit code 3, which fails a job whose gate is on. The check is now bounded like every other one: as long as the page answers, it is waited for, 10 minutes at most (D691).
  - The skill is loaded when a user asks an agent to set up CI: its description did not name CI. Its CI guide says what to do about a job that ends with 3.
  - The site has a CI page: how to set up GitHub Actions with the skill and without it.

## 0.9.0

### Minor Changes

- 736cd93: **What can turn red:** a job of the Action in a repository with no approved spec crawls the app now. Before, it had nothing that could fail and passed untested. Set `ci.gate: false` to only report. Update Smokejumper in your project together with the Action: the new Action stops with exit code 2 when it finds an older one.
  
  - **New: `smokejumper ci` runs the whole CI job from the config,** on GitHub and on your computer: it starts your app or serves a folder of HTML files, runs the specs, a crawl or both, and stops the app. `ci --print` shows every setting and where it comes from.
  - **New in the `ci` block:** `test`, `gate` and `app` (`start`, `serve`, `url`, `waitSeconds`), so the workflow stays the same when your settings change.
  - **New: CI for a site of plain HTML files.** With no `package.json` the Action brings its own Smokejumper, and nothing is added to your files.
  - **New: one secret for any AI provider.** `SMOKEJUMPER_API_KEY` serves the provider that `model` names. AI stays off until `ci.ai: on`. It was tried in CI with a self-hosted model, not yet with a paid provider.
  - **New: `init --ci` fills in the `ci` block of a new config,** report only at first, and `--on push` is for a repository without pull requests.
  - **Changed: `init --ci` writes how the app starts into the config,** no longer into the workflow. A workflow you have keeps working: the inputs `start-command`, `base-url`, `mode` and `judge` win over the config. The differences: `start-command` runs in the folder of the config and its address must be free, a start command that fails ends the job at once, and `wait-timeout` takes 1 to 3600 seconds.
  - **Changed: the app that the job starts gets no GitHub token and no model key.** If your app needs the key itself, give it a second variable with another name.
  - **Changed: the comment has a part for the specs and one for the crawl** when a job runs both. `comment --report` can be given twice.

### Patch Changes

- 4476572: Text that comes into view as the page is scrolled is no longer called clipped when another such box stands far above it on a long page, or when a slow machine, such as a CI runner, draws the page only a few times a second.
- 042a346: A heavy page on a slow machine, such as a CI runner, now gets 12 seconds instead of 5 to answer the security check, so notes about missing response headers no longer come and go between two runs of the same site.

## 0.8.2

### Patch Changes

- - Changed: the AI review of a public site no longer changes a draft spec, unless you ask for it yourself. A public site gets no question first, so there was no yes; before, the skill only told you. A site that is not public works as before: the question names the drafts, and "no spec changes" keeps them as they are.
  - Changed: the agent no longer adds `--global` or `--force` to `skills install`. It gives you the command to run.
  - Fixed: a journey that starts right after a page that did not load begins in an empty tab.

## 0.8.1

### Patch Changes

- b6d2246: - Fixed: a journey no longer starts while the browser is still being cleared; the report says why it did not run.
  - Fixed: the normal answer to a visitor who is not signed in (401) no longer fails the run after an earlier journey signed in, or because the first page of a journey posted something by itself, such as telemetry.
  - Fixed: an error in the script of another site, such as an advertising tag, no longer brings that 401 back as advice.
  - Fixed: a `Fill`, `Select`, `Check` or `Uncheck` step that finds two fields says how to write which one you mean, with `(nth 2)`.
  - Fixed: a step such as `Click "Raise" (nth degree)` no longer makes the spec invalid.
  - Changed: `(nth 2)` at the end of `expect`, and a number over 9999, now fail the spec. Before, they were read as words of it.
  - Fixed: a form that a frame of the page sends no longer fails a later link to that site.
  - Fixed: no warning about session storage after a journey whose page never loaded.
- 151bd05: - Changed: a thorough AI review costs less in Claude Code with the agent `smokejumper-reader`, which `skills install` writes and the plugin brings. Helpers on your strongest model read the pages, two each, and look at the pictures and the text of a page together; your own agent only joins what they found. On three sites this took 45 percent fewer tokens than the thorough review of 0.8.0, and it named as many of the listed problems (111, and 108 before). With general helpers in place of that agent it takes about as many tokens as before. An agent that cannot start helpers reads the files itself, one after the other.
  - Changed: the estimate that `review` prints counts with these readers. Economy takes more tokens than thorough with the agent `smokejumper-reader`, nearly all on the small model, so it saves money and not tokens.
  - Changed: small faults of one kind, such as misspelled words on several pages, make one card of the report that lists each with its page.
  - Changed: `review --ingest --check` names the model that each answer file says it is from.
  - Fixed: attaching a review with the answer of a picture job or `answer.json` left out now says so, with the pages nobody looked at. It was said for the page jobs of an economy review only.
  - Changed: the agent file `smokejumper-reader` has new words, for both levels. `skills install` updates it unless you edited it.
  - Fixed: what earlier reviews reported is found again after more than 20 runs that nobody reviewed. Before, those findings and the unchanged pages were forgotten without a word.
  - Fixed: a review at the economy level counts its pages as read in whatever order the answer files are given.
  - Fixed: picture answers older than 90 days are deleted when a pack is written too, and an answer is used again only for the very pictures it was given.
  - Fixed: `review --fresh` no longer offers `--skip-unchanged`, which it refuses, and the line "packed 1 of 2 routes" counts the pages that `--skip-unchanged` left out.
- b62276e: - Changed: low findings about layout, looks and consistency share one line for each kind, with every page and every word kept. A thorough review still has more cards than in 0.8.0, because it finds more: 718 in 22 reviews of nine sites, 566 before. The agent sorts only the others. In the report each point of such a line has its own pictures.
  - Changed: a card of an AI review that matters says what to do, also when the fault was found in a picture. Your agent writes it while it joins the answers (`fixes` in `answer.json`), and `review --ingest --check` names the cards that still have none.
- 9479f50: - Fixed: findings about missing security headers are no longer left out for a site whose form posts to another of its own hosts, for a sign-in that asks for the email first, or because of a cookie with a name such as `lang_session`.
  - Fixed: text that is hidden on purpose is no longer called cut off, which failed the run: a skip link that shows only with the keyboard, and the word behind an icon.
  - Fixed: a 401 is reported again when the page shows only an error message with nothing to click, or breaks on the answer.
  - Fixed: your own script bundle on another domain is no longer listed last when it answers with an error status and the page stays blank without it.
  - Fixed: "Unauthorized domain" is no longer explained as a visitor who is not signed in.
  - Fixed: the line "Advice, which fails nothing" no longer counts what the list above it already shows, and two fixes with the same title say which page or element each is.
  - New: a warning for an `impact.ignore` entry that starts with `!(`, which ignores nearly every file.
  - Fixed: `report --zip` also takes out the path of a project outside your home folder and of the repository around it, and no longer rewrites routes such as `/home/node`.
  - Fixed: a command whose output goes into `head` or another program that stops reading ends quietly, with its own exit code.

## 0.8.0

### Minor Changes

- 378b833: - Scored on the same nine public sites as 0.7.0, in one blind sitting of two reviewers: 83.1 and 80.8 of 100, and 74.7 and 72.1 for 0.7.0. A test over the sites shows a gain (p = 0.004). By the older rules, which 0.7.0 was published with, it is 81.3 and 78.9, and 72.5 and 70.4. The rules were changed during this release, before this scoring. When a repeated fault counts as trivial, it is 76.4 and 74.2, and 67.8 and 65.5. These are the sites the tool was tuned on, so the score flatters it.
  - The score is that of the thorough level of the AI review. Part of the gain comes from a stronger model that reads the pictures, and not from the code. The economy level has no official score.
  - It names 89 of 100 problems that reviewers had listed beforehand, 72 before. It also says more that is small: with every small finding counted by itself, 47 of 100 findings of the AI review are useful, 63 before. Setting up the AI review still earns about 1 of 10 points. Of 63 journeys 55 passed on the first run, 62 of 64 before.
  - On four sites it had never seen, 91 and 88 of 100 rows that fail a run were real and none was false. Of the findings of the AI review 36 and 40 of 100 were real, one was false, and the rest were true but trivial. Of 24 journeys 22 passed. A fifth site refused the browser and has no result.
  - New: "Fix these first" is one list. It holds the problems of the checks and what the AI review saw, in the order of what a visitor loses, with a picture of the marked element. `summary.md`, the pull request comment and the terminal use the same order.
  - Changed: there is less to read before the first fix. Small polish, problems that cost a visitor nothing, the setup of the run, the counts and the warnings are closed lines. Warnings that say the same of several pages are one line.
  - Changed: the advice for a console error and for content that is too wide is read from the error and the element, and boxes that push a page to the same width are one card.
  - Fixed: a blocked script of another site, such as an analytics tag, no longer stands first in the list.
  - Fixed: a run where a journey of a draft spec failed no longer says "Passed" above that sentence.
  - Fixed: fewer trivial findings. Missing security headers are reported only where a password, personal data, a form that sends or a session is at stake; a button that only opens another site with hidden data does not count. A box the visitor can close is not `covered`. The 401 a signed-out visitor gets from "who am I" and the browser refusing an embedded widget a permission are not reported.
  - Fixed: the full-page picture and its slices wait for fade-ins and slide-ins that scrolling starts, and show the parts that the browser draws only when they are scrolled to.
  - Fixed: the slices of a page show what its full picture shows. Before, one slice could miss an image that was there.
  - New: a step can say which of several it means: `Click "Start" (nth 2)`. It works for `Click`, `Fill`, `Select`, `Check` and `Uncheck`.
  - Fixed: a journey goes on after a link opens another site in a new tab. The tab is closed, and a warning says that page was not checked.
  - Fixed: a journey stopped by a name that stands twice says so, instead of saying that it needs a model. Twin links with the same `onclick` count as one link.
  - Changed: each later journey of a spec starts clean, with empty cookies and storage and with the saved sign-in put back. A journey that relied on an earlier one must be joined with it.
  - New: `review` says what an AI review will cost before anything is read: pictures, jobs and tokens for the thorough and the economy level. The skill shows it and asks which one you want.
  - New: `review --level economy`. A small model reads the pages and the pictures, and your own model only joins the answers. It finds fewer faults, and the report says which level it was.
  - Changed: at the thorough level the skill gives the pictures to your strongest model that reads images. It finds many more small faults and costs more.
  - Changed: the skill never takes another model in silence. When a model is not there, it says so and asks.
  - New: `review` does not have a picture job read again when it shows exactly what a job of an earlier run showed. The earlier answer is used, and the pack, the terminal and the report say by which model and from which run. `--fresh` has every job read; `--model <name>` uses the answers of one model only.
  - New: picture answers are used for up to 90 days. They are in `.smokejumper/runs/.review-answers/`, never for a run that was signed in.
  - New: `review --skip-unchanged` leaves out pages that look and read exactly as an earlier review read them, and keeps what was reported on them. Pages behind `--max-pages` take their place.
  - New: `review --max-pictures <n>` makes smaller picture jobs, for an agent that takes only so many pictures at once.
  - New: `skills install` and the plugin bring `smokejumper-reader`, a small helper agent for Claude Code that can only read and write files. It is used at the economy level.
  - Changed: the review of a crawl also knows what earlier reviews reported, so it is not reported twice. Before, only the review of a spec run did. It also holds for a page that redirects and for the page a journey ended on.
  - New: the picture taken after a journey says which page it shows.
  - New: the AI review puts findings that only look less tidy into one line for each kind, such as "4 small layout points". Each keeps its page, its words and its picture.
  - Changed: `review --ingest --check` says how many findings of severity `low` wait to be sorted. An answer without the sort is still taken.
  - New: the AI summary can name a fault that an earlier review reported and that is still open, and says so.
  - Changed: the picture jobs ask about bars above the main heading, tops that start at different lines, buttons that are only an icon and cards that share a title. They give full paths, and the whole page first where it can be read.
  - Changed: a code finding that several routes have is written once in the review pack, with its routes. A group with a critical and a high finding is named critical.
  - Changed: `review --check` says `may be one problem` only where one fix would settle both, and names findings without a box in one line (`--verbose` says why).
  - Fixed: `same` keeps what every joined finding says, shortened when it does not fit, and says which were shortened.
  - New: `leaveOut` can say that a finding repeats a known one of an earlier run: `"of": { "route", "title" }`.
  - Fixed: a usability idea is dropped as a repeat only when it asks for what a finding asks for.
  - Changed: `review` and `plan` say what to write instead when they refuse an answer.
  - Changed: `plan --pack` and `plan --refresh` take pictures at the widest and the narrowest width of `viewports` (`<n>.png`, `<n>-narrow.png`) instead of 1440 px.
  - Fixed: `analyze` no longer flags a page that is lighter than the others, and compares the time of a call without the set-up of its connection. Its pack lists what the code checks already said about requests and loading.
  - Changed: every command ends with at most one `next:` line, and every printed command starts the way you started the tool.
  - Fixed: `report --zip` no longer holds the folder of your machine, in the report, its pages and the logs inside the file to send too: the run folder is written as `.` and your home folder as `~`.
  - Fixed: in `impact.ignore`, `impact.global` and the `sources` of a spec, an entry that starts with `!` takes back what the entries before it matched. A route folder such as `(shop)` is found beside a pattern group.
  - New, optional keys of `report.json`: `endedOn` on a page result of journeys, `cause` on a journey step, `ambiguous` in the counts of the journeys, `known` on a summary bullet, `small` on a finding of the review, `review.storedAnswers`, `review.level`, and `review.coverage.read` and `unchanged`. `schemaVersion` stays 1.

## 0.7.0

### Minor Changes

- Scored on the same nine public sites as 0.6.0, in one blind sitting of two reviewers: 74.3 of 100, and 72.5 for 0.6.0; 67.6 and 65.7 when a repeated fault counts once. A test over the sites shows no difference (p = 0.15). These are the sites the tool was tuned on, so the score flatters it. The target of 80 is not reached.
- It names more of the problems that reviewers had listed beforehand: 72 of 100, 56 before. The AI review also makes more suggestions, about 620 where it made 415, and fewer of them are useful: 57 of 100, 68 before. The first item of a report is less often the right one. Setting up the AI review still earns 0 of 10 points.
- On five sites it had never seen, 5 and 7 of 342 rows were false. Of 16 rows that fail a run one reviewer called 2 real and the other 11: nine are one fault, icons asked for more than once. Of the findings of the AI review half were real, and most of the rest were true but trivial. Of 30 journeys 25 passed; four were skipped and one failed, none for a clear fault of the site.
- Fixed: a page that asks for the same data on a timer while it is busy is no longer reported as sending duplicate requests (rare cases remain on a page that is busy most of the time).
- New: the report, the pull request comment and the npm page link the guide and the source.
- New: the report starts with causes. Problems on most pages, or caused by your server, are grouped as "Site-wide and platform" with the likely owner and the pages.
- New: beside the verdict, the report, `summary.md` and the terminal say how strong the gate was: pages checked, approved specs, journeys, judge, draft failures.
- New: a missing header finding shows the headers your page did send, never a cookie or sign-in value.
- Changed: "Fix these first" no longer repeats a site-wide problem; on a phone the Overview drops the line of route and check counts.
- New: every check can be switched off with `checks.<check>.enabled: false`; the report says which were off.
- New check `content`, for text that is visibly wrong: `undefined`, `NaN`, `[object Object]`, unfilled `{{marks}}`, lorem ipsum, translation keys, and loaders that never stop. It advises and never fails a run.
- New check `page-basics`: missing or repeated titles, missing description, language, icon and link preview. It advises and never fails a run.
- Fixed: the JUnit file no longer lists a passing test for a check that was switched off.
- New: a spec can say where its page should redirect (`redirectsTo`, per sign-in if needed). An expected redirect passes, a wrong one fails, and every redirect is named in the report.
- New: `colorSchemes: [light, dark]` checks pages in dark mode too; a fault seen only in dark says so (#16).
- Fixed: a link that answers 429 (too many requests) is listed as not checked and no longer fails a run.
- Fixed: a page that turns automated visits away with 405 reads "not checked" instead of failing, when robots.txt closes it or a plain request for it succeeds.
- New: the AI review keeps small findings. It leaves one out only when it is wrong, with what was checked, or repeats another.
- New: the picture review reports large blank areas and asks about header rows on phones, controls that look disabled and repeated button labels.
- New: the AI summary can no longer name a page that is not there, and a failing problem it does not mention is listed beside it.
- New: `review --ingest` says which pages were too long to be pictured to the end.
- Fixed: `review --check` says what would give a finding its box, and suggests fewer wrong duplicates.
- Fixed: a list of repeated code findings names the elements it covers, not two examples.
- Fixed: `analyze` no longer reports a redirect as a repeated call, and says a fact of several pages once.
- Changed: `leaveOut` in `answer.json` needs a `kind`; the old form with `why` is refused.
- Changed: an AI summary that names an unknown page, or miscounts bugs or defects, is refused.
- Changed: in dark mode the AI review reads the light pictures, and the dark ones only for pages checked in dark alone.
- New: `smokejumper init --ci` writes the GitHub workflow that checks your pull requests.
- New: a `ci` block in the config says what CI runs: which checks, only what changed or everything, AI off (default) or on.
- New: a CI run says what it left out, and a pull request from a fork is not failed for having no model key.
- New: the GitHub Action is ready to use.
- New: your coding agent can set CI up for you through the skill.
- Changed: `init` prints one more line that names `--ci`.
- New: tell the AI review and the judge what matters to you, in plain words (`review.instructions` in the config, `review` in a spec). The report shows your words beside each finding that rests on them, and lists every instruction as broken, holds, could not be judged or not checked. It never fails a run.
- New: the AI review can suggest usability ideas, a few concrete changes that would make a page easier. They are not problems and are never counted.
- Changed: every full review now asks your agent for usability ideas.
- New, advisory: smokejumper tells you about dead links to other sites (404, 410, or a domain that no longer exists), with the pages and link texts. It is off for signed-in runs and, unless you set `checks.outside-links.enabled: true`, for apps on your own machine or network.
- New, advisory: a keyboard check finds controls the Tab key cannot reach, controls that show no focus, and places where Tab gets stuck.
- Changed: a run of a public app now asks other sites about its links (one small request for each address, with no cookies or headers of yours). `checks.outside-links.enabled: false` stops it.
- Changed: a page takes a little longer to check, as the Tab key is pressed on its widest screen. `checks.keyboard.enabled: false` stops it.
- Fixed: `baseline` keeps the accepted findings of a check or a color scheme that is switched off, instead of dropping them.
- Fixed: a page or a link whose connection breaks is asked for once more later in the run, before it counts as broken. The run says when it needed that.
- Fixed: `analyze` no longer compares a page that did not load in one of the two runs.
- Fixed: a broken link is no longer hidden behind a link to the same page that answered 429.

## 0.6.0

### Minor Changes

- Scored on the same nine public sites as 0.5.0, in one blind sitting of two reviewers: 71.2 of 100, and 72.0 for 0.5.0; 64.6 and 64.3 when a repeated fault counts once. These are the sites the tool was tuned on, so the score flatters it. The exact sign-flip test over parts 1 to 5 shows no difference (-1.8 points a site, p = 0.227). Beside it: fewer of the listed problems are found (part 2, -2.0 a site, p = 0.031), the AI review adds more value (part 3, +0.5 a site, p = 0.023), and the report is as clear as before (part 4, p = 0.750). Setting up the AI review still earns 0 of 10 points, and without that floor it got worse: 51 and 54 obstacles, 47 before (one of the new ones is only that the scored build still carried the version number 0.5.0). With the listed problems that the sites have fixed since still counted: 70.9 and 71.7. The two builds were crawled on different days.
- On four sites it had never seen, 11 or 12 of 18 rows that fail a run were real (7 or 8 different faults; one was listed five times), 2 trivial, 4 false and up to 1 could not be checked. Of the findings of the AI review 44 and 45 of 100 were real, most others trivial. 10 of 13 journeys passed. One of the four answered two links with 429, so only its crawl was judged. A fifth site answered the browser with 405 and has no result; the tool reported that answer as a failure, so 5 of 19 rows were false with it. They are other sites than those of 0.5.0: the two results are no before and after.
- Known: the summary of the reviewing agent said things the report does not bear out on six or seven of the nine sites, and on three it left out a problem that fails the run.
- A page that cannot be closed after its first load failed no longer holds the whole run: after the read limit the run goes on with the second try and says so in a warning.
- One fault, one row: a browser message that names the page it was written on, such as the one for a stylesheet loaded over http, is one problem with the list of its pages, and no longer a row for each page.
- Five or more dead links on the same page are one card that lists every address.
- A timeline or a row of cards that moves sideways while the page is scrolled is no longer called clipped text.
- A browser message about a report-only security policy is advice and no longer fails a run, because such a policy blocks nothing.
- A script or stylesheet of another site that answers with a server error once, and comes when it is asked for again, is advice and no longer fails a run.
- `smokejumper review --ingest <file> --check` checks the answer of an AI review without writing anything, and shows findings that may be one problem. The reviewing agent can then join them or leave a wrong one out, so one fault is no longer listed once per page or per picture job.
- The pack of the AI review holds as many routes as `--max-pages` says, the start page among them.
- `review` says how many routes, picture jobs and known findings its pack holds, and packs print their command the way you started the tool.
- The review sees more of a long page: slices of a wide page go to 12,000 px (7,000 before), and the page text is cut at 200,000 characters (50,000 before).
- New setting `capture.hide`: CSS selectors of boxes, such as a cookie notice, that the full-page pictures leave out. The checks still see them.
- The picture after a journey waits until the page has settled.
- An incomplete run says why a step needs a model, for example that its sentence is not one of the step forms.
- The analysis pack lists a call that several pages repeat once, with its pages.
- The AI review asks concrete accessibility questions that a rule cannot answer, for example whether the headings alone tell what a page holds.
- A journey step that finds nothing because an advert or a dialog covers the page names that box.
- New advice from the `layout` check: a page whose data calls came back with empty lists and that shows nothing, not even a word that there is nothing.
- The page text of a page that starts a navigation the server answers with nothing (204) is no longer lost, and such a page and a drawing opened by itself no longer wait 10 s.
- The agent that did the AI review writes up to 5 bullets that say what was found and what to do first. They stand on top of the report, in `summary.md` and the pull request comment, and in the terminal, marked as written by AI. Each links to the findings it rests on; a bullet that names a finding that is not there, or counts wrongly, is refused. They never change pass or fail.
- `smokejumper review --ingest <file> --check` also lists the problems of the code checks with their ids, and says when the summary is still missing.
- A suggestion of the AI review shows the screenshot it is about, not only the name of the file. The copy to send holds these pictures too.
- When the AI review names the text a problem is about, the report draws a box round it on the screenshot. The tool measures the place itself, and draws no box when it is not sure.
- On the Routes tab each screenshot has its screen width over it and says in words whether something is to be fixed there. The black boxes with `!375` are gone.
- Counts such as "2 must fix" on a route are links to those findings, and "Did an AI look?" on the Overview links to the Review and Anomalies tabs.
- A button at the top of the report opens the one file to send, and says how large it is and what it holds.
- The report shows the icon, the title and the description of the tested site beside its address.
- A page that polls while it is busy is no longer reported for asking twice.

## 0.5.0

### Minor Changes

- 48af3fd: Fewer false alarms and clearer findings on real sites.
  
  New: a `layout` check points out a box that stays on the screen over text or a button, and content that runs into the block that follows it. It is a tip: it never fails a run.
  
  Fixed:
  
  - The accessibility scan no longer fetches your stylesheets a second time, so a strict content security policy no longer shows as a console error.
  - One wide element that makes a page scroll sideways is reported once, by its cause, and not once for every element inside it or beside it. Nothing inside a fixed bar is blamed.
  - A carousel with next and previous buttons, or one that snaps as you scroll, is no longer reported as clipped text.
  - Low-contrast findings say the measured and the needed contrast.
  - A sideways scroll also names a much wider cause, and says how many elements are alike.
  - One Undo on the live page takes back an ignore entry of this and of the earlier version.
  
  Behaves differently:
  
  - A page over the load limit is loaded a second time, with GET and HEAD requests only and never at a sign-out or delete address. It fails the run only when it is over the limit both times; a slow request of that first load then warns.
  - Accessibility problems that one change would fix (the same colour pair, or the same kind of element) are shown as one row. Entries you ignored before still apply; save an `everywhere` entry again within the next release.
  - Some advisory accessibility findings are now of low severity, and `blob:` and `data:` addresses are no longer listed.
- 46aa362: Crawls and flows on real sites:
  
  - A flow click that opens a new tab is followed: the next steps run in that tab, under the same guards. A step that opens a tab on another site fails, whichever of its tabs that is.
  - A step is matched against the names of controls first, whole before partial, and only then against plain text, so `Click "Save"` presses the Save button, not a heading that says Save. A skipped step says why (how many controls answer to the name, or none).
  - A crawl no longer visits links that act on a plain visit (`add-to-cart`, `delete`, `action=delete` and the like, also written `action[]=delete`); `crawl.excludeQuery` sets the list, as `name` or `name=value`.
  - A crawl of a site that is not your base URL obeys its `robots.txt`; `--ignore-robots` or `crawl.robots` changes that. The terminal says how many pages it left out, and what to do when only the start page is left. A very large or crafted `robots.txt` cannot slow or fill the run. `/about` and `/about/` are checked once when they answer with the same page, and both when they differ.
  - Query values such as `author=` and `keyword=` are no longer hidden in reports; secrets still are, and `pass=`, `pin=`, `sid=`, `csrf=`, `ticket=` and the like are now hidden too.
  
  Reports and drafts:
  
  - The summary counts user journeys by how they ended (`8 user journeys (6 passed, 2 failed)`).
  - In `summary.md`, the Flows line counts a healed flow as passed, as the first line does: `6 passed (1 healed), 0 failed, 0 skipped`.
  - A failed flow of a draft spec shows as skipped, with why, in the JUnit report, not as passed.
  - After `review --ingest`, the judgment counts include your agent's verdicts.
  - A second `plan --ingest` corrects a draft that nobody has changed, instead of skipping it.
- 7b48973: - The review pack and the analysis pack are much shorter on a page with many findings: one line per check and rule with a count and two examples, and a call that is made on every route is listed once. A page text that was cut says so.
  - The analysis pack says how long the server took to answer, now and in the compare run, beside each slow-page flag, and names the compare run's request logs.
  - `review --ingest` and `analyze --ingest` say what they attached, and the hint about spec proposals appears only when the answer updates specs.
  - Full-page screenshots show more: the page is scrolled first, so lazy pictures and content that appears on scroll are in them. At the narrowest and the widest width a long page also gets its first three slices, at a size that stays readable. A page that scrolls inside a box instead of as a whole gets its slices from that box. The scroll adds about 2.5 seconds to each page on a long page, and is left out near the end of the run's time limit.
  - A page that moves to another address while it is pictured keeps no full-page picture and no page text, and a picture is at most 4,000 pixels wide.
  - `review` also writes a visual pass, a second job that looks at the pictures only and asks ten questions about each page on a phone and on a wide screen, nine with one width (`--no-visual` leaves it out). Each of its findings says what a visitor loses. `review --ingest` can be given several answer files and merges them; a finding that repeats an earlier file's or a code check's is left out and named, and what it adds to an earlier file's is kept in that finding's detail. In doubt both stay. With one answer file, two findings with the same title are both kept and the later one is numbered.
  - A new review pack removes the visual answer of the one before it, and the visual pass names its pictures from the run folder, so the file holds no folder name of your machine.
  - When your agent judges a spec's invariants, it now sees the page at the narrowest width of the run as well as the widest, and a rule passes only when it holds in both.
  - The skill no longer treats a site as a test site because its address ends in `.dev`, and it now asks before it reviews a `*.vercel.app`, `*.netlify.app`, `*.pages.dev` or `*.workers.dev` address. It runs the visual pass on its own, and runs more than one browser at a time only when you allow it.
- ee14805: The report page tells you more without a second look.
  
  - A card in "Fix these first" names the element and the amount, such as `button.next, 7 px past the edge at 375 px` or `404 GET /about`, and an accessibility card names its rule in plain words.
  - Findings that read the same are one card with every route on it, so the list no longer repeats itself. The number beside the heading, "Show N more" and the two tables by kind and by route now count problems, as the verdict and the tabs do; a card that stands for more than one says so and links to each. A request that failed for two HTTP methods stays two cards.
  - "Also on N other pages" counts pages, not elements. More elements on the page you are reading are said apart.
  - Layout tips have a title of their own, `Something covers this content` and `Content runs into the next block`, and say what is covered or how far it spills.
  - A page slow on its first load only shows both times, and the Performance tab no longer says that nothing went over the fail limit.
  - The contrast finding is titled `Text is hard to read against its background`. Characters that reorder a line are shown as codes.
  - When an AI reviewed the pages, the Overview shows its three strongest suggestions under the fix list, marked as advisory. Each finding can say what the visitor loses. The low ones are folded under `Small things` at the end of the Review tab.
  - On a phone the Review tab shows each suggestion and verdict as a block of its own, so nothing runs off the edge and titles are no longer cut.
  - A run that passes only because its specs are drafts says what would fail an approved spec. Spec rules a model judged as failed are counted beside the verdict. Neither changes pass or fail.
  
  For readers of `report.json`: `summary.draftFailures` is new and optional.
- Fixes for what public sites showed:

  - A site that refuses the crawler: a page of a crawl that answers 403 or 429 is kept as "refused", no check runs on it, and the crawl stops after three such page loads. The run then exits 3 when nothing else fails it. No Lighthouse run follows a refusal. A crawl that signs in or sends `http` access still reports a 403 as a fault.
  - A crawl visits the pages of apps that route with `#/` or `#!/`, under the same exclude and sign-out rules. A page that moves to `#/login` fails the run as any move to a login page. `plan` drafts no spec for such a page yet and says how many it left out. A run that signs in or sends `http` access follows no redirect into a sign-out address behind a `#`, and a flow step that goes to one is refused. A user or a password in the address that you crawl counts as a sign-in: a 403 is a fault, and logout and delete links are not opened.
  - A crawl spends its page limit once per page: `/x`, `/x/`, `/x.html` and `/x/index.html` with the same answer are one page, and of links that differ only in a language parameter it visits one.
  - What another site refuses to an automated browser no longer fails a run: a script or stylesheet that ends in 403, 429 or a cut connection, a frame that the other site refuses with 403 or 429, and an error that the page of an embedded frame itself writes. A host in `apiOrigins` still does. The finding says why.
  - A 401 to a GET request no longer fails a run that has no sign-in and no `http` access, until a flow sends the app a request that writes (such as a form) or a token. A request that sends a credential in an `authorization` header still fails the run.
  - A parameter named `session` is no longer reported as a secret, and a Google browser key asks you to check its restriction.
  - One box style that makes pages scroll sideways is one row with its count, whatever its colour classes. The hops of a redirect are one request, not a request sent twice.
  - `URL contains /page` also holds on `/page.html` and `/page/index.html`, and a `#part` that you write is compared. The failure shows the whole address, with secrets hidden, and so does what a model is sent.
  - An anomaly can cite the request log of a journey, and the review pack names the picture of the page a journey ended on.

  For readers of `report.json`: `pages[].incomplete` may hold `refused`, the route of a page behind `#/` holds the hash, and an `overflow` finding may have `details.tag`, `details.leftEdge` and `details.oldGroupKey`.
- The report says what to fix, worst first:

  - "Fix these first" starts with what breaks for a visitor: pages that do not load and errors that break them, then dead links and content out of reach, then controls that some people cannot use. Another host that refuses several files is one entry.
  - Each accessibility card says what to change on that element. Low-contrast text gets a colour that is readable; where an opacity, a filter or an animation paints the text, the card says so and names no colour.
  - Problems of one rule on elements that are built alike are one card, with every place on it. "Must fix" and "Should fix" are the same numbers on the page, in `summary.md`, in the pull request comment, in `compare` and in the terminal. What a comparison lists is called findings.
  - When nothing must be fixed, the strongest suggestions of the AI review stand first, still marked as advisory.
  - A passed run says in its first sentence when journeys of a draft failed, and every spec rule that a model judged as failed is named.

  For readers of `report.json`: a contrast finding may have `details.contrast.dimmedBy`.
- What your agent sees and hands back:

  - Pictures of a long page go on to its end, up to 12,000 pixels on a phone and 7,000 on a wide screen, and the pack says where they end. So more spec rules can be judged, and frames that load late are no longer pictured empty.
  - `review --ingest` joins a fault that it finds on several pages under one title, with every page named and nothing left out, and prints counts by severity, joined and already known.
  - An anomaly must say why it happens and what to do. An answer without a cause is refused with a message, unless its pack was written by an earlier version. One that repeats a code check is named.
  - The packs say that spec rules are judged at phone width too, where a page text was cut, and that the start page comes on top of `--max-pages`. In a project that has smokejumper installed, "next:" lines are printed with `--no-install`.
  - `plan --ingest` warns of a `Select` step with no list named when two drop-down lists have that choice.

  For readers of `report.json`: a review finding may have `alsoOn`, and a page pass `slicesEnd`.
- A step of a journey presses its element once:

  - A `Click`, `Check` or `Uncheck` used to press a second time on some pages, so a wizard could skip a step. When something covers the element at the moment of the press, the step fails with `so it was not pressed` and names what covers it. The rare cases that can still go wrong are listed in `docs/ai.md`; when a frame appears over the element in the last moment, the step says that the press may have gone there and is not tried again.
  - After a click or a check that opens a page, a step waits up to 30 seconds for the page and up to 5 more for the rest of it, such as images, so a slow answer no longer fails the step.
  - `Select "2"` chooses the option that says 2, not one whose hidden value is 2. `Select "<option>"` with no list named chooses from the one list on the page that has that option. A missing option is named.
  - A step no longer stops at two links of one name and address because one has a `title` that repeats its text.
  - Behaves differently: a bare `Select All` takes a list with the option "All" before a radio button named "All items". An `Uncheck` of a half-ticked box presses nothing and warns.
- The picture jobs of a review list `alsoOn` among the keys of an answer. Their rules asked for it, and the list above said that unknown keys are rejected.
- Two commands started in the same second no longer lose a run log (`run log is off: EEXIST`): the second one takes another name.
- Journeys and statements on real sites:

  - `plan` keeps the plain part of a page's query, so a page such as `/item?id=1` is tested as it was read, not as a blank page, and it prints each query it keeps. A parameter that acts (`?action=delete`), that holds a credential, or whose name says personal data (`phone`, `email`, `user`, `state` and their like) is left out of the spec with a warning. A short word or number under a name that says nothing is still written, so read `url` before you commit a spec. A page with a recognised credential or an email address in its path gets no spec.
  - More of a path is masked in reports: an email address, a `name=value` pair with a credential name (also percent-encoded), a long token or a code such as `AB3D-9FGH-K2LM` after a word such as `reset`, `invite` or `share` (also `resetpassword`, `/verify/email/<token>`, and in Django, Laravel and django-allauth links), the secret of a Slack, Teams, Discord or Telegram webhook, and a query value that holds an encoded credential. A product or help page keeps its name. A token after another word, such as `/product/<id>`, is left as it is, so read a report before you send it. Baselines and ignore entries keep matching.
  - The plan pack lists each link once, and two addresses of one page make one spec. When `plan --ingest` keeps a spec you accepted, it names the file and how to update it.
  - A site that limits requests (429) now gets advice on what to do.
  - A `Click` step finds a switch, a checkbox or a radio button, and when it cannot choose it says which of the matches can be clicked.
  - A page that is loaded twice is no longer reported for asking for the same data twice.
  - One fault of one component, such as a missing label on every filter, is one card that lists every place; the pull request comment lists ten of them. Fields that only share a utility class stay apart. "Everywhere" says how many entries it writes, and "On this page only" takes every place on that page.
  - When a review judges one of your spec's statements as failed, the summary and the first screen of the report name it.
  - Without an API key, your coding agent judges the page as a new visitor sees it, and on a phone it sees further than the first screen. A statement about what is left after a journey is answered `unsure`: write it as the `expect` of a flow.

- Fewer findings that are true but that nobody acts on:

  - A slow page or request is reported only when it is slow a second time too. A page that looked slow once gets one more load, never one whose address may change something. When that load had to leave out a request that the first one waited for, or that may have asked for the slow one, the first load decides.
  - A picture is called too large only when a right-sized one would save at least 100 KB.
  - A missing `Secure` flag is reported only for cookies that look like a sign-in.
  - Missing security headers are reported only for a site that has something to protect, such as a sign-in (also a page that only links to other sign-ins) or a form that takes input. They are left out only when every page of the run was read and none has any, and the run says so. A crawl also keeps them when it did not read a link to a sign-in page, such as one past the page limit or left out by `exclude`.
  - The invisible focus guards of menus and dialogs are no longer accessibility findings, and a background behind a round button is no longer said to cover it.
  - Errors logged inside another company's embedded frame are no longer reported, nor is unused code in other companies' scripts. An error of such a script that cannot be tied to your page (from a blank frame, or a frame that is gone) is reported and does not fail the run. If your own files come from a CDN on another domain, add it to `apiOrigins` to keep their unused code reported.

- Journeys do more of what a visitor would do:

  - A tab that a click opens late, up to 5 seconds after it, is followed.
  - When several links of one name lead to the same address and nothing tells them apart, the first is clicked. They used to stop the step. Links that a script handles, links to the page itself, and links to delete, remove, cancel or sign out still stop it.
  - `Click "Archive"` no longer turns on a switch or ticks a box named "Archive and delete all" when "Archive" itself is on the page.
  - A checkbox or radio button that a design hides behind its own drawing can be clicked by its name. A box that does not change is a warning, for `Check` and `Uncheck` too, and the expectation of the flow decides; one that asks first or turns partly ticked counts as changed. A step that ticks a box and then does more, such as `check` and then `Order`, stops when the box does not change.
  - A step that has clicked, ticked or pressed a key, chosen an option or gone to an address and then fails is not tried a second way, and the flow is not run again for it, so nothing is sent twice. A filled field may be typed again, and an address that could not be connected to may be tried again.
  - A flow that downloads a file into a new tab no longer ends with `Invalid URL`.
  - When a journey clicks a text and a checkbox or switch holds the same words, it warns and names the box.

- The files your coding agent reads are smaller and easier to answer:

  - The visual pass is one picture job for every two pages, each with its own answer file: `review/visual-<n>.md` in place of `review/visual.md`. Each of the ten questions is answered once per page.
  - `review --ingest` drops a finding only when it is clearly the same as one that another answer file or a code check already has, and says which. In doubt both stay. Two answers with one title on one page used to be refused.
  - The start page is reviewed on top of `--max-pages`. The review pack lists the pictures further down a page, and says why there is nothing to judge.
  - The review of a run of specs lists what the review of an earlier run already reported on the same pages. The new report still shows it, folded and not counted, as not checked again; a reviewer can say that it is gone.
  - The analysis pack is small enough to read in one go, and one-off addresses are no longer reported as new and gone on every run.
  - `analyze` also flags redirects before a page loads, data asked for twice, answers that arrive slowly, hashed files without a cache header, images that fail and a slow server. A page that was slow because of the server has one flag instead of several.
  - The plan pack says how an answer will be read, and `plan --ingest` warns about a click or an expectation that will not work.

- A picture from another site that does not load and leaves a visible gap is now reported. If its host is listed in `apiOrigins`, it fails the run.

### Tested on public sites

Two independent reviewers (Claude models) judged what was reported against screenshots of the pages, without knowing which build a report came from. For the nine sites, earlier reviewers had listed what they saw before any report existed. The scoring rules were set before the reports were read. Sites and method: https://abhijitbansal.github.io/smokejumper/#tested

- Against 0.4.0, the same nine sites, at most 12 pages each: "Must fix" problems went from 49 to 15, and all listed problems from 2,940 to 805. Of the 0.4.0 problems, the reviewers judged 48 and called 23 and 26 of them false. Of the 15, none was false; one reviewer called one of them trivial. Each site was crawled twice; the first crawl of 0.5.0 listed 17, and the two more were trivial. On two of the sites 0.4.0 saw a single page, because it spent its limit on language versions or did not follow `#/` addresses; 0.5.0 saw 12 there.
- The score of 0.5.0 on those nine sites is 71 of 100 (72.0 and 70.1 from the two reviewers), and 64 when a repeated fault counts once (64.7 and 62.9). The faults of these sites were found and fixed during this release, so the score flatters it. A tenth site refused the crawler and has no score. 0.4.0 has no score on all nine.
- The last fixes made the reports clearer (13.1 of 15 points, up from 10.2, better on every site). They did not raise the total beyond chance: 71.7 and 69.7 before them. The AI review may name slightly fewer problems than before them (12.9 of 20 points, 14.5 before); the test cannot tell this from chance.
- User journeys: 61 of 62 passed on the first run. In the other one the shop itself answered with empty lists.
- Five sites that no fix was made for: of 85 "Must fix" rows both reviewers called 36 real, 47 trivial and 2 false. These sites had no lists, so nothing is said about what was missed there. No finding of the AI review was false, and a little under half were worth acting on. 30 of 33 journeys passed on the first run; a full-page advert stopped the other three.
- What still costs the most: one insecure stylesheet became 28 rows, because the browser's message names the page; each dead link is a row of its own; a timeline that moves while you scroll is called clipped text; and the set-up steps of the AI review got no points, for the many small obstacles that agents noted.
- After the scoring, two small things changed: the name of a run log when two commands start together, and the list of answer keys in the picture jobs.

## 0.4.0

### Minor Changes

- d08be6b: - `smokejumper init` writes `smokejumper.config.yaml` with every setting at its default, commented out, with a line that explains it. The file loads with nothing installed: in 0.3 `npx smokejumper init` followed by any command failed with `Cannot find package 'smokejumper'`. `init --print-config` prints the file and writes nothing.
  - **Changed:** the config is a YAML file, `smokejumper.config.yaml` or `.yml`, and loading it runs no code. `smokejumper.config.ts`, `.mts`, `.mjs` and `.js` are no longer read: a command that finds one and no YAML file stops and says that configs are YAML since 0.4.0, and to run `smokejumper init` and copy your settings into the new file (`init` itself writes the new file and warns about the old one). A text value reads the environment as `${NAME}` or `${NAME:-text}`. The package no longer exports `defineConfig` or the type `SmokejumperConfig`. The first line of the new file gives an editor the schema of the settings.
  - A command run in a subfolder finds the config of the project: the working directory first, then the folders above it up to the one that holds `.git`, only through folders and files you own. It prints `config: <path>` before it uses a file from above. **Changed:** a `crawl` started in a subfolder of a project that has a config now uses that config and its runs folder.
  - `init` in a folder below a project that has a config writes nothing and names that config; `init --cwd .` still writes there.
  - Commands end with what you may want to do next: at most three hints on stderr, most with a command to paste, which repeats the flags of what you just ran (`--no-model` too). None with `--json`, `--quiet` or in CI, and `report:` stays the last line. **Changed:** `init` prints its next steps on stderr, not on stdout.
  - `report.html` has a "How this run was set up" block on the Overview: the config file, the screen sizes, and one button that opens every setting with its value, its default when changed and what it does, the flags, the names of the environment variables, the commit, the branch and up to 30 uncommitted files with their status. The values of headers, credentials and keys are never stored. **Changed:** `report.json`, `--json` and the shareable page now name uncommitted files under the folder of the config, and `run.baseURL` no longer keeps a query.
  - `report.html` has a Compare tab: what is new, fixed, failing only now, slower and faster against any of up to 10 earlier runs, the settings that differ, and the history of the group. An arrow shows that the row of tabs goes on when it does not fit. A problem is called fixed only when the later run looked for it; otherwise it is "not checked in this run".
  - Compare says when a run checked less or judged more softly than the earlier run, and names every problem that failed the earlier run and is gone without being fixed (accepted in the baseline, ignored, not looked for), so a PASS that comes from a new `exclude`, a deleted flow step, a removed budget or a path taken out of `loginPaths` is not read as a fix. It shows the lines that changed in each spec and each list setting. It stands at the top of the Compare tab, on the Overview, in `smokejumper compare`, in the `compare:` line, in `summary.md` and in the pull request comment. It never changes the verdict. For this `report.json` holds what the specs asked for (steps, expectations, invariants, ignores, budgets, the address and the name of the sign-in), with known secrets masked, and so does a copy you send.
  - `smokejumper compare [run] --with <run>` compares any two runs and draws the report again with that comparison. `smokejumper history` lists the runs over time, and `--route` shows LCP, CLS, INP and transfer of one page. `run`, `crawl` and `baseline` print one `compare:` line when there is an earlier run.
  - The Performance tab compares each page with the median of its own earlier runs, and "Since the previous run" lists the pages that got faster too.
  - Six slash commands for Claude Code: `/smokejumper-setup`, `-qa`, `-crawl`, `-ai-review`, `-compare` and `-specs`, written by `skills install` (`/smokejumper:qa` and so on with the plugin). In any agent, `/smokejumper <job>` does the same. A command you edited is never overwritten, and nothing is written through a linked `.claude` or `.agents` folder of a project.
  - The skill asks its review question after `impact` has shown that something will run, and not before.
  - `report.json` has new optional keys (`run.config`, `run.asked`, `run.signedIn`, `run.git.files`, `run.git.moreFiles`, `run.looked`, `pages[].unfinished`, `pages[].capped`); `schemaVersion` stays 1.
  - The page text that a run or a pack saves for a model shows hidden characters as `\u{XXXX}` codes (invisible tag characters, runs of zero-width characters, text direction overrides). A page could use them to hold text that your agent reads and you cannot see.
  - Fixed: a skill that `npx skills add` had copied from 0.2.0 or 0.3.0 was called `modified` by `skills status`, and `skills install` skipped it although nobody had edited it. It is `outdated` now and gets updated; a copy you edited is still left alone.
  - Fixed: an install with strict peer checks (`strictPeerDependencies` in pnpm, `--strict-peer-deps` in npm) failed in a project that has `ws` below 8.21, `google-auth-library` below 9.15.1, an older `@smithy/hash-node` or `@smithy/signature-v4`, or a Lighthouse other than 13.8 and later 13.x. The package brings no peer that can conflict now: the `openai` package is part of the bundle (its licences are in `dist/THIRD-PARTY-LICENSES.txt`), and the version of Lighthouse is checked when `--lighthouse` runs.
  - The skill answers questions about earlier runs (what is new or fixed, did my fix work, is it slower) from `compare` and `history`, and installs with npm when the project uses pnpm or Yarn and that program is not on the computer. It asks first and says what npm changes. Asked which file to send to somebody, it names the shareable copy, says what the page gives away, and keeps the traces back, because they hold the session cookie.
  - Fixed: `latest` no longer points at a folder with no report after a plain `plan`; `logs <unknown>` names the wrong word; the run log lists only the options you typed; an unreadable `spec-proposals.json` is kept beside the new one; an earlier proposal is not lost when the list is full; `plan --ingest` of 200 drafts went from 10.8 s to 0.3 s (measured on one computer); a page whose load had not ended has no load time, not 0 ms.
  - `run`, `crawl` and `baseline` end with the anomaly scan that needs no model. The Anomalies tab lists what it flagged, one row for a page and a kind, and the terminal says how many, and `analysis/stats.json` is in every run folder that has request logs. It never changes the verdict or the exit code.
  - The report says why each request failed, in plain words, with the status or the browser error beside it. The Network tab opens to a table of the failed requests only, and the card of the finding shows its request. **Changed:** a request that the browser cancelled (`net::ERR_ABORTED`), even after the server answered 200, is listed apart and no longer counted as failed, unless it is the page itself and the page did not load, so `analyze` can flag fewer pages.
  - A finding that names an element has a picture of it in context with a box round it; a sideways scroll also shows where the screen ends. The report shows the pictures of layout problems without a click. `report.json` has the new optional keys `evidence.pictures` and `analysisStats.items`, `comparedWith` and `compareNote`.
  - **Changed:** accessibility findings no longer fail a run. They are listed as Should fix with the severity axe gave them. Set `checks.a11y.gate` to `true` in the config to fail on critical and serious violations, as before.
  - **Changed:** run ids, the file name of the shareable report and the names of run logs carry your user name (what `whoami` prints) in place of the name of the computer. `runIdHost: false` or `SMOKEJUMPER_RUN_ID_HOST=0` leaves it out.
  - Screen sizes have names. A run checks phone (375 x 812), tablet (768 x 1024), a 16-inch Windows laptop (1536 x 960) and a 16-inch MacBook Pro (1728 x 1117); `viewports` takes names, widths and your own screens with a height or a ratio, and `--viewports` and `review --widths` take names. **Changed:** 1440 px is no longer a default size, a default run opens each page at four sizes instead of three, and a 768 px page is 1024 px high instead of 900, so findings at those sizes can differ after the upgrade. A config that lists its own widths keeps them.
  - Leave pages out with `exclude` in the config or `--exclude` on `run`, `crawl`, `baseline` and `plan`: the report lists them, and a comparison counts their problems as not checked, never as fixed.
  - Ignore a finding you accept with `smokejumper ignore <id> --reason "..."` (written to `smokejumper/ignore.json`, one page or everywhere, `--undo` takes it back) or with `ignore` rules in the config. It stays in the report with the reason and never fails a run. Each card of the report has an Ignore button that writes the command for you to paste. A rule that would match nearly every page or finding is refused, and a regular expression that takes too long is switched off with a warning.
  - Fixed: a card of the Findings tab that covers several pages showed the first page whatever you filtered to. It shows the page you filtered to, with its own message, pictures and files, and lists the others.
  - The Compare tab draws charts (Chart.js, inside the file, no network): problems and median load time for each run, before and now for the pages that changed, and one page over the runs. The tables stay.
  - **Changed:** the shareable copy (`smokejumper-<run id>.html`) now holds the screenshots and logs inside it, up to 25 MB, so it can be sent alone. It shows the screens of your app to whoever gets it, and it never holds a browser trace, which can carry a sign-in. Its name says your user name once. The run folder grows by the size of the copy.
  - `smokejumper report --zip [file]` writes one zip of a run, without browser traces and without the comparison with an earlier run; `--with-traces` adds them after a warning. Its pages hold no facts of your other runs, and a file that changed while it was read is named.
  - A run replaces the secrets it knows in the request logs and page snapshots it saves: the values of headers whose name says they are secret (`authorization`, `cookie`, names with `token`, `key`, `csrf`, `pin` and the like), the password, the secrets of `baseURL` and the model key, also as an address, HTML, JSON or base64 writes them. Other header values and your home folder stay as they are in those files. The copy to send and the zip hide the known shapes of secrets again, also for an older run. The terminal says that the file shows the screens of your app.
  - `smokejumper report --live` serves the report on your computer with a Save button that writes `smokejumper/ignore.json`, and an Undo button to take an entry back. Only your computer can reach it; press Ctrl-C to stop.
  - Secrets: a header is found secret by the whole words of its name (the bypass headers of Vercel and Cloudflare are; `x-author` is not), the secrets a run knows are also taken out of its findings and page addresses, and a page that a script leads to an excluded path is not drafted or sent to a model.
  - `review` and `analyze` name a file of a run folder only when smokejumper writes such a name, so text in a downloaded report cannot reach your agent as a file name. `spec proposals` reads the status and the reason of a proposal from your spec, and `spec accept` refuses a proposals file that says otherwise.
  - Fixed: a problem while a new page is drafted no longer stops `run --changed` or loses its report; it is a warning that names the page. A baseline file that cannot be used is reported before the browser starts. `init` stops before it writes when a file it needs is a link. A pipe or a file over 5 MiB in the specs folder is an error, not an endless wait.
  - The warning that a copy shows what a signed-in session saw comes only when the run used a sign-in; for a run made before 0.4 it says that this is not known.
  - Fixed: runs that passed when they should not. A signed-in crawl whose sign-in your app refuses (the login page, a 401 or a 403) fails now. A crawl that cannot read the links of its start page ends INCOMPLETE. A page that redirects to another site fails the run even when `exclude` names the path, and so does a lost sign-in. A page that scrolls sideways is reported even when the element that causes it is drawn again between the two looks. A signed-in crawl whose every link is sent to another site ends INCOMPLETE, because its sign-in may be lost, and links that all end on one unexpected address are named in a warning.
  - Fixed: an `ignore` rule and `checks.console.ignore` hide only what they match. A rule with `match` covers a finding only when it matches every text folded into it, an ignored wide element no longer hides another one that makes the page scroll sideways, and a regular expression that is switched off because it is slow hides nothing.
  - Signed-in runs load scripts, styles and fonts whose file name says delete or logout, and images whose name says more than that (`delete-icon.png`, not `sign_out.png`). When a page has an error after a request was held back, the report names that request.
  - A crawl says when only draft specs cover its pages, and `run --changed` picks up a Markdown file outside the project that a spec names or a page imports.
  - Known secrets are masked in every text of a run, what `plan` writes, the terminal, the crash message, the drafts and `llm.jsonl` included, also where a text was cut. An action that holds one is not stored in the action cache. Routes, names (spec ids, flow ids, tags), screenshots, browser traces and the cookies of a saved sign-in are not masked.
  - **Changed:** `run --changed` ends INCOMPLETE (exit 3), not PASS, when it had only new routes and no page of them could be opened, for whatever reason. `plan` and draft visits do not load a page of an excluded path (a redirect that a script starts still requests it once), block service workers and read `//` as `/`.
  - A spec file that is a pipe or over 5 MiB is refused before a browser or a model starts, and text that comes from a page is printed as one plain line, without control or direction characters.

## 0.3.0

### Minor Changes

- eabada5: - Run safety: a run that carries credentials never requests a logout or delete path, and `report.json` records what it skipped (`run.safety`). `crawl --auth <name>` and `crawl.auth` crawl signed in with one saved sign-in (`run.crawlAuth`). `auth from-chrome` has `--default-port` and names the other host when a sign-in lands on one.
  - Slow rule: a page load or a finished request over 5 s warns and over 10 s fails the run (never with `--dev-server`), to the page's own origin or an `apiOrigins` origin; another company's server only warns. Streams are skipped, and a request with no answer warns and never fails. `perf.longRequests` exempts polling paths. The network idle wait is 10 s.
  - `duplicate-requests` uses the time the browser sent each request, so a page that polls evenly is no longer reported as a duplicate because the computer was busy (a signed-in run or a flow on a very busy computer still can be, and so can a poll that gets no answer).
  - The page limit of a crawl is reported (`run.crawl`) with how many more pages were found, and the counts everywhere say routes, screen sizes and checks apart.
  - AI review: the pack lists problems first and names every route it left out, `review --variants <n>` shows more than one URL of a pattern route, an answer may say which pages it reviewed, and `review --not-run unattended|declined` records why no review ran. With nobody to ask, the review never runs. The summary and the pull request comment carry one AI review line.
  - The skill asks once, before the first run, for the review and apart from it whether to draft specs for routes that have none; the review is offered after every QA run, with one yes per site that names its runs and its sign-in.
  - Spec fields `summary`, `criticality` (`high`, `normal`, `low`), `tags` and `reviewed`. The AI review refreshes the tool-written fields of a draft spec in place; a change to an approved spec, to a field you wrote and to `flows` is a proposal that `smokejumper spec proposals` shows and `smokejumper spec accept` applies. `smokejumper plan --refresh` refreshes the specs no review covered, and `review --no-spec-refresh` leaves the spec files alone.
  - A legend and `# from:` comments in a spec file say what each key is and who wrote it; first drafts carry them and `init` writes the legend.
  - `--tag <tag>` on `run`, `review` and `plan --refresh` selects the specs that carry a tag.
  - `report.html` is redesigned: a first screen that answers pass or fail, what to fix first, whether it is slow and whether an AI looked; four levels (Must fix, Should fix, Worth a look, Ignored) in the report, the terminal box, `summary.md` and the pull request comment; finding cards that say what to do for every rule; Routes as rows with a mark for each screen size; a Performance tab that says what is slow; a Network tab of problems only; a tab icon; the address that was scanned and the numbers of the run under the title; a Day page by default with a Night switch; print. `report.json` has no schema change for it.
  - The report shows the criticality of a route, its tags, its summary and the date of its last AI refresh, and a high criticality route comes first among equal fixes.
  - The Performance tab says which pages got slower or heavier since the previous run, with the comparison and limits of `analyze` (it looks for the previous run among the 20 newest); the full comparison stays `analyze`'s.
  - The terminal shows a banner, a live bar and a closing box on a terminal, with `NO_COLOR`, `FORCE_COLOR` and `SMOKEJUMPER_PLAIN`; pipes and CI get plain lines. The verdict line now counts routes, screen sizes and checks and says `fail the run` in place of `gating` (a script that matched `gating` or `pages` in it must change), and there are new `dirty:`, `shareable copy:` and page limit lines.
  - `run`, `crawl`, `baseline`, `plan`, `review`, `analyze` and `auth` (`from-chrome` and `login`) write a private run log in `~/.smokejumper/logs` (`logs.keep`, `SMOKEJUMPER_LOG_DIR`), and `smokejumper logs` lists the logs and shows the slowest passes.
  - A run records the commit, the branch and whether the working tree had uncommitted changes (`run.git`, `run.gitReason`), and the version of the app under test (`run.app`, `app.version`, `SMOKEJUMPER_APP_VERSION`). The report marks a dirty tree and names both in its run details.
  - A run id carries the short name of the computer, and the report is also written as `smokejumper-<computer>-<run id>.html` for sharing. `runIdHost: false` leaves the name out, and so does the environment variable `SMOKEJUMPER_RUN_ID_HOST=0`, for any run, with a config or without one (unset or empty leaves the config in charge; any other value exits 2).
  - The skill defines a public site (a host is public only if anyone on the internet can open it without a VPN, tunnel or sign-in) and asks before a signed-in crawl; every flow a model drafts is a proposal that `spec accept` writes after your yes, on every path; `docs/guide.md` describes the whole tool on one page. In a project with no config the skill offers `init` (a crawl you asked for needs none), and with no spec and no change to test it offers a crawl of the running app, each only after your yes.
  - The next release (0.4) is for performance history and trends: keeping the performance of past runs and comparing across many of them, a list of the findings that are new and fixed since the last run, and the pages that got faster since the previous run.

## 0.2.0

### Minor Changes

- ac52100: - `smokejumper analyze [run]` reads the request log and the vitals a run already recorded (files only: no browser, no network, no model call) and writes `analysis/stats.json`: requests, transfer size, third-party share, status mix, duplicate and near-duplicate calls, endpoints and slowest and largest calls for each page pass.
  - It flags outliers (a value more than 3 MADs from the median of the pages at the same width, and more than a minimum size for its metric, so pages that are nearly alike flag nothing) and, against an earlier run, growth in transfer or LCP, endpoints that are new or gone, and a changed status mix. By default it compares with the previous run of the same group, else of the same command and base URL. `--compare <run>` names the run, `--no-compare` turns the comparison off, and `--print` prints the flagged items as a table and writes `stats.json` only.
  - Without `--print` it also writes a pack for your coding agent (`pack.md`, `pack.json`, `anomalies.schema.json`). The agent writes an answer in which every anomaly cites a flag or a file, and `smokejumper analyze --ingest <file>` attaches it to the run as an advisory "Anomalies" section of `report.html`, `summary.md` and `report.json` (`analysis`). It never changes the exit code, `junit.xml` or the verdict of the run.
  - A run from 0.1.0 (no sizes, no `run.command`) can be analyzed or used as the compare run: missing data is never read as 0 and flags nothing.
  - The Smokejumper skill has a reference for the flow, `references/analyze.md`.
  - `analyze` and `review` no longer write or read through a symbolic link in a run folder, so a run that is a downloaded artifact cannot make them overwrite a file outside it or copy one into their output. A link to a folder (`analysis`, `review`) or a folder where a file belongs is refused with exit 2; a link to a file that they write is replaced by a regular file; `report.json`, `summary.md` and the pack files are read only when they are regular files of at most 20 MB inside the run; a screenshot or page text that links outside the run is left out of the pack with a warning. A run folder that you name through a link is followed. The answer file the pack tells the agent to write (`analysis/answer.json`, `review/answer.json`) is removed, with a warning, when it is a symbolic link, a pipe or a hard-linked file, so the agent's write cannot follow a planted link.
- 40fe18f: - `smokejumper auth from-chrome <name>` saves the sign-in of your running Chrome into `auth.<name>.storageState`, for the app's origin and each `--origin` only. Chrome asks you to allow it; nothing of the session is printed. No setup script is needed.
  - `auth from-chrome` keeps at most 64,000,000 bytes of cookies and storage per read; a larger sign-in is refused with `the sign-in is too large to save` (exit 1) and nothing is saved.
  - `smokejumper auth login <name>` opens a browser window to sign in by hand and saves the state when you close it, for sites that refuse copied cookies.
  - Both check the sign-in in the bundled Chromium before they save, and save nothing (exit 1) when the app still goes to its login page or answers 401 or 403. A state file that is already there is replaced only after that check passed.
  - A page that lands on the login page with a state that has no `setup` script now says `Run smokejumper auth from-chrome <name> to sign in again.`
- 7422e7e: - Specs can live in one YAML file: `<specsDir>/*.yaml` (or `.yml`) maps each spec id to `route`, `purpose`, `checks` and the other keys a `.md` spec takes, plus an optional `notes`. `.md` specs keep working, side by side.
  - `run --changed` selects only the entries of a YAML file that changed, not every entry in it.
  - `plan` writes drafts into `specs.yaml` by default (a draft with flows stays a `.md` file); `--format md|yaml` picks one form for every draft. Comments and order in `specs.yaml` are kept.
  - `plan --pack` takes several routes, a dynamic one as `<route>=<path>`, or `--routes-file <file>`. Routes that already have a spec are skipped.
  - `smokejumper routes [--json] [--crawl]` lists every route the adapter, a crawl and the specs know, and which spec covers each.
  - The skill gains a bootstrap-specs reference: list the routes, pack the ones without a spec, draft them with the agent's own model, ingest.
  - Upgrade note: every `.yaml` and `.yml` file in `specsDir` is now read as specs. Move any other YAML file out of that folder.
- 3305c8a: - `--run-id <name>` (or `SMOKEJUMPER_RUN_ID`) files a run under `.smokejumper/runs/<name>/<timestamp>/`, so related runs stay together. Without it, runs keep the 0.1.0 layout.
  - `smokejumper runs` lists the runs on disk, newest first.
  - `report` and `review` take one run reference: a run id, a run name (its newest run), `<name>/<id>`, `latest`, or a folder path. A looked-up reference (`latest`, an id, `<name>`, `<name>/<id>`) never leads outside the runs folder; a folder path you type is read where it is.
  - A top-level run folder you renamed by hand (such as `before-fix`) is no longer found by that name; give its folder path.
  - `report.json` records `run.runName` and `run.command`.
- 972ef54: - `smokejumper skills install` copies the bundled agent skill into `.claude/skills/` and `.agents/skills/` (`--global` for the home folders); `smokejumper skills status` says whether an installed copy is current, outdated, modified or missing. A file you edited is never overwritten without `--force`. A copy you made by hand from 0.1.0 and did not edit is recognised and updated; a hand copy you changed shows as `modified`, and `skills install --force` replaces it. A file or folder of the skill that is a symbolic link counts as modified, and `install` never writes through a link (`--force` replaces the link with a real file or folder).
  - The two skills are now one `smokejumper` skill with references (QA a change, review like a manual tester, every command and flag). An old `smokejumper-review` folder is named obsolete and left for you to delete.
  - The README is a short overview; the walkthrough moved to `docs/quickstart.md`.
- df1b43f: - A new `perf` check runs on every page pass and reports advisory performance findings (never gating): oversized or non-lazy images, uncompressed text, missing cache headers, large or unused JavaScript, a heavy page, slow API calls and render-blocking resources. Thresholds are the `perf` config keys; `checks.perf.ignore` silences a rule.
  - A spec's `budgets` (`lcpMs`, `cls`, `transferKb`, `requests`) raise a finding when a page goes over. They gate only with `perf.gateBudgets: true`, an approved spec and no `--dev-server`.
  - Each page pass saves a full-page screenshot, `screenshots/<key>-full.png` (`capture.fullPage`, on by default). The request log has sizes, three response headers, timing and Resource Timing fields.
  - `run --lighthouse` and `crawl --lighthouse` (or `lighthouse.enabled`) run Lighthouse on each route on the same browser and add `pages[].lighthouse` and `lighthouse/<key>.json`. It is advisory, never gates, and needs the optional `lighthouse` package (`npm i -D lighthouse@13.8.0`, Node 22.19 or later). The peer range is `>=13.8.0 <14`, so a project that already has Lighthouse 13.9 installs without a peer conflict; 13.8.0 is the tested version.
- da1e0cb: - `report.html` is a tabbed report with seven tabs: Overview, Findings, Routes, Performance, Network, Anomalies and Review. It stays one file you can open from disk.
  - The verdict and the gating results come first. Advisory items are never red: red marks only a gating finding and a failing verdict.
  - Reference ranges come from a spec's `budgets`, `perf.heavyPageKb` and the Core Web Vitals "good" limits (LCP 2500 ms, CLS 0.1). A metric with no source gets no range.
  - Search, filters and sort on the Findings tab, a width select for the Findings, Routes, vitals and Network rows, and an address hash such as `#findings?route=/checkout` that reopens a filtered view. A route with no finding shows 0 rows.
  - Routes show lazy thumbnails of the run's own screenshots, and a click opens the full image.
  - The Network tab shows requests, transfer, the first failed call, the slowest call and the third-party share per page, read from the run's `requests/*.json`.
  - `review --ingest` and `analyze --ingest` write the page again with the reference ranges, purposes and gate line of the project's config and specs. Like every command that takes a run reference, they import `smokejumper.config.*`, and importing a config runs it: use them only where the repository's code is trusted.
  - The page has no network at view time, carries a content security policy, and every section shows stacked when script is off.
  - `report.json` is unchanged: `schemaVersion` stays 1.
- c9135c1: - New `security` check: seven passive, advisory rules (`secret-in-url`, `secret-in-page`, `mixed-content`, `cookie-flags`, `missing-headers`, `open-cors`, `server-disclosure`). It never gates.
  - Secret shapes (private key blocks, AWS, GitHub, Stripe live, Slack, Google keys, JWTs), percent-encoded ones included, are masked in the reports, the request logs and the CLI's progress and warning lines, whichever check quotes them. Screenshots and traces are not masked.
  - Config `checks.security` switches the check or single rules off; a spec's `checks.security.ignore` suppresses by rule and subject.
  - `report.json`: `findings[].source` gains `security`; `schemaVersion` stays 1.
- fe1355b: - A page that stops answering (a loop on its main thread that starts after load, or a page that makes every read of an object wait for ever) no longer hangs a check or reads as clean. The page pass closes the page and writes one warning that begins `the page did not answer a read within <n> s`. Every check that needs the page and could not finish (`overflow`, `a11y`, `broken-links`, `vitals`) is listed in `pages[].incomplete`, so the run exits 3 when nothing gates (1 when something does) and JUnit shows an error for that check. `perf` and `security` are advisory and are never listed because of a stall. A page that stalls only on its links, its size or a crop keeps exit 0. A check that is still running after 10 minutes on a page that answers is stopped and listed too, and one page pass waits at most 15 minutes for all its checks.
  - Every string of `report.json` and of the request logs longer than 10,000 characters is cut after redaction and ends with `…[+<n> characters #<hash>]`. A reader that needs a very long URL finds only its first 10,000 characters.
  - `report.json`: no key is added or removed, `schemaVersion` stays 1; the new causes of `pages[].incomplete` and the cut strings are in the migration notes of `docs/report-schema.md`.

### Patch Changes

- 724030d: - A failed connection to the browser of `SMOKEJUMPER_BROWSER_WS` is reported with its error code or HTTP status only. The line quoted the address before, and a password that holds `/`, `?` or `#`, or a token in the path, was printed.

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
