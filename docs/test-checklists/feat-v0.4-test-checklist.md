<!-- written by make-explainer build --md; rebuilt on every build, so edit the spec, not this file -->
# smokejumper 0.4.0: what a person must still try

Manual checks for feat/v0.4 that tests and headless browsers could not cover

## Try 0.4.0 on a real app before merging

**What's in this branch.** The config is a YAML file, `smokejumper.config.yaml`: `init` writes it with every setting, commented out at its default, `${NAME}` reads an environment variable, and a command finds it from any folder of the project. An old `smokejumper.config.ts` is never run: a command stops and says so. Commands end with what to do next. The Overview of the report shows how the run was set up (config file, every setting, flags, git state). A Compare tab has charts, and `compare` and `history` work with any earlier run. Six slash commands for the skill.

The follow-ups of 0.3.0, the split of long functions, the docs, the site and its new How it works page. The skill answers questions about earlier runs and installs with npm when pnpm or Yarn is missing. Every run scans its own numbers with no model, a failed request says why, layout problems show a marked picture, accessibility is Should fix by default, and names carry the user name in place of the computer name.

The copy to send holds its screenshots and logs, and `report --zip` packs a run. `exclude` leaves pages out. A finding can be ignored from the report, with a command or, under `report --live`, with one click. Four named screen sizes are the default. A card shows the page you filtered to.

Compare says when a run passes because it checked less: a page left out, a step, an expectation or a budget taken out of a spec, a problem accepted in the baseline or ignored. It shows the changed lines of the specs and the settings, and names each problem that is gone without being fixed. The verdict does not change.

**Review-cycle fixes** (tagged regression): a run you choose shows on the page also when it is older than the ten newest; a problem is called fixed only when the later run looked for it, inside a flow too; a page or a request that crossed the failing limit is one problem, and a page that starts to fail is named.

Also fixed: a hint repeats the flags and the limits of what you just ran; nothing is written through a linked `.claude` folder; an install with strict peer checks has nothing to conflict with; an unedited skill copy of an older release is updated; page text saved for a model shows hidden characters.

And: a request that the browser cancelled after a 200 is not called failed; a lost or refused sign-in, unread links of a start page and a browser that does not start no longer end in a pass; an ignore rule hides only what it matches; known secrets are masked in every text of a run; a pull request comment never shows a folder name that came from an environment variable; a config that is too large or is not a plain file is refused.

**Already covered by automation:** typecheck and build, 14,810 unit tests and 1,536 browser tests (3 skipped in all), `eval` with 100 percent recall, 0 false positives and 0 model calls on both fixture apps, the site checks, and reviews of both releases and of their fixes, with every critical and high finding fixed. Not covered: a real app, a real phone, Safari, Windows, a live agent session.

### Start here: the branch build

`<repo>` is the folder where this branch is checked out.

- [ ] Build the branch CLI `setup`
  1. Run `cd <repo>`
  2. Run `npx -y pnpm@12.23.0 install`, then `npx -y pnpm@12.23.0 build`
  - You should see: The build ends with no error. The agent ran this exact build.
- [ ] Install it in a real app you own `setup`
  1. In the app folder, run `npm i -D <repo>/packages/cli`
  2. Run `npx smokejumper --version`
  - You should see: It prints a version. It is 0.4.0. Not run by the agent in a real app: unverified.
- [ ] Install it in a strict pnpm project `regression`
  1. In a project with `strictPeerDependencies: true` in `pnpm-workspace.yaml`, run `pnpm add -D <repo>/packages/cli/smokejumper-0.4.0.tgz` after `npx -y pnpm@12.23.0 pack` in `<repo>/packages/cli`
  - You should see: No `ERR_PNPM_PEER_DEP_ISSUES`. The agent tried 12 small projects on pnpm 9, 10 and 12, not a real one.

### From nothing to a comparison

The main flow, on your own app, with its dev server running.

- [ ] Make a config
  1. In an app with no smokejumper config, run `npx smokejumper init`
  2. Open the config file it names
  - You should see: Every setting is there, commented out at its default, with a line that says what it does. You can tell what to change without opening the docs.
- [ ] Change one setting
  1. Remove the `# ` in front of `viewports` and set `[375]`
  2. Run `npx smokejumper crawl <your address> --dev-server --max-pages 10`
  - You should see: The crawl uses one screen size. The end of the output tells you what to do next, and that advice makes sense for the result.
