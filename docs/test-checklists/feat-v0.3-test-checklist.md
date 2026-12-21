<!-- written by make-explainer build --md; rebuilt on every build, so edit the spec, not this file -->
# smokejumper 0.3.0: what a person must still try

Manual checks for feat/v0.3 (PR #5) that tests and headless browsers could not cover

## Try 0.3.0 on a real app before merging

**What's in this branch.** The rebuilt report: the M3 dispatch layout, a parachute favicon, the scanned URL and run stats under the title, a Day theme with a Day/Night switch, four levels (Must fix, Should fix, Worth a look, Ignored), Routes, Performance with the change since the previous run, Network, and two AI tabs (page review and anomalies).

The new CLI: banner, live progress, closing box, a private run log under ~/.smokejumper/logs with `smokejumper logs`, git commit and dirty state, the app version, run ids with the short computer name (`SMOKEJUMPER_RUN_ID_HOST=0` turns it off) and a shareable copy.

Specs: refresh with the AI review, a legend and `# from:` comments, drafts updated in place, approved specs and every flow change as proposals. Signed-in crawls with `crawl --auth`, and runs with credentials skip logout and delete paths. The skill asks before the first run, defines a public site, asks before a signed-in crawl, and offers to draft first specs. Slow loads warn over 5 s and fail over 10 s.

The site has a second page, Try it, linked in the top bar.

**Review-cycle fixes** (tagged regression): git never runs a program named by any git config, and git-lfs files read as not compared; the run folder refuses a planted link; AI-drafted flows always become proposals; a reply is a yes only to the question it names; the AI line counts only reviewed routes; secrets are masked on the page and in the PR comment; tab labels no longer break in a half-width window; an evenly polling page is no longer called a duplicate request on a busy computer; the Try it clean-up deletes saved sign-ins first and never your own folder; with no config or nothing to test, the skill offers `init` or a crawl and waits for your yes.

**Already covered by automation:** typecheck and build; 10,682 tests including browser tests of the report; eval at 100 percent recall, 0 false positives and 0 model calls on both fixture apps; contrast of both themes measured; a fresh cold read of the first screen (28 of 30). Not covered: a real app, a real phone, Safari, real Chrome sign-in, Windows, git-lfs, and listening to the videos.

### Start here: the branch build

- [ ] Build the branch CLI `setup`
  1. Run `cd ~/projects/smokejumper`
  2. Run `git checkout feat/v0.3`, then `git pull`
  3. Run `npx -y pnpm@12.23.0 install`, then `npx -y pnpm@12.23.0 build`
  - You should see: The build ends with no error. This exact command was run by the agent on this branch.
- [ ] Install it in a real app you own `setup`
  1. In the app folder, run `npm i -D ~/projects/smokejumper/packages/cli`
  2. Run `npx smokejumper --version`
  - You should see: It prints 0.3.0. Not run by the agent in a real app: unverified.
- [ ] Install the skill from the branch build `setup`
  1. In the app folder, run `npx smokejumper skills install`
  2. Run `npx smokejumper skills status`
  - You should see: The skill files appear in the repository and status says they are current.

### End to end on a real app

- [ ] A crawl of your dev server shows the new terminal output `manual`
  1. Start the app's dev server
  2. Run `npx smokejumper crawl http://localhost:3000 --dev-server` in a real terminal
  - You should see: A banner with version and commit, a live progress bar, then a closing box with the verdict, counts, the first fixes, the slowest pages and the report path.
- [ ] Piped output stays plain `manual`
  1. Run the same crawl with `| cat` at the end
  2. Run it again with `NO_COLOR=1` in front
  - You should see: Plain lines, no colour and no redrawn progress bar.
- [ ] The report opens on the first screen with the answers `manual`
  1. Open the report.html path the run printed
  - You should see: Under the title: the scanned URL as a large link, then one stats line (URLs, routes, screen sizes, checks, fixes, time, date). Then the verdict and the fix-first list.
- [ ] A dirty tree is marked, not blocked `manual`
  1. Change any tracked file without committing
  2. Run the crawl again
  - You should see: One warning that files are not committed; the run completes and the report shows the commit with a dirty mark.
- [ ] The app version is shown when it can be read `manual`
  1. Look at the Run details of the report
  - You should see: The app's version (from package.json or the page) or a clear 'not found'.

### The report on a phone and two browsers

- [ ] The report reads well on your phone `device`
  1. AirDrop or send the shareable smokejumper-<id>.html to your phone
  2. Open it
  - You should see: No sideways scroll; verdict and first fix visible without scrolling; tabs reachable.
- [ ] Tab labels stay whole in a half-width window `regression`
  1. Open a report on desktop
  2. Drag the window slowly from about 1200 px wide to 900 px, then to phone width
  - You should see: Every tab label stays on one line and no word breaks. When the tabs do not fit, the strip scrolls sideways with an arrow at its end.
- [ ] Day is the default and the switch remembers Night `manual`
  1. Open the report
  2. Press the Day/Night switch in the header
  3. Reload the page
  - You should see: Day first; Night after the press; Night still after the reload, with no flash of Day.
- [ ] The parachute favicon shows in Chrome and Safari `manual`
  1. Open report.html in Chrome
  2. Open it in Safari
  - You should see: The chute icon in both tabs (D319 two-browser check, never run by the agent).
- [ ] Printing uses Day `manual`
  1. Switch to Night
  2. Print preview the report
  - You should see: The preview is in Day colours and readable.
- [ ] A long catch-all route shows and copies its full path `manual`
  1. Crawl an app with a catch-all route such as /[[...path]] or a long URL
  2. Click the shortened route in Routes or Findings
  - You should see: The full path appears and a copy control copies it exactly.
- [ ] Accessibility has its own clearly marked section `manual`
  1. Open a report with axe findings
  2. Find the Accessibility section
  - You should see: Its own section; each finding shows its level, impact, element and the help link.

### Speed and the previous run

- [ ] Slow pages warn over 5 s and fail over 10 s `manual`
  1. Crawl a page or API you can slow down (for example a route that waits 6 s, then one that waits 11 s)
  - You should see: 6 s: a warning that does not fail the run. 11 s on your own site: Must fix, exit 1. 11 s on another site: a warning only.
- [ ] The second run shows what changed `manual`
  1. Run the same crawl twice, making one page heavier in between
  2. Open the Performance tab of the second report
  - You should see: A 'Since the previous run' block naming the page that got slower or heavier.

### Pages over the limit and Chrome sign-in

- [ ] A site with more than 50 pages says how many it left `manual`
  1. Crawl a site with more than 50 pages
  - You should see: One stderr line: 'page limit reached: checked 50 pages and found at least N more; raise it with --max-pages <n> (up to 1000)'. The CLI never prompts.
- [ ] Copying the Chrome sign-in works `manual`
  1. In Chrome 144+, open chrome://inspect/#remote-debugging and turn it on
  2. Run `npx smokejumper auth from-chrome test`
  - You should see: Chrome shows an Allow dialog; after Allow the state is saved with mode 0600.
- [ ] Port 9222 is used only with the flag `manual`
  1. Start Chrome with `--remote-debugging-port=9222`
  2. Run `npx smokejumper auth from-chrome test` without the flag, then with `--default-port`
  - You should see: Without the flag it exits 1 and names `--default-port`; with it, it says it is using port 9222 and copies.
- [ ] A signed-in crawl skips logout and delete paths `manual`
  1. Run `npx smokejumper crawl <url> --auth test` against your app with a test account
  - You should see: Pages behind the login are checked; stderr says it crawls signed in; the report lists the skipped logout and delete paths.

### Specs

- [ ] plan writes drafts with the legend `manual`
  1. Run `npx smokejumper plan` in the app
  - You should see: Draft spec files with a legend block at the top and `# from:` comments on each field; no spec is created by a plain crawl.
- [ ] A field you mark as yours survives a refresh `manual`
  1. Edit a draft field and mark it `# from: you`
  2. Run the AI review through the skill
  - You should see: Your field is unchanged; other draft fields may be refreshed in place.
- [ ] Approved specs and flows change only by proposal `regression`
  1. Mark one spec reviewed, run the review again
  2. Run `npx smokejumper spec proposals <run>`
  - You should see: Changes to the approved spec and any flow change are listed as proposals with an accept command; nothing was written to the spec.

### The skill in Claude Code

- [ ] The skill asks once, before the first run `manual`
  1. In Claude Code in the app, say 'QA my change'
  - You should see: One message asks whether the AI review may run and, separately, whether to draft specs for routes without one.
- [ ] A yes covers only what it names `regression`
  1. Answer 'yes, draft the specs' only
  - You should see: It drafts specs but does not send pages to the model for review. A bare 'yes' gets one question back asking which you meant.
- [ ] localhost and staging count as not public `regression`
  1. Ask it to review http://localhost:3000 and then a staging host
  - You should see: It asks for your yes before any page goes to the model.
- [ ] It asks before a signed-in crawl `regression`
  1. Ask it to check the pages behind your login
  - You should see: It asks first, recommends a test account and says what is stored and where.
- [ ] Both AI tabs fill after a QA run `regression`
  1. Let the skill finish a QA run with the review
  2. Open the report's Review and Anomalies tabs
  - You should see: Review lists suggestions and the routes reviewed and left out; Anomalies lists flagged numbers with their cites. The AI line counts reviewed routes correctly.

### Run log, run ids and PR comments

- [ ] The run log lists and sorts runs `manual`
  1. Run `npx smokejumper logs`
  2. Run `npx smokejumper logs show --slowest 5`
  - You should see: A list of your runs; the slowest passes of the last run, with no header, cookie or page text in the lines.
- [ ] The computer name can be left out `regression`
  1. Run a crawl with `SMOKEJUMPER_RUN_ID_HOST=0` in front
  2. Run one with `SMOKEJUMPER_RUN_ID_HOST=yes`
  - You should see: First: the run id and shareable file name have no computer name. Second: exit 2 listing the accepted values.
- [ ] The PR comment shows the new lines `manual`
  1. On a test PR in a repo with GITHUB_TOKEN set, run `npx smokejumper comment`
  - You should see: The four levels, one line for commit and dirty state, one for the app version, one for the AI review; no secret in it.
- [ ] git-lfs files read as not compared `regression`
  1. In a repo using git-lfs, edit an LFS file without committing
  2. Run `npx smokejumper run --changed`
  - You should see: One warning that N git-lfs files were not compared; the report says the same. Needs git-lfs installed (not tested by the agent).

### Site, videos and the package

- [ ] The showcase site reads well `device`
  1. Open the site preview artifact link from the PR on desktop and on your phone
  - You should see: The 3D hero runs smoothly; every capture frame shows a real screenshot or the CLI video; install shows the skill and the CLI side by side.
- [ ] The Try it page is enough to get started `manual`
  1. On the site preview, press Try it in the top bar
  2. Follow its four steps in one of your apps, on desktop
  3. Do the clean-up steps in the order shown, in a throwaway copy of the app
  4. Open the same page on your phone
  - You should see: Every command copies and works as written, the prompts do what the page says, and Overview takes you back. Clean-up deletes the saved sign-in first and never a folder you had before. The skill step installs 0.3.0 only after the release; before that, use the local build link on the page.
- [ ] Both videos look and sound right `manual`
  1. Open `~/projects/smokejumper/.scratch/videos`
  2. Watch `smokejumper-0.3.0-teaser.mp4`
  3. Watch `smokejumper-0.3.0-walkthrough.mp4`
  - You should see: The voice is clear over the music, every claim matches what you saw above, and 0.4.0 is marked planned. Nobody has listened yet.
- [ ] The npm package holds only what should ship `manual`
  1. Run `cd ~/projects/smokejumper/packages/cli`
  2. Run `npm pack --dry-run`
  - You should see: About 18 files: dist, the bundled skill, README and licence; no .scratch, plans, fixtures or site.

### If something fails

Send back the item text, what you saw instead, the command you ran, and the path of report.html or a screenshot. For a CLI problem, add the output of `smokejumper logs show` for that run.
