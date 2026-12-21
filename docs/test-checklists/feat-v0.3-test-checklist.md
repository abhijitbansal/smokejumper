<!-- written by make-explainer build --md; rebuilt on every build, so edit the spec, not this file -->
# feat/v0.3: manual test checklist

What automated tests and the headless browser could not cover

## Confirm smokejumper 0.3 end to end

This branch builds smokejumper 0.3: run safety and a signed-in crawl, the slow rule, the page-limit report, the AI review changes and the skill's consent question, the spec fields with refresh and proposals, the `--tag` filter, the redesigned `report.html`, the change since the previous run, the terminal look and the run log, the commit, dirty state and app version of a run, and run ids that name the computer.

Already verified by automation: typecheck, the unit and browser test projects (the first-screen fold tests of the redesign at 1280 x 800 and 390 x 844, in a wide fallback face too), the fixture eval, and the docs and skill guardrail tests. A headless browser cannot show a tab icon, drive a real signed-in Chrome, draw a terminal, or answer a question for you, so those are listed here.

Not verified, and listed below: the tab icon in Chrome and in Safari, print, dark mode on your screen, a real signed-in crawl, `auth from-chrome` with and without a port file, a page over 10 s, the skill's questions in a live session, the live terminal, and the owner's pick of the report direction when D320 is still provisional.

### Start here

- [ ] Install, build and open the fixture
  1. cd ~/projects/smokejumper, then npx -y pnpm@12.23.0 install --frozen-lockfile
  2. npx -y pnpm@12.23.0 build
  3. npx -y pnpm@12.23.0 fixture:build && npx -y pnpm@12.23.0 fixture:start
  4. Open http://localhost:3100 in a browser
  - You should see: The build finishes, packages/cli/dist/cli.js exists and Buggy Shop loads. Keep the server running for the groups below.
- [ ] Make one failing run and open its report
  1. cd fixtures/buggy-shop && node ../../packages/cli/dist/cli.js run
  2. node ../../packages/cli/dist/cli.js report latest
  - You should see: The run exits 1. report.html opens and its first screen shows FAIL, the verdict sentence, the speed line, the AI line and the first fix without scrolling.

### The report page

