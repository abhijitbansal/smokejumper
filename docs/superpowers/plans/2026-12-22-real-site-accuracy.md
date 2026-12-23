# Real-site accuracy: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:test-driven-development and `.agents/skills/test-quality/SKILL.md` for every task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** On sites it was never tuned on, smokejumper reports fewer false and repeated problems, finds more of what a person sees, and is easier to set up.

**Why:** 0.4.0 was run on five public sites (60 pages, 4 widths, 2 crawls) and scored 55 of 100 by two independent reviewers. Of 21 problems that failed a run, 10 were real, 5 repeated another one and 6 were false. It named about 26 percent of the problems a person listed from the same pages. Site names stay out of this repository: it is public.

**Architecture:** Four workstreams with separate files, built in parallel worktrees and merged in the order W1, W2, W3, W4. Checks get more exact (W1), the crawl and the flows get safer and say why (W2), the packs for an agent get smaller and gain a picture-by-picture visual pass (W3), and the report says what and how much (W4).

**Tech stack:** TypeScript, Playwright, axe-core, vitest. No new dependency.

## Global constraints

- `docs/DECISIONS.md` is binding. Each task that changes one names it. Decision numbers are reserved per workstream: W1 D429 to D434, W2 D435 to D440, W3 D441 to D445, W4 D446 to D449. Append entries in the file's style, stating what they change.
- Package graph of AGENTS.md. `checks` never imports `ai`. Libraries export source.
- Every check rule ships with a page that triggers it and at least one that must not, in `packages/checks/test/fixtures/pages/<check>/`.
- `eval` stays at recall 100 percent, 0 false positives and 0 model calls in both modes. Fix the check, never the expectation. Only the lead runs `eval`.
- The report schema stays `schemaVersion: 1`. An additive or changed field gets a migration note in `docs/report-schema.md`.
- A changed command, flag, config key or help text changes the docs, `scripts/skill-commands.ts` and the generated references in the same commit.
- Unknown flags and keys stay errors that list the accepted ones (exit 2). No prompts.
- Each workstream adds one changeset, `.changeset/accuracy-w<N>.md`, for `smokejumper`, `minor`, in words for a user. The builders do not set the version: the lead does, in the release commit (Release 0.5.0 below).
- Conventional commits, no attribution trailer, named files only.
- Fixture pages are generic. No real site, brand or copied markup.

## Review focus

1. A page whose only wide element is a real defect inside a fixed or carousel-like box: it must still be reported once, not silenced (W1, tasks 2 and 3).
2. A page that is slow twice: it must still fail the run (W1, task 4).
3. A robots.txt that is missing, is HTML, is huge, or disallows everything on the user's own site: the crawl must not end up empty without saying so (W2, task 2).
4. A flow click that opens a new tab on another origin or on a sign-out path: the guards must hold there too (W2, task 4).
5. An `ignore` entry or a compared run written by 0.4.0 under the old accessibility grouping: it must not silently stop matching (W1, task 6).

---

## W1. Checks: fewer false and repeated problems

Files: `packages/checks/**`, `packages/core/src/findings.ts`, `packages/core/src/report-builder.ts`, `packages/core/src/types.ts`, `packages/spec/src/perf.ts` only if a rule list needs it, `docs/checks.md`.

### Task 1: the accessibility scan causes no request

- [ ] Test (`a11y.browser.test.ts`): a page with a stylesheet from a second loopback origin and the header `Content-Security-Policy: connect-src 'self'`. After the pass, `console` has no finding and the second origin saw exactly one request for the stylesheet. Must fail first.
- [ ] In `runAxe` pass `preload: { assets: ['media'] }`. Plain `preload: false` would also turn off the media preload that `no-autoplay-audio` (tag `wcag2a`) uses. A second test keeps that rule working: a page with an autoplaying audio element longer than 3 s gives the same result before and after.

### Task 2: one sideways scroll, named by its cause (amends D64)

