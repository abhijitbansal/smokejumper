# smokejumper

## 0.2.0

### Minor Changes

- ac52100: - `smokejumper analyze [run]` reads the request log and the vitals a run already recorded (files only: no browser, no network, no model call) and writes `analysis/stats.json`: requests, transfer size, third-party share, status mix, duplicate and near-duplicate calls, endpoints and slowest and largest calls for each page pass.
  - It flags outliers (a value more than 3 MADs from the median of the pages at the same width, and more than a minimum size for its metric, so pages that are nearly alike flag nothing) and, against an earlier run, growth in transfer or LCP, endpoints that are new or gone, and a changed status mix. By default it compares with the previous run of the same group, else of the same command and base URL. `--compare <run>` names the run, `--no-compare` turns the comparison off, and `--print` prints the flagged items as a table and writes `stats.json` only.
  - Without `--print` it also writes a pack for your coding agent (`pack.md`, `pack.json`, `anomalies.schema.json`). The agent writes an answer in which every anomaly cites a flag or a file, and `smokejumper analyze --ingest <file>` attaches it to the run as an advisory "Anomalies" section of `report.html`, `summary.md` and `report.json` (`analysis`). It never changes the exit code, `junit.xml` or the verdict of the run.
  - A run from 0.1.0 (no sizes, no `run.command`) can be analyzed or used as the compare run: missing data is never read as 0 and flags nothing.
  - The Smokejumper skill has a reference for the flow, `references/analyze.md`.
  - `analyze` and `review` no longer write or read through a symbolic link in a run folder, so a run that is a downloaded artifact cannot make them overwrite a file outside it or copy one into their output. A link to a folder (`analysis`, `review`) or a folder where a file belongs is refused with exit 2; a link to a file that they write is replaced by a regular file; `report.json`, `summary.md` and the pack files are read only when they are regular files of at most 20 MB inside the run; a screenshot or page text that links outside the run is left out of the pack with a warning. A run folder that you name through a link is followed. The answer file the pack tells the agent to write (`analysis/answer.json`, `review/answer.json`) is removed, with a warning, when it is a symbolic link, a pipe or a hard-linked file, so the agent's write cannot follow a planted link.
- 40fe18f: - `smokejumper auth from-chrome <name>` saves the sign-in of your running Chrome into `auth.<name>.storageState`, for the app's origin and each `--origin` only. Chrome asks you to allow it; nothing of the session is printed. No setup script is needed.
  - `auth from-chrome` keeps at most 64,000,000 bytes of cookies and storage per read; a larger sign-in is refused with `the sign-in is too large to save` (exit 1) and nothing is saved.
  - `smokejumper auth login <name>` opens a browser window to sign in by hand and saves the state when you close it, for sites that refuse copied cookies.
  - Both check the sign-in in the bundled Chromium before they save, and save nothing (exit 1) when the app still goes to its login page or answers 401 or 403. A state file that is already there is replaced only after that check passed.
  - A page that lands on the login page with a state that has no `setup` script now says `Run smokejumper auth from-chrome <name> to sign in again.`
- 7422e7e: - Specs can live in one YAML file: `<specsDir>/*.yaml` (or `.yml`) maps each spec id to `route`, `purpose`, `checks` and the other keys a `.md` spec takes, plus an optional `notes`. `.md` specs keep working, side by side.
  - `run --changed` selects only the entries of a YAML file that changed, not every entry in it.
  - `plan` writes drafts into `specs.yaml` by default (a draft with flows stays a `.md` file); `--format md|yaml` picks one form for every draft. Comments and order in `specs.yaml` are kept.
  - `plan --pack` takes several routes, a dynamic one as `<route>=<path>`, or `--routes-file <file>`. Routes that already have a spec are skipped.
  - `smokejumper routes [--json] [--crawl]` lists every route the adapter, a crawl and the specs know, and which spec covers each.
  - The skill gains a bootstrap-specs reference: list the routes, pack the ones without a spec, draft them with the agent's own model, ingest.
  - Upgrade note: every `.yaml` and `.yml` file in `specsDir` is now read as specs. Move any other YAML file out of that folder.