- [ ] Bring an old config over
  1. In a project with a `smokejumper.config.ts`, run `npx smokejumper runs`
  2. Run `npx smokejumper init`, copy your settings into the new file, and run the first command again
  - You should see: The first command stops and says that configs are YAML since 0.4.0. `init` writes the new file and leaves the old one. You can copy the settings over with the table in `docs/config.md`.
- [ ] Read an address from the environment
  1. Set `baseURL: ${PREVIEW_URL}` and run `npx smokejumper routes` without the variable
  2. Run it again as `PREVIEW_URL=<your address> npx smokejumper routes`
  - You should see: The first run stops and names the setting and the variable. The second one works.
- [ ] Get help from your editor
  1. Install the YAML extension of your editor
  2. In the config, point the first line at `packages/cli/config.schema.json` of this repo, since its own address works only after the publish
  3. Type a new setting
  - You should see: The editor offers the setting names and marks a wrong one.
- [ ] Run from a subfolder
  1. Go two folders down in the app
  2. Run `npx smokejumper runs`
  - You should see: It prints `config: ` with the path of the file above, and lists the run you just made.
- [ ] Fix one finding, break something else, crawl again
  1. Fix one Must fix, add a dead link to a page, and run the same crawl
  - You should see: The closing box has one `compare:` line with what is new and what is fixed.
- [ ] Read the comparison in the report
  1. Run `npx smokejumper report`
  2. Open the Compare tab
  - You should see: Your fix is under Fixed, the dead link is under New, and nothing you did not touch is called fixed.
- [ ] Crawl fewer pages `regression`
  1. Run the crawl again with `--max-pages 3`, then open the Compare tab
  - You should see: Problems of the pages it did not visit are under Not checked in this run, and not under Fixed.
- [ ] Turn a failing run green without a fix
  1. Write a spec for a page that has a Must fix, and run `npx smokejumper run`: it fails
  2. Add that page to `exclude` in the config, or run `npx smokejumper baseline`, and run again
  3. Read the terminal, then the Overview and the Compare tab
  - You should see: The run passes, and all three places say why: `Passes now, but it checked less than the earlier run`, or that the problem was accepted in the baseline. The problem is named under Not fixed, and not failing now. It is never under Fixed.
- [ ] See what was taken out of a spec
  1. Delete one step, one `expect` line or one budget from a spec, and run it again
  2. Open Compare
  - You should see: The headline says what is checked less. The spec is listed with the lines that were taken out and put in. You can tell in one look that a test was removed.
- [ ] A normal change draws no alarm
  1. Rename a spec file, add a page, or change the purpose of a spec, and run again
  - You should see: No headline about checking less. The change is listed under the lines that took nothing away.
- [ ] Compare with any older run `regression`
  1. Run `npx smokejumper runs`, copy the oldest name
  2. Run `npx smokejumper compare --with <name>`, then `npx smokejumper report`
  - You should see: The report opens with that run chosen, also when it is older than the ten newest.

### The report on real screens

- [ ] How this run was set up
  1. On the Overview, open `How this run was set up`
  - You should see: You see the config file, the settings that differ from the default first, then every setting with its value, the flags you typed, the commit, the branch and your uncommitted files. No password, key or home path.
- [ ] A failed request says why `regression`
  1. Crawl a page of your app that has a failing request, then open the Network tab
  2. Click `Show the failed requests`
  - You should see: Only the requests that failed are listed, each with a reason you understand. A request that the browser cancelled after a 200 is in its own line at the end and is not called a failure.
- [ ] A layout problem shows where it is
  1. Make an element wider than a phone screen, crawl the page, open its finding on the Findings tab
  - You should see: The picture is open. A box is round your element, and a dashed line shows where the screen ends.
- [ ] Read the Anomalies tab
  1. Open the Anomalies tab after any crawl of five pages or more
  - You should see: It lists the numbers that stand out, or says that nothing does. The hints are worth reading for your app: say so if they are noise.
- [ ] Accessibility no longer fails the run
  1. Crawl a page with a missing label or low contrast and no other problem
  2. In the config, set `gate: true` under `checks`, `a11y`, and crawl again
  - You should see: First run: the problem is Should fix and the run passes. Second run: it is Must fix and the run fails.
