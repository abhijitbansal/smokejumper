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

## Task 3: pictures in small jobs, then sort
**Starts only after the AI part of the build before it is measured on the benchmark.**

Files: `packages/cli/src/commands/review-visual.ts`, `review-visual-text.ts`, `review-pack.ts`, `review-merge.ts`, `packages/cli/src/analyze/pack.ts`, `flags.ts`, `skills/smokejumper/references/{review,analyze,answer,checklist}.md`, `SKILL.md`, their tests.
- [ ] One picture job per 2 routes (`review/visual-1.md`, ...), each with its own answer file and usable by a fresh reader; for an agent without helpers the text says to finish and save one job before opening the next.
- [ ] Each job says how much of each page its pictures do not show.
- [ ] A `found: true` with no finding on that page is a warning at the ingest.
- [ ] A last step sorts before attaching: join one kind of small fault, drop taste and third-party content, name the evidence for a claim about a link or a missing thing. The findings of the crawl's review that a spec run would repeat are listed as known.
- [ ] An anomaly needs a cause and what it costs a visitor. The analysis pack fits one file read (under 20,000 tokens by characters / 4); flags name the page address with its query, masked.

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