Rules for `page-scroll` candidates in `overflow.ts`, in this order:
1. An element inside a `position: fixed` ancestor never widens the page: skip it (today only the fixed element itself is skipped).
2. A candidate inside a `button`, `a[href]`, `[role=button]` or `summary` stands for that control: use the control, once. A form control is no longer skipped when it is itself what reaches past the edge.
3. Controls and elements with the same tag and the same class list are one candidate: the first in document order, with `details.sameKind` = how many more.
4. When no candidate is left, name the element with the largest right edge that is not fixed, not clipped and not in a scroll container, whatever its kind (a table, `pre`, `img`). Only when there is none is it `html`.

- [ ] Trigger pages: (a) two arrow buttons of one class, 7 px over at 375, each holding two inner spans that also reach over, under a fixed header whose bar is as wide as the page: exactly one finding, its selector is the first button, `sameKind: 1`; (b) a table 954 px wide: the finding names the table; (c) two elements of different classes: two findings.
- [ ] Must not: a fixed bar alone wider than the viewport by its child, when the page does not scroll.

### Task 3: a carousel with arrows does not clip its text (amends D22)

- [ ] `clipCandidates` skips a box when the box or one of its two nearest ancestors holds a visible control whose accessible name or class matches `/\b(next|prev|previous|forward|back)\b/i`, or when the box has `scroll-snap-type` other than `none`. Trigger page: the same clipped cards with no such control still give a finding. Must-not page: with a next button.

### Task 4: a slow page is measured twice (amends D307)

- [ ] When the first load is over `perf.slowFailMs`, load the same URL once more in a fresh page of the same context, under the same guards and routes, with a timeout of `slowFailMs` plus 5 s. The lower time counts. Under the fail limit it becomes the `warn` band and the message says `took 10.7 s, then 2.0 s on a second load`. Over it both times it gates and says both times. `details.secondMs` holds the second one.
- [ ] No second load for a page the first pass did not finish, on a dev server, or when the run is out of time.
- [ ] `slow-request` leaves out the page's own document when `slow-load` reports the page. Other slow requests are untouched.
- [ ] Tests with a loopback server that answers slowly once, then fast; slowly twice; and limits set low by config so no test waits more than 2 s. No margin under 1 s.

### Task 5: advisory findings that mean something

- [ ] Request audits read only `http:` and `https:` URLs: a `blob:` or `data:` address gives no perf finding.
- [ ] `color-contrast` findings carry `details.contrast = { ratio, needed, fg, bg }` from axe's `any[0].data`, and the message ends with `(3.2:1, needs 4.5:1)`.
- [ ] `landmark-unique`, `region` and `scrollable-region-focusable` get severity `low`; `security/missing-headers` stays `info` or `low` as it is. The mapping is one table in `a11y.ts` with a reason per row. `checks.a11y.gate` still gates critical and serious ones by axe's impact, so nothing that gated stops gating: assert that.

### Task 6: accessibility problems grouped as one fix (amends D157)

- [ ] `ruleOf` in `report-builder.ts` stays the rule id. The target part of the `groupKey` for source `a11y` becomes `a11yShape(finding)`: for `color-contrast` with `details.contrast` it is `fg on bg`; for every other rule it is the selector with ids, attribute values, `:nth-child(n)`, digits and hashes folded to `*`, last three compound parts only.
- [ ] The fingerprint does not change: baselines and page-level ignores hold. Pin a literal fingerprint from before.
- [ ] `ignore --everywhere` entries and comparisons made under the old key: a finding also carries `details.oldGroupKey` for one release, `ignore-apply` accepts either key, and `compare` pairs a problem of an older report by fingerprint. Tests for both.
- [ ] Migration note in `docs/report-schema.md`.

### Task 7: new check `layout`, advisory (new decision)

Source id `layout`, severity `medium`, `gating: false` always, on by default, `checks.layout.ignore` like the others. Measured at every width after the settle, twice 1 s apart like `overflow`, at most 10 findings per rule per page.