- [ ] Send one file
  1. Copy `smokejumper-<run id>.html` alone to another folder and open it there
  2. Open a picture and a request log, then the list Files in this copy
  - You should see: Pictures and logs open with no other file beside it. You are fine with the screens and the file names it shows (P35). The size of the file suits your way of sending.
- [ ] The numbers agree `regression`
  1. Read Must fix in the page header, then the row This run in the table Earlier runs on the Compare tab
  - You should see: Both are the same number. The closing box of the terminal can say more: it counts findings, not problems (P39).
- [ ] Read the pull request comment
  1. In a repository of yours with an open pull request, run `GITHUB_TOKEN=$(gh auth token) npx smokejumper comment --repo <owner>/<name> --pr <number>`
  - You should see: The comment says what is new and fixed, and says so when the run checked less than an earlier one. The agent never posted one to a real pull request: unverified.
- [ ] On a phone `device`
  1. Send the shareable copy to a phone and open it
  2. Swipe the row of tabs, open Compare, change the run in the list
  - You should see: The arrow shows that the tabs go on, nothing scrolls sideways, and the list works with a thumb.
- [ ] In Safari `device`
  1. Open the same file in Safari on the Mac, in Day and in Night mode
  - You should see: The fold, the tabs and the list work, and all text can be read.
- [ ] Print it
  1. Print the report to a PDF from the browser
  - You should see: The comparison on the paper is the one that was chosen.
- [ ] Filter by a page `regression`
  1. On Findings, filter by a page that is not the first one a problem was seen on
  - You should see: Each card shows the message, picture and logs of that page first, and then Also on, with the other pages.
- [ ] Charts on Compare
  1. With three runs or more, open Compare in Day and in Night mode, and choose another run
  - You should see: The charts are easy to read, follow the chosen run, and agree with the tables under them.

### Leave out, ignore, send

New settings. Use the same app.

- [ ] Leave pages out
  1. In the config, add `exclude:` and under it `  - /admin/**`, with a path of your app
  2. Run the crawl again, then open Compare
  - You should see: The pages are not visited, the run says how many were left out, and their old problems are Not checked, never Fixed.
- [ ] Ignore from the page
  1. Click Ignore on a finding, type a reason, copy the command and run it
  2. Crawl again
  - You should see: The command runs as pasted. The finding is hidden with your reason, the run no longer fails for it, and `smokejumper/ignore.json` has one entry you can read in a review.
- [ ] Ignore with one click
  1. Run `npx smokejumper report --live`, ignore a finding on the page, then undo it
  2. Press Ctrl+C in the terminal
  - You should see: The page says that it saved, `ignore.json` changes both times, and the page stops working after Ctrl+C.
- [ ] The default screen sizes
  1. Crawl with no `viewports` in the config
  2. Then set `viewports: [phone, macbook-16]` with names from `docs/config.md`
  - You should see: First: phone, tablet, 16-inch Windows laptop and 16-inch MacBook Pro. Then: only the two you listed. The report uses the names.
- [ ] Pack a run
  1. Run `npx smokejumper report --zip` and unpack the file
  - You should see: It holds the report, pictures and logs, and no `traces` folder.
- [ ] Look for your own secrets
  1. Run with a header that your app needs, set in `http.headers` with a made-up value where you can
  2. Search the text of the copy to send and of the unpacked zip for that value
  - You should see: It is found nowhere in the text. Pictures, page addresses that hold it as part of the route, and browser traces are not masked: look at the pictures yourself.
- [ ] A signed-in run
  1. Crawl with a saved sign-in: `npx smokejumper crawl <your address> --auth <name>`
  2. Then make the sign-in invalid (sign out everywhere) and crawl again
  - You should see: First: the run says that the copy shows what the signed-in session saw. No page signs you out or deletes something, and no icon is missing that matters to you. Second: the run fails or is INCOMPLETE. It never passes.

### Speed over time

- [ ] A trend
  1. Make four runs of the same app, then open the Performance tab
  2. Run `npx smokejumper history --route <a page>`
  - You should see: The page is set against its own earlier runs from the fourth run on. The numbers of the terminal and the page agree.

### Claude Code and other agents