- [ ] The tab icon shows in Chrome and in Safari (the D319 two-browser check) `device`
  1. Open the report from disk (file://) in Chrome and look at the tab
  2. Open the same file in Safari and look at the tab
  - You should see: A white parachute on a navy square in each. If Safari shows its default icon, write 'not shown' on the item; the fallback is SVG only, no PNG.
- [ ] Dark mode
  1. Switch the computer to dark appearance and reload the report
  2. Look at the Overview, Findings and Performance tabs
  - You should see: Every text is readable, the level marks keep their shapes, and the tab icon swaps to its light plate.
- [ ] Print shows every section
  1. Print the report to PDF (the print preview is enough)
  - You should see: Every tab's content is on the pages, the search box and the tab strip are not printed, and the Performance glossary is not printed.
- [ ] A phone-size window
  1. Narrow the browser to about 390 px wide, or use the device toolbar
  2. Open each of the seven tabs
  - You should see: No tab scrolls sideways, the verdict and the first fix are on the first screen, and the tab strip scrolls with an arrow at its end.
- [ ] A window between 900 and 1200 px wide
  1. Open the report and drag the window from 1200 px down to 900 px and then to a phone width
  - You should see: Every tab label stays on one line at every width, none breaks inside a word, and the strip scrolls sideways with its arrow whenever the tabs do not fit.
- [ ] The dirty mark and the run details
  1. Edit one file in fixtures/buggy-shop without committing it and run again
  2. Open the Overview and read the line under the verdict, then the Run details block
  - You should see: The line says 'dirty: 1 file was not committed when this run was made' in the ordinary ink, not red. Run details list the commit, the branch, the uncommitted-changes row and the version of smokejumper.
- [ ] A green run has nothing red
  1. Run with a spec set that passes (for example the pass fixture: crawl a page with no gating finding)
  2. Open the Overview
  - You should see: PASS, and nothing in the red-brown of Must fix or FAIL. A leaked secret, if there is one, shows its callout right under the verdict.

### Spec fields and the report

- [ ] A high-criticality route comes first
  1. Give a spec with a finding criticality: high, and others none
  2. Run and open the Overview and the Routes tab
  - You should see: That route's fix is first among fixes of the same severity, with the 'High criticality' chip. Routes lists it first inside its state.
- [ ] Tags filter the Routes rows
  1. Add tags: [checkout] to two specs, run, open Routes
  2. Click the tag, then click it again; copy the address and open it in a new tab
  - You should see: Only routes with the tag show; the address keeps the filter (#routes?tag=checkout); a second click clears it.
- [ ] A stale AI refresh date is muted advice
  1. Set reviewed: { at: 2020-01-01 } on a spec and run
  2. Read the Overview's AI block and the route's Details
  - You should see: It says an AI refresh last changed the spec on that date, in muted text; it never says 'not reviewed' or 'out of date', and nothing is red or amber.
- [ ] --tag selects specs
  1. node ../../packages/cli/dist/cli.js run --tag <a tag in use>
  2. node ../../packages/cli/dist/cli.js run --tag no-such-tag
  3. node ../../packages/cli/dist/cli.js review latest --tag <a tag in use>
  - You should see: The first runs only those specs; the second exits 2 and lists the tags in use; the third packs only their routes.

### Spec refresh and proposals

- [ ] Review with a draft spec and an approved spec
  1. In a project that has one draft and one approved spec, ask the skill to QA the change and say yes to the review
  2. Read what the skill said before the run and after the review
  - You should see: Before the run the skill said the review may refresh draft specs (also on a public site, where it asks nothing). Afterwards it named the files that changed.
- [ ] The draft changed in place and kept its meaning
  1. git diff the draft spec file
  - You should see: It still says status: draft, has a reviewed date, its legend and a '# from: ai' comment on each changed field; a comment you wrote is still there.
- [ ] Fields that are yours, and flows, got proposals
  1. Mark one draft field '# from: you', and use a draft from 0.2 whose fields have no mark
  2. Run the review again and read the proposals
  - You should see: Those fields did not change and got a proposal; a change the AI wanted to make to a draft's flows was not written either and got a proposal that says flows are always proposed.
- [ ] Accept and reject a proposal
  1. Let the skill show a proposal for the approved spec and say yes
  2. Run a second review, show a proposal, and say no
  - You should see: After the yes, smokejumper spec accept changed exactly what was shown and the spec still says status: approved. After the no, nothing changed.
- [ ] Say 'no spec changes'
  1. Start a review and say 'no spec changes'
  - You should see: No spec file changes; the pack was built with --no-spec-refresh.
- [ ] A hand edit between proposal and accept is refused
  1. Make a proposal for the approved spec, edit that spec by hand, then run smokejumper spec accept
  - You should see: The accept refuses and changes nothing.
- [ ] plan --refresh asks its own question
  1. Ask the skill to refresh specs with plan --refresh
  - You should see: It asks a separate question first, naming the one browser run and what goes to the model.

### The first-spec question

- [ ] The two questions are asked apart
  1. In a project with a config and no spec, start the skill
  - You should see: It asks the review question and the drafting question apart, in one message.
- [ ] A no to drafting, and a yes
  1. Answer no to drafting: it crawls and lists the routes with no spec, and does not ask again
  2. Start over, answer yes: it drafts specs
  - You should see: After the no, nothing was drafted. After the yes, every new spec says status: draft.

### Change since the previous run

- [ ] A page got slower between two runs
  1. Run twice against the fixture, throttling one page (the fixture's slow route) for the second run
  2. Open the second report's Performance tab
  - You should see: 'Since the previous run' names the first run and that page as slower.
- [ ] The earlier run is gone
  1. Delete the first run's folder, then attach a review to the second run (review --ingest)
  - You should see: The page says no earlier run was found, and nothing fails.

### Signed-in runs

- [ ] A real signed-in crawl with --auth `device`
  1. node ../../packages/cli/dist/cli.js crawl <your app's URL> --auth <name> (a sign-in saved earlier)
  2. Open the report's Run details and look for a logout path in the pages it visited
  - You should see: The details say the crawl was signed in as that name; no logout or delete path was requested; the safety warning lists what was skipped.
- [ ] auth from-chrome with no port file `device`
  1. Quit Chrome's remote debugging if it is on, then run auth from-chrome <name>
  - You should see: It says what really happens and does not print that Chrome will ask; it does not connect to a port without your yes.
- [ ] auth from-chrome with --default-port `device`
  1. Start Chrome with remote debugging on port 9222
  2. Run auth from-chrome <name> --default-port
  - You should see: It connects to 9222 only because you named the flag, and saves the sign-in; the skill asked for your yes before using it.
- [ ] A page over 10 s
  1. Run against the fixture's /perf/slow-load page (an image that answers after 12 s)
  - You should see: Slow-load and slow-request findings in the Must fix list say the run fails; the same with --dev-server only warns.

### The skill in a live session

- [ ] The consent question and the status line
  1. In Claude Code, ask 'QA my change' in a project with the skill installed
  2. Read the question before the first run, answer yes, and read the status line at the end
  - You should see: One question that names the pages, the sign-in if any, and the limit; at the end a status line counting routes and suggestions.
- [ ] The skill uses the report's words
  1. Ask the skill what to fix first
  - You should see: It says Must fix, Should fix, Worth a look and Ignored, and names the route and the screen size.

### The terminal and the run log

From the six checks of p6 (its section 'Additions to p4'), plus the two additions of the computer name.

- [ ] Live look in a real terminal `device`
  1. node ../../packages/cli/dist/cli.js crawl http://localhost:3100
  - You should see: A banner (tool version, URL, commit, app version), a spinner and a bar that move, finished passes above with check, warning or cross, and a closing box. The 'open' line opens the report on a click in iTerm2; the last line is 'report: <path>', with 'shareable copy: <path>' once before it.
- [ ] Resize and Ctrl-C mid-run `device`
  1. Run the crawl again and make the window narrower mid-run
  2. Run it once more and press Ctrl-C mid-run
  - You should see: After the resize the next frames fit the width (one stale frame is a known limit) and the closing box is clean. Ctrl-C returns the prompt with a visible cursor.
- [ ] NO_COLOR
  1. NO_COLOR=1 node ../../packages/cli/dist/cli.js crawl http://localhost:3100
  - You should see: The same layout with no colour; the check, warning and cross still tell the outcomes apart.
- [ ] CI and pipes give the plain lines
  1. CI=true node ../../packages/cli/dist/cli.js crawl http://localhost:3100
  2. SMOKEJUMPER_PLAIN=1 node ../../packages/cli/dist/cli.js crawl http://localhost:3100
  3. node ../../packages/cli/dist/cli.js crawl http://localhost:3100 2>&1 | cat -v
  4. The same with --quiet, with --json, with FORCE_COLOR=1, and in a window 30 columns wide
  - You should see: The plain lines of 0.2 ([n/m] ..., the verdict line, report: <path> last) and no escape sequence (cat -v shows no ^[).
- [ ] Dirty tree
  1. Leave one uncommitted file and run
  - You should see: A warning before the run, 'dirty' in the banner, the box, summary.md, the report's health block and run details; the exit code is the same as on a clean tree.
- [ ] App version
  1. Set app.version in the config and run
  2. Remove it and run against localhost (the package.json version)
  3. Run against a page with <meta name="version">
  - You should see: The report's run details name the version and where it came from (config, package.json, meta).
- [ ] Logs
  1. After two runs: node ../../packages/cli/dist/cli.js logs
  2. logs show --slowest 5, then --route '/p/**', then --sort route
  3. ls -l ~/.smokejumper/logs
  4. Search a log for the session cookie's value and for a value of http.headers
  5. Set logs: { keep: 0 } and run; set SMOKEJUMPER_LOG_DIR to a folder that is a link and run
  - You should see: Both runs listed, newest first; the shows give the passes they promise; files are -rw------- in a drwx------ folder; no cookie, header value or token in a log; with keep 0 no log is written; with the link the run warns once and finishes.

### Run id and the shareable copy

- [ ] The computer's short name is in the id and the copy
  1. Make a run and read its folder name, the report page, summary.md and the terminal
  2. ls the run folder
  - You should see: Each shows an id with this computer's short name; the folder holds report.html and one smokejumper-<computer>-<run id>.html with the same content.
- [ ] The copy opened alone shows text and no screenshots
  1. Copy the smokejumper-<computer>-<run id>.html to another folder and open it
  - You should see: Every word and number shows; no screenshot loads.
- [ ] runIdHost: false
  1. Set runIdHost: false and run; also make a review and look at the log file name
  - You should see: Neither the id, the file name nor the log file name holds the computer's name.
- [ ] A 0.2 run folder still opens
  1. node ../../packages/cli/dist/cli.js report <a run folder made by 0.2>
  - You should see: It opens in the new page, with what 0.2 did not record shown as not recorded.
- [ ] The pull request comment names the runner `device`
  1. On a real pull request, post the comment with smokejumper comment
  - You should see: The comment's findings table has a Level column (Must fix, Should fix, Worth a look) and its run id shows the runner's name.

### The report direction

- [ ] Confirm or switch the pick (only while D320 is provisional)
  1. Look at the three mockups in .scratch/mocks/index.html
  2. Compare with the built report's first screen at 1280 and at 390
  - You should see: You confirm the dispatch direction, or say which mockup to switch to; a switch is the steps of D320 (6).

### If something fails

Send back the item's text, what happened, and a screenshot or log path (the run folder, or the log in ~/.smokejumper/logs).
