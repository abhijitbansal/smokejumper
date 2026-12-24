# Benchmark Gaps Implementation Plan

> **For agentic workers:** each task goes to one implementer in its own worktree. Steps are test first. The lead merges, runs browser tests, `eval` and the model-reading trials.

**Goal:** win the points that rounds 1 and 2 of the public-site validation lost and that no release has worked on: problems found, AI part, clear report, setup.

**Architecture:** no new package and no new dependency. The review pack gets smaller picture jobs and a sorting step; the judge gets the whole phone page and the state before the journeys; drafts keep their query; clicks reach switches; one cause makes one card.

**Spec:** the causes are in the lead's loss ledger (git-ignored, it names sites). This plan names none.

## Global Constraints
- TDD, `.agents/skills/test-quality/SKILL.md`, every behaviour seen failing first. Fix the check, never the expectation.
- `eval`: recall 100 percent, 0 false positives, 0 model calls. A new check has a fixture page that triggers it and one that does not.
- `schemaVersion` stays 1: additive keys only, with a note in `docs/report-schema.md`.
- Every changed decision gets a new entry from D461 on in `docs/DECISIONS.md` (the lead writes it from the implementer's proposed text).
- No real site, brand or address in code, tests, fixtures or docs. A rule that would only help one known site is not built.
- No commit trailer. Named files staged.

## Review Focus
- A page address with a query that holds a secret: the draft keeps the query for the run, and every printed or saved form of it stays masked as today.
- A query that acts (`?action=delete`): a draft with it is still refused by the rules that exist.
- A phone page that is 40 screens long: the judge and the picture jobs get a bounded number of slices and say how much is not shown.
- A click name that matches a switch and a button: the button stays first, as before.
- A run with one width, or without slices: packs read as they do today.

## Task 1: a draft keeps its page
Files: `packages/cli/src/commands/plan-pages.ts`, `plan-write.ts`, `plan-pack.ts`, `plan-ingest.ts`, `packages/core/src/run-crawl.ts` (message only), their tests.
- [ ] A page planned as `/item?id=1` is drafted with `route: /item` and `url: /item?id=1`; `run` then loads `/item?id=1`. Two planned addresses of one route make one spec, and the warning names the address that was left out.
- [ ] A query that `crawl.excludeQuery` lists, and one that holds a credential, is treated as `run` treats such an address today.
- [ ] The pack lists each distinct link once, the page's own links before the ones that every planned page has, and says how many were left out.
- [ ] `plan --ingest` of a corrected answer after `spec accept`: the message says which spec was kept and the command that replaces it.
- [ ] `cannot crawl <url>: status 429` adds that the site limits requests and names what to do (wait, `concurrency: 1`).

## Task 2: the judge sees the page
Files: `packages/core/src/flow-pass.ts`, `judge-input.ts`, `packages/cli/src/commands/review-judge.ts`, the summary writer, `packages/checks/src/duplicate-requests.ts`, their tests.
- [ ] The narrow picture of a judged page comes with slices of the whole page, at most as many as the page pass takes; the pack lists them and says how much of the page is not shown.
- [ ] The wide picture and the page text for the judge are those of the page as a visitor first gets it, before a journey changed it.
- [ ] `summary.md` and the report's first screen name the statements that a review judged as failed, beside the verdict, without changing the exit code.
- [ ] A request that repeats only because the run loads the page and a first step goes to the same page again is no duplicate-request finding.

## Task 3: packs that fit the reader
**Starts when the AI answers of the build before it are written; they come from a packed copy of that build and its frozen skill.** Source: the notes of the site agents. Two writers, split by files.

### 3a: the review packs
Files: `packages/cli/src/commands/review-{visual,visual-text,pack,merge,findings}.ts`, `skills/smokejumper/references/{review,answer,checklist}.md`, `SKILL.md`, `docs/review.md`, their tests.
- [ ] One picture job per 2 routes (`review/visual-1.md`, ...), each with its own answer file, usable by a fresh reader. For an agent without helpers the text says to finish and save one job before opening the next.
- [ ] Each job lists, per route, what is already reported: the code checks and, when `answer.json` is there, its titles. The reader leaves those out.
- [ ] The ingest takes all the answer files and drops a repeat itself, across the files and against the code checks, and says which it dropped and why. It drops only what is clearly the same (route, element or quoted text, kind); in doubt both stay. Nobody edits an answer file by hand.
- [ ] The questions are answered once per page, not per page and width; the file says the type of every key and names the keys of `reviewer`.
- [ ] A `found: true` with no finding on that page is a warning at the ingest. Each job says how much of a page its pictures do not show.
- [ ] A blank area of a frame, a video or a lazy box in a picture is no finding unless the page text or a second picture supports it.
- [ ] A last step sorts before attaching: join one kind of small fault, drop taste and third-party content, name the evidence for a claim about a link or a missing thing.
- [ ] The pack of a spec run lists what the review of an earlier run of the same pages already reported, as known.
- [ ] Lines that every route shares are written once. Long selectors are shortened. The start page is always among the reviewed pages.
- [ ] The line about judge inputs says the one cause that applies.

### 3b: the analysis pack and the plan pack
Files: `packages/cli/src/analyze/*.ts`, `packages/cli/src/commands/plan-pack.ts`, `plan-ingest.ts` (after the fix pass on them is merged), `skills/smokejumper/references/analyze.md`, `docs/`, their tests.
- [ ] The analysis pack is at most 40,000 characters for 12 routes at 4 widths. Measured: one token is about 2.1 characters in this file, not 4, and a reader stops at 25,000 tokens. File paths are given once as a pattern relative to the run folder; a route with no flag takes one line.
- [ ] Addresses that differ only in a part made anew for each view (a long id, a hash, a number run) count as one endpoint in the comparison. A new or gone endpoint of a third party is one line in total.
- [ ] Flags for the patterns that agents found by hand: a page that redirects to itself or through several hops, the same data asked for more than once by one page, a slow answer body, files with a hash in their name and no cache header, images that fail.
- [ ] A slow page whose time went into waiting for the first byte or into connecting is flagged once, as the network or server, not once per metric.
- [ ] An anomaly needs a cause and what it costs a visitor.
- [ ] The plan pack says how `Click` and `shows` match a name, at which widths flows run, which links hide on a narrow screen and which open a new tab, and that a page text was cut. Links that every route shares are listed once.
- [ ] `plan --ingest` warns when a `Click` text names no element or several of the page, and when an `expect` already holds before the flow starts. Its last line says to accept the proposals first; one sentence about proposals, not one per spec.
- [ ] Image requests that fail on a page are reported by the code checks too: find out why the images of one site that answered 403 were not.

## Task 4: clicks and cards
Files: `packages/ai/src/rules.ts`, `flow-step.ts`, `packages/report/src/groups.ts`, their tests.
- [ ] `Click <name>` reaches a switch, checkbox and radio after button, link, menu item and tab, before plain text; the message for several matches names which of them are controls.
- [ ] Findings of one rule with one cause (the same component on many places) make one card that lists the places.

## Task 5: findings that are true but that nobody acts on
Source: 24 of the 102 rows of the new build that were labelled are trivial or false for both blind reviewers. Three causes make 15 of them.

Files: `packages/checks/src/{security-audits,security,perf-audits,perf-load,layout,layout-scan,a11y}.ts`, the second load in `packages/core/src`, fixtures with one page that must fire and one that must not, `docs/checks.md` or where each rule is described.
- [ ] `missing-headers` (7 rows): reported on a page that has something to protect: a password field, a form that sends more than a search, or a response that sets a session cookie. A page with none of these gets no such finding. The planted items of `fixtures/buggy-shop` stay found without a change of the manifest.
- [ ] Slow once (5 rows, one of them must-fix): a slow request or page, advisory or gating, is reported only when a second load in a fresh context is slow too. This extends the recheck that a page over the load limit has. The performance numbers stay in the report.
- [ ] A consent notice that covers something (3 rows) is no `layout` finding when it can be dismissed: it stays on the screen, its text speaks of cookies or consent, and it holds a button.
- [ ] A picture larger than shown: only when a right-sized one saves at least 100 KB by estimate.
- [ ] Unused code and console errors of a third party's script are left out; its size stays reported.
- [ ] `cookie-flags`: only for a cookie whose name or value looks like a session or sign-in.
- [ ] `aria-hidden-focus`: not for a focus guard (empty, hidden from readers, focusable, at most 1 px).
- [ ] A background that lies under a button does not cover it (one false row).

## Task 6: a journey takes the way a visitor takes
- [ ] A tab that opens a moment after the click is followed: today `follow()` in `packages/ai/src/flow-tabs.ts` runs once, right after the click, so a later tab is never followed and the expectation fails (3 journeys on one site). The guards for another origin hold for it.
- [ ] Several visible links of one name that lead to one address are one choice: the click takes the first. Different addresses still block it, and the message says so.

## Left out, with the reason
- Three new advisory checks (off-centre rows, a wrong current menu item, a required mark only in a placeholder): about 0.6 points by estimate, and each risks false advisory findings. Again when a second kind of site shows the fault.
- New questions in the picture job: a trial with added questions found nothing more.

## Measuring
The benchmark, the lists, the labels and the counting stay as fixed on 2026-12-23. The build before these tasks has its score first; then the same benchmark is scored again, both totals side by side. The crawl of each site stays the same; the AI part is done again, once per build, by agents that do not know the lists.