- 3305c8a: - `--run-id <name>` (or `SMOKEJUMPER_RUN_ID`) files a run under `.smokejumper/runs/<name>/<timestamp>/`, so related runs stay together. Without it, runs keep the 0.1.0 layout.
  - `smokejumper runs` lists the runs on disk, newest first.
  - `report` and `review` take one run reference: a run id, a run name (its newest run), `<name>/<id>`, `latest`, or a folder path. A looked-up reference (`latest`, an id, `<name>`, `<name>/<id>`) never leads outside the runs folder; a folder path you type is read where it is.
  - A top-level run folder you renamed by hand (such as `before-fix`) is no longer found by that name; give its folder path.
  - `report.json` records `run.runName` and `run.command`.
- 972ef54: - `smokejumper skills install` copies the bundled agent skill into `.claude/skills/` and `.agents/skills/` (`--global` for the home folders); `smokejumper skills status` says whether an installed copy is current, outdated, modified or missing. A file you edited is never overwritten without `--force`. A copy you made by hand from 0.1.0 and did not edit is recognised and updated; a hand copy you changed shows as `modified`, and `skills install --force` replaces it. A file or folder of the skill that is a symbolic link counts as modified, and `install` never writes through a link (`--force` replaces the link with a real file or folder).
  - The two skills are now one `smokejumper` skill with references (QA a change, review like a manual tester, every command and flag). An old `smokejumper-review` folder is named obsolete and left for you to delete.
  - The README is a short overview; the walkthrough moved to `docs/quickstart.md`.
- df1b43f: - A new `perf` check runs on every page pass and reports advisory performance findings (never gating): oversized or non-lazy images, uncompressed text, missing cache headers, large or unused JavaScript, a heavy page, slow API calls and render-blocking resources. Thresholds are the `perf` config keys; `checks.perf.ignore` silences a rule.
  - A spec's `budgets` (`lcpMs`, `cls`, `transferKb`, `requests`) raise a finding when a page goes over. They gate only with `perf.gateBudgets: true`, an approved spec and no `--dev-server`.
  - Each page pass saves a full-page screenshot, `screenshots/<key>-full.png` (`capture.fullPage`, on by default). The request log has sizes, three response headers, timing and Resource Timing fields.
  - `run --lighthouse` and `crawl --lighthouse` (or `lighthouse.enabled`) run Lighthouse on each route on the same browser and add `pages[].lighthouse` and `lighthouse/<key>.json`. It is advisory, never gates, and needs the optional `lighthouse` package (`npm i -D lighthouse@13.8.0`, Node 22.19 or later). The peer range is `>=13.8.0 <14`, so a project that already has Lighthouse 13.9 installs without a peer conflict; 13.8.0 is the tested version.
- da1e0cb: - `report.html` is a tabbed report with seven tabs: Overview, Findings, Routes, Performance, Network, Anomalies and Review. It stays one file you can open from disk.
  - The verdict and the gating results come first. Advisory items are never red: red marks only a gating finding and a failing verdict.
  - Reference ranges come from a spec's `budgets`, `perf.heavyPageKb` and the Core Web Vitals "good" limits (LCP 2500 ms, CLS 0.1). A metric with no source gets no range.
  - Search, filters and sort on the Findings tab, a width select for the Findings, Routes, vitals and Network rows, and an address hash such as `#findings?route=/checkout` that reopens a filtered view. A route with no finding shows 0 rows.
  - Routes show lazy thumbnails of the run's own screenshots, and a click opens the full image.
  - The Network tab shows requests, transfer, the first failed call, the slowest call and the third-party share per page, read from the run's `requests/*.json`.
  - `review --ingest` and `analyze --ingest` write the page again with the reference ranges, purposes and gate line of the project's config and specs. Like every command that takes a run reference, they import `smokejumper.config.*`, and importing a config runs it: use them only where the repository's code is trusted.
  - The page has no network at view time, carries a content security policy, and every section shows stacked when script is off.
  - `report.json` is unchanged: `schemaVersion` stays 1.
- c9135c1: - New `security` check: seven passive, advisory rules (`secret-in-url`, `secret-in-page`, `mixed-content`, `cookie-flags`, `missing-headers`, `open-cors`, `server-disclosure`). It never gates.
  - Secret shapes (private key blocks, AWS, GitHub, Stripe live, Slack, Google keys, JWTs), percent-encoded ones included, are masked in the reports, the request logs and the CLI's progress and warning lines, whichever check quotes them. Screenshots and traces are not masked.
  - Config `checks.security` switches the check or single rules off; a spec's `checks.security.ignore` suppresses by rule and subject.
  - `report.json`: `findings[].source` gains `security`; `schemaVersion` stays 1.