- `covered`: a `position: fixed` or `sticky` box that is opaque, visible and at least 40 px high and wide lies over visible text or a control of the page (`elementFromPoint` at the centre and the four inner corners of the covered element's rect returns the box or its child for at least three of five points). Not reported: a bar that spans at least 90 percent of the width and touches the top edge and is at most 20 percent of the height; a dialog with `aria-modal="true"` or a backdrop over the whole viewport; an element that is less than half inside the viewport. One finding per box, naming up to three covered texts.
- `spills`: text or a control of an in-flow block reaches more than 8 px below or beside its own block's border box and into the border box of the block's next sibling, where both are visible and neither is absolutely positioned or transformed. One finding per block shape (same tag and class list), with `details.sameKind`.
- [ ] Trigger and must-not pages for each rule and for each exclusion above.
- [ ] Schema, categories (`layout`), `docs/checks.md`, compare tables (`looked.ts`, `scope.ts`) and the config key follow the way `security` was added (D280 to D292).

---

## W2. Crawl and flows: safer, and clear about what did not run

Files: `packages/spec/src/config*.ts`, `packages/core/src/run-crawl.ts` and `redact.ts`, `packages/ai/src/**`, `packages/core/src/run-counts.ts`, `packages/report/src/junit.ts` and `markdown.ts`, `packages/cli/src/commands/{crawl,plan-ingest*,plan-pack}.ts`, `packages/cli/src/exclude.ts`, `docs/{cli,config,specs}.md`.

### Task 1: leave out links by their query

- [ ] `crawl.excludeQuery`: a list of parameter names, default `['add-to-cart', 'addtocart', 'add_to_cart', 'remove_item', 'action', 'delete']`, matched exactly and case-insensitively. A list in the config replaces the default. A link with one of them is neither visited nor requested by the link check, in every command. The report's left-out block counts them.
- [ ] Test with a loopback server that counts hits on `/?add-to-cart=5` from a link: 0, while the plain product link is checked.

### Task 2: robots.txt

- [ ] `crawl.robots: 'auto' | 'respect' | 'ignore'`, default `auto`: respected in an anonymous crawl of a site that is not the config's `baseURL`, ignored elsewhere. `--ignore-robots` for one run.
- [ ] A small parser in `packages/core/src/robots.ts`: groups for `smokejumper` or `*`, `Allow` and `Disallow` with `*` and `$`, the longest match wins, `Allow` wins a tie. Read once per origin, 5 s, at most 500 KB, only `text/plain`; anything else means no rules.
- [ ] The start URL is always visited. When rules leave out every other page, a warning says so and names the flag.

### Task 3: one page for `/x` and `/x/`

- [ ] In a crawl the two are one URL when both return the same final path or only one is linked: the first seen is kept. When a server answers differently (one is 404) both are kept. Test both.

### Task 4: a link that opens a new tab

- [ ] When a flow's click opens a popup on the app's origin, the flow goes on in the new tab: later steps and `expect` read it. The origin guard, the signed-in guard and `destructive-paths` apply to it before its first request. A popup on another origin fails the step with `the link opened a new tab on <host>`.
- [ ] When an expectation fails and a popup was opened but not followed, the message says so.

### Task 5: say why a step was skipped

- [ ] A step result gains optional `reason`: `"api" matches 2 visible elements (link "api", link "Building APIs…")`, or `no visible element is named "x"`, or `this sentence is not one of the step forms`. It is in `report.json`, `summary.md`, JUnit and the terminal's closing lines.
- [ ] An exact-name match is tried before the substring match: `Click "api"` picks the one element whose whole name is `api`. Two exact matches still skip.

### Task 6: honest counts

- [ ] The closing line and header count flows, not passes with flows: `plus 8 user journeys (6 passed, 2 failed)`, with only the kinds that occurred.
- [ ] JUnit: a failed flow of a draft spec is a `<skipped message="draft: failed, does not fail the run: …">`, never a plain pass.
- [ ] `summary.judgments` counts the attached verdicts after an ingest.

### Task 7: correct a draft

- [ ] `plan --ingest` replaces a spec it wrote itself when the spec's `status` is `draft`, no flow of it was accepted, and the file part is byte-equal to what the last ingest of that run wrote (a hash in the run folder). Otherwise it is skipped as today, and the line says which of the three failed.

### Task 8: masking hides secrets only

- [ ] `SENSITIVE_QUERY_NAME` matches whole words split at `-`, `_`, `.` and case changes, plus today's joined forms (`apikey`, `accesstoken`, `sessionid`, `authcode`). `author`, `keyword`, `design`, `postcode`, `monkey` and `assign` stay readable. Every name in the present tests stays masked. Security review of this task is separate.

---

## W3. What an agent gets

Files: `packages/cli/src/commands/{review*,analyze}.ts`, `packages/cli/src/analyze/**`, `packages/core/src/page-pass-reads.ts` and new `page-slices.ts`, `packages/core/src/judge-input.ts`, `packages/cli/src/next-steps/rules-read.ts`, `skills/**`, `docs/review.md`.

### Task 1: short packs

- [ ] "Already reported by the code checks": one line per check and rule per route, with the count and at most two examples. The same for the duplicate-call blocks of `analyze` that are equal on every route: said once.
- [ ] A test builds a report with 300 contrast findings on one route: the pack stays under 30,000 characters.
- [ ] A cut page text is announced beside its path: `cut at 50,000 characters`.
- [ ] The `analyze` pack gives the document's time to first byte, now and before, beside each LCP flag, and paths of the compared run's request logs.

### Task 2: right hints

- [ ] The spec-edit hint of `review --ingest` appears only when the answer has `specUpdates`. `review --ingest` and `analyze --ingest` print what was attached: `attached 21 findings, 14 verdicts`.
- [ ] The judge pack and `answer.md` say the picture shows the spec's page loaded again after its flows.

### Task 3: full pictures that are complete

- [ ] Before the full-page picture, scroll down in viewport steps (at most 15, 100 ms each, at most 3 s in all), wait for images in view, scroll back to the top. The request log stays frozen before it, as today.
- [ ] Slices: `screenshots/<key>-part<n>.png`, 1,200 px high at widths under 768 and 1,400 px otherwise, the first three only, made with the same Playwright `clip`. In `pages[].screenshotParts`.

### Task 4: the visual pass

- [ ] `review` writes `review/visual.md` and the main pack names it as a second, separate job. It lists the narrowest and one wide width per route: the first screen and the slices. The ten questions and the rules are those of the measured prompt (the lead hands over the text). The answer goes into the same `answer.json` shape, `category: visual` or `layout`, and `answers[]` records which question was answered for which page.
- [ ] `--no-visual` leaves it out. `review --ingest` accepts several answer files and merges them, and refuses two findings with the same route, title and category.

### Task 5: the judge sees a phone

- [ ] `judgeInputs` holds the narrowest and the widest picture. A rule passes only when it holds in both; the pack says so.

### Task 6: the skill

- [ ] The public-site rule reads the name without its last label, so `example.dev` is not a test site, while `dev.example.com` is. `*.pages.dev`, `*.workers.dev`, `*.vercel.app` and `*.netlify.app` still ask.
- [ ] The skill runs the visual pass as its own sub-agent, and says up to five browser runs at a time where the user allows it, one by default.

---

## W4. The report says what and how much

Files: `packages/report/src/html/**`, `packages/report/src/classify.ts`, `docs/report.md` when it exists.

### Task 1: a card names the thing

- [ ] `fixItem` shows the element and the amount: `button.next, 7 px past the edge at 375 px`, `4.32:1, needs 4.5:1`, `404 /about`, `10.7 s, then 10.1 s`. From `details` and `selector`, cut at 80 characters, escaped.
- [ ] `titleOf` for accessibility names the rule in plain words for the 25 most common axe rules (`Text is too pale to read easily`, `A picture has no text for screen readers`), else axe's own help text.
- [ ] `sameKind` shows as `and 1 more like it`.

### Task 2: no two equal cards

- [ ] Cards of the fix list with the same title, element and amount are one card with the routes joined. The heading counts what is listed.

### Task 3: AI findings on the Overview

- [ ] A block under the fix list: the three strongest review findings (`high`, then `medium`; confidence `high` first), marked as AI and advisory, each linking to the Review tab. No block when nothing was reviewed or none is above `low`.

### Task 4: one verdict, explained

- [ ] When a run passes only because its specs are drafts, the line under the verdict says so: `PASS because the 4 specs are drafts: 9 findings and 2 failed journeys would fail an approved spec`.
- [ ] Failed rule verdicts are counted beside the verdict, as advisory.

---

## Order and gates

1. Four writers, each in its own worktree on `wt/accuracy-w1` to `wt/accuracy-w4`, started from the branch HEAD. Each runs `typecheck` and its own packages' tests. W1, W2 and W3 may each hold one browser.
2. The lead merges W1, W2, W3, W4, and after each runs `typecheck`, `test` and `build`; after all, `eval`, twice.
3. One review of the whole diff, one security review (masking, robots, popups, slices). Fix, then the pull request.
4. The new build runs on the five known sites (no false failure expected), then on five new ones, scored with the same rubric by two fresh reviewers.

## Validation on the site (owner, 2026-12-22)

After the merge of W1 to W4 the whole validation runs again, and the showcase site (`site/`) says at a high level what it showed. The owner asked for this so that people can see that the tool works on sites it was not built for.

- [ ] Run again: `typecheck`, `test`, `build`, `eval` twice, the five sites of the first round, then five new ones with fresh reviewers.
- [ ] One section on the main page: which sites were tested, how (blind lists written first, two independent reviewers, the rubric fixed before the runs), and the results: problems confirmed as real, false alarms, share of the reviewers' problems named, score before and after.
- [ ] Every number comes from the rescore and is written in only after it. No placeholder number is committed. If the score is lower than hoped, the section states the score it got.
- [ ] The limits stand beside the numbers: ten sites, public pages only, and reviewers that were Claude models.
- [ ] Company sites are named as tested, with no list of their faults and no logo, and with a line that they are not partners and did not take part. Problems are shown by kind. Named examples come only from the demo apps made for testing.
- [ ] The 0.5.0 block of `README.md` ("What changed") and the changelog entry give the score before and after: 0.4.0 scored 55 of 100 on five public sites, 0.5.0 its rescore. They say which sites each score comes from, because the main 0.5.0 score is from five other sites, and link to the section of the site for the method.
- [ ] The README and the site say the same numbers. `npm run check:commands`, `npm run build` and `npm run check:build` pass in `site/`, and the page is looked at in 390 and 1280 px, light and dark.
- The page goes live when the owner merges, because `pages` deploys from `main`.

## Release 0.5.0 (owner, 2026-12-22)

This work ships as 0.5.0, in the same pull request, the way 0.4.0 did it. The lead does it last, after the rescore, so a fix the rescore calls for is in the release.

- [ ] Steps 1 to 5 of `docs/releasing.md` with 0.5.0: gate, `changeset status`, `changeset version`, every pin of step 3 (plugin, skill, `docs/review.md`, README block, `releases.ts` with the 0.4.0 skill as fixture, site), build, package check.
- [ ] Look for a security fix of the bundled `openai` package before the build.
- [ ] The section "The 0.4.0 release: what is already done" of `docs/releasing.md` becomes the one for 0.5.0.
- [ ] Commit `chore(release): smokejumper 0.5.0`, push, open the pull request, wait for `verify` to be green.
- The owner does the rest: merge, tags, `changeset publish`, GitHub release. Merge and publish belong in one sitting.