No test can start a real agent session.

- [ ] Install the slash commands
  1. In the app, run `npx smokejumper skills install`
  2. Start Claude Code there and type `/smokejumper`
  - You should see: Six commands are listed: `/smokejumper-setup`, `-qa`, `-crawl`, `-ai-review`, `-compare` and `-specs`.
- [ ] Run one
  1. Change a page, then type `/smokejumper-qa`
  - You should see: It follows the skill: it names what it will run, asks before anything goes to a model, and stops after that job.
- [ ] Give one an address
  1. Type `/smokejumper-crawl http://localhost:<port>`
  - You should see: The address you typed is the one it crawls. The agent never saw `$ARGUMENTS` filled in by a real session: unverified.
- [ ] As a plugin
  1. Start Claude Code with `claude --plugin-dir <repo>` in another app
  2. Type `/smokejumper:`
  - You should see: The same six jobs are listed as `/smokejumper:qa` and so on. Unverified by the agent.
- [ ] Keep your own edit
  1. Edit `.claude/commands/smokejumper-qa.md`, then run `npx smokejumper skills install` again
  - You should see: It says that the file was skipped, and your edit is still there.
- [ ] In Codex
  1. In Codex, type `$smokejumper crawl http://localhost:<port>`
  - You should see: It does the crawl job of the skill. Unverified by the agent.
- [ ] Ask about two runs
  1. In an app with two runs, ask your agent `did my fix work, and did I break anything?`
  - You should see: It answers from `smokejumper compare`, and calls a problem of a page that was not visited not checked, never fixed.
- [ ] Set it up with no pnpm
  1. In a pnpm project, on a computer with no pnpm, ask your agent to set up smokejumper
  - You should see: It asks once, offers npm, says what npm writes, and installs nothing before your yes.

### The terminal

- [ ] Hints are quiet where they should be
  1. Run any command with `--quiet`, with `--json`, and with `CI=true` in front
  - You should see: No hint in any of the three.
- [ ] Hints you can paste `regression`
  1. After a failing run, paste each command it offers
  - You should see: Each one runs, and does what its reason says. A word in `<...>` is yours to fill in.
- [ ] No model means no model `regression`
  1. Run `npx smokejumper run --no-model` in an app that has a page with no spec
  - You should see: If it offers `plan`, the command has `--no-model` too.
- [ ] On Windows `device`
  1. In PowerShell, run `npx smokejumper init` and a crawl
  - You should see: The config search, the box and the hints work. No Windows computer was used for this branch: unverified.
- [ ] On Node 22.18
  1. With Node 22.18, run `npx smokejumper init`, then `npx smokejumper routes`
  - You should see: The config and a TypeScript sign-in script load. The tests pass on Node 22.18 in CI; these two commands were not typed there by hand.

### The site

- [ ] Look at the three pages
  1. Run `cd <repo>/site`, then `npm run build` and `npm run preview`
  2. Read the Compare and history part and the Install part
  3. Open the Try it page and the How it works page
  - You should see: The words are yours to approve. Every picture shows real output of 0.4.0.
- [ ] On a phone `device`
  1. Open the preview at phone width or on a phone, and use the Sections menu
  - You should see: The menu opens, jumps, and closes.
- [ ] The clean-up on the Try it page
  1. In a throwaway copy of an app, follow Leave the repo clean from the top
  - You should see: Nothing you had before smokejumper is gone.
- [ ] Read How it works as an engineer
  1. Open How it works from the menu, and follow one crawl from the prerequisites to the files on disk
  - You should see: The diagrams and the folder tree match what you know of the tool.
- [ ] Read the config guide
  1. On the built site, open How it works and go to The config
  2. Copy two of the examples into a config of your own
  - You should see: You find what you need without the docs, and the examples load.

### Before the release

- [ ] Read the owner's log
  1. Open the log of the overnight decisions (its path is in the final report; it is not in the repository)
  - You should see: You agree with the calls, or you say which to change.
- [ ] Decide P35 to P40
  1. Open `<repo>/docs/decisions-pending.md`, last six rows
  - You should see: Each has your answer or keeps its default.

### If something fails

Send back the item text, what you saw instead, the command you ran, and the path of report.html or a screenshot. For a CLI problem, add the output of `smokejumper logs show` for that run.
