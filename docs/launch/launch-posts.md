# Launch posts (drafts)

Drafts for the owner to edit and post. Nothing here has been posted. Post only after 0.2.0 is on npm and the
repository is public ([../going-public.md](../going-public.md)), because every post links to both.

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
