<!-- written by make-explainer build --md; rebuilt on every build, so edit the spec, not this file -->
# smokejumper 0.5.0: what a person must still try

Manual checks for the accuracy release that tests and headless browsers could not cover

## Try 0.5.0 on your own app before merging

**What's in this branch.** Fewer false alarms: one wide element is one problem, the accessibility scan causes no console errors of its own, a carousel with arrows is not clipped text, and a slow page fails only when it is slow twice. A new `layout` check gives tips about covered and spilled content. Crawls skip links that act and obey `robots.txt` on a site that is not yours. A click that opens a new tab is followed, and steps prefer a control over plain text. The AI review has a visual pass, shorter packs and several answer files. The report names the element and the amount on each card, groups equal findings, and has a phone layout for the Review tab.

**From the review cycle:** the second load of a slow page never visits a sign-out or delete address, scan time limits of 10 s and 5 s, secrets in more address parts are hidden, and an ignore entry saved with 0.4.0 still applies.

**Already covered:** the unit and browser tests, `eval` on both practice apps, and crawls of fourteen public sites without sign-in. So this list holds only what needs your app, your sign-in, a real phone or your eyes.

### Start here: the branch build

`<repo>` is the folder where this branch is checked out.

- [ ] Build the branch CLI and install it in an app you own `setup`
  1. Run `cd <repo>`, then `npx -y pnpm@12.23.0 install` and `npx -y pnpm@12.23.0 build`
  2. In the app folder, run `npm i -D <repo>/packages/cli`
  3. Run `npx smokejumper --version`
  - You should see: It prints 0.5.0. The agent ran the build and the version command, not the install in an app of yours.

### One full pass on your app

- [ ] Crawl an app you know well
  1. Start the app
  2. Run `npx smokejumper crawl <its address>`
  3. Open the `report.html` it names
  - You should see: Every Must fix problem is one you agree with. A false one is the most useful thing you can send back.
- [ ] Compare with an earlier 0.4.0 run `regression`
  1. Use an app that has 0.4.0 runs in `.smokejumper/runs/`
  2. Crawl it with 0.5.0
  3. Open the Compare tab
  - You should see: The accessibility problems of before are not all shown as fixed and new again.
- [ ] Your ignored findings stay ignored `regression`
  1. Use a project with a `smokejumper/ignore.json` from 0.4.0
  2. Crawl it
  - You should see: What you ignored is still under Ignored.
- [ ] Crawl with a sign-in `regression`
  1. Run `npx smokejumper auth from-chrome --help` and save your sign-in as it says
  2. Run `npx smokejumper crawl <address> --auth <name>`
  - You should see: You are still signed in afterwards, in the app and in Chrome. No page signed you out.
- [ ] Look for a secret in the report `regression`
  1. Open an app page whose address holds a token, a pass or a ticket
  2. Crawl from it and search the report for that value
  - You should see: The value is not in the report.

### Your own journeys

- [ ] Run the journeys you already have `regression`
  1. Use a project with accepted specs from 0.4.0
  2. Run `npx smokejumper run`
  - You should see: Each journey ends as it did before. A form or a wizard moves on by exactly one step per click.
- [ ] Read a step that says it was not pressed
  1. Open the report of a run whose step ends with `so it was not pressed`
  - You should see: The picture shows the thing it names over the button. If the button was free, send the report back. None in your runs: skip this.

### The AI review

- [ ] Ask your agent for a review
  1. In Claude Code, in the app folder, ask "review the site like a manual tester"
  - You should see: It asks before it sends pages of an address that may be public. It does the visual pass without being told.
- [ ] Read the three suggestions on the Overview
  1. Open the report after the review
  - You should see: They stand under the fix list, are marked as advisory, and are worth your time.
- [ ] Read a finding that names several pages
  1. After a review, look in the Review tab for a finding that says "Also on"
  2. Open two of the pages it names
  - You should see: The same fault is on each of them, and nothing you read about one page is missing. None in your report: skip this.

### The report on real screens

- [ ] Open the shareable copy on your phone `device`
  1. Send `smokejumper-<run id>.html` to your phone
  2. Open the Overview, Findings and Review tabs
  - You should see: Nothing runs off the edge, titles are whole, and you can tap everything.
- [ ] Read a layout tip
  1. Find a tip named "Something covers this content" or "Content runs into the next block"
  - You should see: The picture shows what the words say. None on your app: skip this.
- [ ] Read the Review tab with VoiceOver `device`
  1. Press Command+F5 on the Mac
  2. Move through the Review tab at a narrow window width
  - You should see: The order you hear matches the order you see. The agent did not check this.

### The site and the release

- [ ] Read the Tested section on the site
  1. Run `cd <repo>/site`, `npm run build`, then `npm run preview`
  2. Open the address it prints and go to Tested
  - You should see: You are happy to have these fifteen site names (one refused), the score, the results of the five new sites and the limits in public. It goes live when you merge.
- [ ] Read the 0.5.0 block of the README
  1. Open `<repo>/README.md`, section "What changed"
  - You should see: The words fit what a user will notice.
- [ ] Merge and publish in one sitting
  1. Follow "The 0.5.0 release" in `<repo>/docs/releasing.md`
  - You should see: `npm view smokejumper@0.5.0 version` prints 0.5.0, and the Try it page of the site pins 0.5.0.

### If something fails

Send back the item text, what you saw instead, the command you ran, and the path of report.html or a screenshot. For a CLI problem, add the output of `smokejumper logs show` for that run.