- fe1355b: - A page that stops answering (a loop on its main thread that starts after load, or a page that makes every read of an object wait for ever) no longer hangs a check or reads as clean. The page pass closes the page and writes one warning that begins `the page did not answer a read within <n> s`. Every check that needs the page and could not finish (`overflow`, `a11y`, `broken-links`, `vitals`) is listed in `pages[].incomplete`, so the run exits 3 when nothing gates (1 when something does) and JUnit shows an error for that check. `perf` and `security` are advisory and are never listed because of a stall. A page that stalls only on its links, its size or a crop keeps exit 0. A check that is still running after 10 minutes on a page that answers is stopped and listed too, and one page pass waits at most 15 minutes for all its checks.
  - Every string of `report.json` and of the request logs longer than 10,000 characters is cut after redaction and ends with `…[+<n> characters #<hash>]`. A reader that needs a very long URL finds only its first 10,000 characters.
  - `report.json`: no key is added or removed, `schemaVersion` stays 1; the new causes of `pages[].incomplete` and the cut strings are in the migration notes of `docs/report-schema.md`.

### Patch Changes

- 724030d: - A failed connection to the browser of `SMOKEJUMPER_BROWSER_WS` is reported with its error code or HTTP status only. The line quoted the address before, and a password that holds `/`, `?` or `#`, or a token in the path, was printed.

## 0.1.0

### Minor Changes

- 8f10b66: First release. smokejumper is a QA agent for web apps: code checks decide pass or fail, a model is used only for cache misses and advisory judgments, and a pull request tests only the specs its diff touches. It needs Node.js 22.18 or later.

  - CLI commands `init`, `crawl`, `run`, `baseline`, `report`, `review`, `impact`, `plan` and `comment`, with exit codes 0 (pass), 1 (gating findings), 2 (config or infrastructure error) and 3 (the run did not complete: the time or model budget ran out, a check threw on a page, or a flow of an approved spec had nothing to run it with).
  - Seven code checks: layout overflow, console errors, failed requests, duplicate requests, accessibility (axe-core), broken links, and Core Web Vitals (recorded, never gating). A page that does not load, or lands on a login page or another origin, is a gating `page` finding, and a defect that a page template repeats is one row in the report and the pull request comment.
  - Page specs in `smokejumper/specs/*.md`, with per-check suppressions that carry a reason, and a baseline so known findings stop gating. `baseline` merges by route and can prune.
  - Spec flows that run plain steps by rule and cache what a model resolves, an advisory judge for invariants that never gates, and `plan` to draft specs.
  - Config for protected previews and other hosts: `http` (headers, basic auth, invalid TLS certificates), `apiOrigins` and `loginPaths`.
  - `run --changed` with a precise impact map for Next.js App Router and Astro, and a coarser one for every other framework; new routes get a draft spec in the run directory.
  - An AI review mode that never gates: `review` writes a review pack (screenshots, page text and the code findings of each route) for a coding agent's own model to review like a manual tester, and `review --ingest` validates the agent's answer and adds an "AI review (advisory)" section to `report.html`. It makes no model call itself.
  - Judging invariants without an API key: when a run has specs with `invariants` and no model verdict, `report.json` lists `judgeInputs` (a screenshot and an accessibility snapshot of the page after the flows), `review` puts them in the pack with the invariants, `review --judge-only` writes that section alone, and the agent's `judgments` (`pass`, `fail` or `unsure` per invariant) are attached with `review --ingest` as advisory verdicts under `review.judgments`.
  - Drafting specs without an API key: `plan --pack <route>` (or `--all`) writes the page evidence for your coding agent's own model to draft from, and `plan --ingest` checks its drafts and writes them as `status: draft` specs, never over an existing file. `plan` with a key is unchanged.
  - Two agent skills shipped in the package: `skills/smokejumper/` runs the code checks against the local dev server, fixes the gating findings, and has your agent's model judge invariants and draft specs for new routes; `skills/smokejumper-review/` drives the AI review. Both run the CLI the project installed and, when it is missing, offer a pinned install only after the user says yes.
  - `defineConfig` and the config types for a typed config file: `init` writes `smokejumper.config.mts`, or `smokejumper.config.ts` in a `"type": "module"` package.
  - No CI support yet: the GitHub Action is not part of this release and `init` writes no workflow. Run `npx --no-install smokejumper run --changed --base origin/main` from your own CI job until it ships.
