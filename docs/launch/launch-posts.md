# Launch posts (drafts)

Drafts for the owner to edit and post. Nothing here has been posted. This file has two parts: the drafts for
**0.3.0** come first ([below](#030-drafts)); the 0.2.0 drafts follow them and are kept as history (the 0.2 picture
and video are replaced by the showcase site, [README.md](../README.md#launch-material)). Post only after the version is
on npm and the repository is public ([../going-public.md](../going-public.md)), because every post links to both.

## 0.3.0 drafts

Drafts for the owner, not posted, not reviewed. They quote only numbers that the repository can show, each with its
source. Do not quote a number that is not in this list:

- A planted-bug shop, one crawl (`fixtures/buggy-shop`, `smokejumper crawl`): 40 URLs, 36 routes, 3 screen
  sizes, 120 checks, 8 Must fix, 8 Should fix, 25 of 25 routes AI reviewed (the review is sample text written for the
  capture, not a claim about quality). Source: `site/public/captures/report-overview.png` and `cli-summary.png`.
- The verdict has 0 model calls, and the repository's own gate needs 100 percent recall and 0 false positives on two
  fixture apps with planted bugs and planted traps. Source: `npx -y pnpm@12.23.0 eval`, `AGENTS.md`.
- Nine code checks (eight produce findings), `perf` with nine audits and two time rules, four levels of findings,
  eight commands that write a run log. Source: `docs/checks.md`, `docs/cli.md`.

Links to use: the site <https://abhijitbansal.github.io/smokejumper/>, its Try it page
<https://abhijitbansal.github.io/smokejumper/try.html>, the repository <https://github.com/abhijitbansal/smokejumper>
and the package <https://www.npmjs.com/package/smokejumper>. Picture: `site/public/captures/report-overview.png`.

### Short post (X, Bluesky, one line of the thread)

> Smokejumper 0.3.0 is out. It opens every page of your web app at phone, tablet and desktop widths and fails the
> build on what is broken: code decides, no model in the verdict. New: a report that says what to fix first, an AI
> review that never changes the verdict, signed-in crawls that skip logout and delete paths, and specs your agent
> refreshes by proposal. `npm i -D smokejumper` https://abhijitbansal.github.io/smokejumper/

### Long post (Show HN, Reddit, a blog)

**Title:** `Show HN: Smokejumper 0.3 – a QA pass for web apps where code decides and the AI review only advises`

> Smokejumper opens every page of a web app in headless Chromium at 375, 768 and 1440 px, runs code checks (layout
> overflow, console errors, failed requests, broken links, axe accessibility, duplicate API calls, advisory
> performance and security audits) and fails the build on what is broken. The verdict has no model in it.
>
> 0.3.0 is about what happens after the run:
>
> - **A report that says what to fix first.** Four levels (Must fix, Should fix, Worth a look, Ignored), a card for
>   each finding that says what to do, the address that was scanned under the title, and what got slower since the
>   previous run. One offline HTML file, Day by default.
> - **An AI review that cannot decide.** Your coding agent's own model reviews the screenshots like a manual tester,
>   after a yes from you. Its findings are advisory and never fail the build. With nobody to ask, in CI or an
>   unattended agent, it does not run, and the report says so.
> - **Signed-in crawls that stay safe.** `auth from-chrome` copies the sign-in of your running Chrome;
>   `crawl --auth` visits the pages behind the login, never requests a logout or delete path, and names every path
>   it kept away from. Every other link is still followed with your session, so use a test account.
> - **Specs that refresh by proposal.** The review can bring a draft spec back in line with the page. A change to an
>   approved spec, to a field you wrote or to a flow is a proposal that you accept one at a time.
> - **A terminal you can watch**, and a private run log in your home folder (`smokejumper logs`).
>
> On the repository's planted-bug shop, one crawl visits 40 URLs of 36 routes at 3 screen sizes (120 checks) and finds 8
> Must fix and 8 Should fix; the repository gates itself on two fixture apps with planted bugs and traps (100 percent
> recall, 0 false positives, 0 model calls).
>
> Limits: Chromium only; the security check is passive and not a scanner; the GitHub Action is not released; the
> review and the signed-in crawl send nothing anywhere on their own, but your agent's model reads the pages you let it.
> Try it on your own app: https://abhijitbansal.github.io/smokejumper/try.html. Apache-2.0.

## 0.2.0 drafts (history)

Every number below comes from one run of the planted-bug test shop in this repository (`fixtures/buggy-shop`,
run `promo/20261216-104712-9332`): 107 page passes, 29 findings, 9 of them gating, 0 model calls. Do not quote a
number that is not here.

Links to use:

- Repository: <https://github.com/abhijitbansal/smokejumper>
- Package: <https://www.npmjs.com/package/smokejumper>
- Video (90 s): `docs/launch/smokejumper-explainer.assets/the-whole-tool-in-90-seconds.mp4` in the repository; upload
  the file itself to each platform, since a native video is shown far more than a link.
- Picture: `docs/launch/promo/assets/overview.png`.

## One line

> A QA pass for web apps that your coding agent can run: every page, three widths, code decides pass or fail.

## Show HN

**Title** (80 characters at most): `Show HN: Smokejumper – QA every page of a web app, no model in the verdict`

**Text:**

> I kept shipping changes from a coding agent that passed the unit tests and broke a page nobody opened: a table
> that scrolls sideways on a phone, a 404 on a fetch, a console error on one route.
>
> Smokejumper is a CLI that opens every page of a web app in headless Chromium at phone, tablet and desktop widths
> and runs checks written as code: layout overflow, console errors, failed requests, broken links, axe-core
> accessibility, duplicate API calls. Those decide the exit code. Performance audits and a passive security check
> (secrets in URLs, cookie flags, missing headers) are reported and never fail the run.
>
> What I think is different:
>
> - No model in the verdict. A model is optional, for written click-through flows and advisory judgments, and its
>   actions are cached so a rerun costs nothing. On the repository's planted-bug shop a full run is 107 page passes
>   and 0 model calls.
> - `crawl <url>` needs no test code at all. Specs are a few lines of YAML per route when you want more.
> - `run --changed` maps a git diff to the routes it touches through the import graph, so a pull request tests
>   only those.
> - It ships a skill, so Claude Code, Codex or Cursor can run it, read `report.json`, fix and rerun. Every unknown
>   flag is an error that lists the valid ones, and nothing prompts.
> - The repository gates itself on two fixture apps with planted bugs and planted traps: 100 percent recall and
>   zero false positives, or CI fails.
>
> Limits, so nobody is surprised: Chromium only; the security check is passive and is not a scanner; sign-in
> borrowing from Chrome is new in 0.2 and device-bound sessions cannot be copied; the GitHub Action is not
> released yet.
>
> `npm i -D smokejumper && npx playwright install chromium && npx smokejumper crawl http://localhost:3000 --dev-server`
>
> Apache-2.0. I would like to hear where it is noisy on your app: false positives are the thing I most want
> reports of.

**First comment** (post it yourself right away): how the eval gate works (`CONTRIBUTING.md`, "The fixture and the
eval loop") and the list of false-positive rules in `docs/checks.md`.

## X or Bluesky thread

1. > Your coding agent says "done". The tests pass. The checkout page scrolls sideways on a phone.
   >
   > I built Smokejumper: one command opens every page of your app at 3 widths and fails the build on what is
   > broken. No model decides. [video]
2. > What it checks, as plain code: layout overflow, console errors, failed requests, broken links, axe
   > accessibility, duplicate API calls. Plus advisory performance and security findings that never fail a run.
3. > `crawl <url>` needs zero test code. On a pull request, `run --changed` reads the diff and tests only the
   > routes it touches.
4. > It ships a skill for Claude Code, Codex and Cursor: the agent runs it, reads report.json, fixes, reruns.
5. > One page report: verdict, screenshots, traces, every request, secrets redacted. [picture]
6. > Open source, Apache-2.0. `npm i -D smokejumper` [repository link]

## Reddit (r/webdev, r/Frontend, r/ClaudeAI: read each community's self-promotion rule first)

**Title:** `I built an open-source CLI that opens every page of your app at 3 widths and fails CI on real breakage (no AI in the verdict)`

**Body:** the Show HN text, with the install line first and the limits kept. Add the picture.

## Where else

- The skills.sh page appears after the first `npx skills add abhijitbansal/smokejumper`.
- Lists that take a pull request: awesome-claude-code, awesome-playwright, awesome-testing. One line each, same wording as "One line".
- dev.to or a blog post: "Why the verdict of a QA agent should be code", built from `docs/architecture.md` and the eval section of `CONTRIBUTING.md`.

## What not to claim

- Not "AI finds your bugs": code checks do. The model is optional.
- Not "security scanner": the check is passive.
- Not the GitHub Action: it is unreleased.
- Not sign-in from Chrome as proven on every setup: it has automated tests against headless Chromium, and a manual pass on a real Chrome is on the release checklist.
