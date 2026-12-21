<!-- written by make-explainer build --md; rebuilt on every build, so edit the spec, not this file -->
# smokejumper 0.4.0: what a person must still try

Manual checks for feat/v0.4 that tests and headless browsers could not cover

## Try 0.4.0 on a real app before merging

**What's in this branch.** `init` writes a config with every setting, commented out at its default, and a command finds it from any folder of the project. Commands end with what to do next. The report has a Run setup fold (config, flags, git state) and a Compare tab, and `compare` and `history` work with any earlier run. Six slash commands for the skill. The follow-ups of 0.3.0, the split of long functions, the docs, the site and its new How it works page. The skill answers questions about earlier runs and installs with npm when pnpm or Yarn is missing.

**Review-cycle fixes** (tagged regression): a run you choose shows on the page also when it is older than the ten newest; a problem is called fixed only when the later run looked for it, inside a flow too; a page or a request that crossed the failing limit is one problem, and a page that starts to fail is named; a hint repeats the flags and the limits of what you just ran; nothing is written through a linked `.claude` folder; an install with strict peer checks has nothing to conflict with; an unedited skill copy of an older release is updated; page text saved for a model shows hidden characters.

**Already covered by automation:** typecheck and build, 11,912 unit tests and 1,271 browser tests (3 skipped in all), `eval` with 100 percent recall, 0 false positives and 0 model calls on both fixture apps, the site checks, and four review rounds with nothing critical or high open. Not covered: a real app, a real phone, Safari, Windows, a live agent session.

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
  1. Remove the `// ` in front of `viewports` and set `[375]`
  2. Run `npx smokejumper crawl <your address> --dev-server --max-pages 10`
  - You should see: The crawl uses one screen size. The end of the output tells you what to do next, and that advice makes sense for the result.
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
- [ ] Compare with any older run `regression`
  1. Run `npx smokejumper runs`, copy the oldest name
  2. Run `npx smokejumper compare --with <name>`, then `npx smokejumper report`
  - You should see: The report opens with that run chosen, also when it is older than the ten newest.

### The report on real screens

- [ ] Run setup, open
  1. Open `Run setup` under the header
  - You should see: You see the config file, the settings that differ from the default first, the flags you typed, the commit, the branch and your uncommitted files. No password, key or home path.
- [ ] Read the page before you share it
  1. Open the shareable copy (`copy` in the closing box) and look for file names you would not send
  - You should see: You are fine with the names it shows. This is decision P35: say so if you want a count only.
- [ ] The numbers agree `regression`
  1. Read Must fix in the page header, then the row This run in the table Earlier runs on the Compare tab
  - You should see: Both are the same number. The closing box of the terminal can say more: it counts findings, not problems (P39).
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
  - You should see: The config file loads. The tests pass on Node 22.18 in CI; these two commands were not typed there by hand.

### The site

- [ ] Look at the three pages
  1. Run `cd <repo>/site`, then `npm run build` and `npm run preview`
  2. Read the Compare and history part and the Install part
  3. Open the Try it page and the How it works page
  - You should see: The words are yours to approve. The three new pictures show real output.
- [ ] On a phone `device`
  1. Open the preview at phone width or on a phone, and use the Sections menu
  - You should see: The menu opens, jumps, and closes.
- [ ] The clean-up on the Try it page
  1. In a throwaway copy of an app, follow Leave the repo clean from the top
  - You should see: Nothing you had before smokejumper is gone.
- [ ] Read How it works as an engineer
  1. Open How it works from the menu, and follow one crawl from the prerequisites to the files on disk
  - You should see: The diagrams and the folder tree match what you know of the tool.

### Before the release

- [ ] Read the owner's log
  1. Open the log of the overnight decisions (its path is in the final report; it is not in the repository)
  - You should see: You agree with the calls, or you say which to change.
- [ ] Decide P35 to P39
  1. Open `<repo>/docs/decisions-pending.md`, last five rows
  - You should see: Each has your answer or keeps its default.

### If something fails

Send back the item text, what you saw instead, the command you ran, and the path of report.html or a screenshot. For a CLI problem, add the output of `smokejumper logs show` for that run.
