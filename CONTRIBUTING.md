# Contributing

Read [AGENTS.md](AGENTS.md) and [docs/DECISIONS.md](docs/DECISIONS.md) first. The decision log is binding: it records every judgment call, and a new one gets an entry there. The product spec is [docs/PLAN.md](docs/PLAN.md) and the design, with every package interface, is [docs/superpowers/specs/2026-12-03-smokejumper-v0.1-design.md](docs/superpowers/specs/2026-12-03-smokejumper-v0.1-design.md).

## Requirements

- Node.js 22.18 or later (23.6 or later on the 23 line).
- git.
- npm, which comes with Node.js, is the only package manager to install: every command here runs pnpm 12.23.0 through it, as `npx -y pnpm@12.23.0 <command>` (it is downloaded on first use). Corepack 0.34 cannot start pnpm 12, so `corepack pnpm` fails for now (D43). Root scripts never call `pnpm` by name (D42).
- Chromium for the browser tests and the eval: `npx playwright install chromium` (Playwright 1.64.1).

## Setup

```sh
git clone https://github.com/abhijitbansal/smokejumper.git
cd smokejumper
npx -y pnpm@12.23.0 install --frozen-lockfile
npx playwright install chromium
```

Dependency install scripts stay off (D41): `pnpm-workspace.yaml` denies esbuild's with `allowBuilds` (D44), and esbuild works without it.

## Commands

| Command | What it does |
| --- | --- |
| `npx -y pnpm@12.23.0 typecheck` | `tsc --noEmit` over the whole workspace, one program (D46). |
| `npx -y pnpm@12.23.0 test` | Every test: the `unit` and `browser` vitest projects. |
| `npx -y pnpm@12.23.0 test:changed` | The tests your branch needs: every unit test, and the browser tests of the packages you changed and of those that depend on them. CI picks by the same rule. |
| `npx -y pnpm@12.23.0 vitest run --project unit` | Unit tests only, with no browser. Build once before: the build copies the skill files that some of them read. |
| `npx -y pnpm@12.23.0 vitest run --project browser` | Browser tests only. Their global setup builds the CLI and starts one browser server. |
| `npx -y pnpm@12.23.0 build` | Builds the CLI with tsup into `packages/cli/dist/` (`cli.js`, `index.js`, `index.d.ts`). |
| `npx -y pnpm@12.23.0 eval` | The fixture eval (below). |
| `npx -y pnpm@12.23.0 mutate` | Mutation testing with StrykerJS on the pure modules listed in `stryker.config.json`, incremental. |
| `npx -y pnpm@12.23.0 fixture:build`, `npx -y pnpm@12.23.0 fixture:start` | Build the fixture app, or start it on port 3100 (`FIXTURE_PORT` changes the port). |
| `npx -y pnpm@12.23.0 exec changeset` | Add a changeset for a user-visible change to the `smokejumper` package (it asks questions; you can also write the file in `.changeset/` by hand). |

Run the built CLI from the repository with `node packages/cli/dist/cli.js <command>`.

## Use a local build in your app

The package is published on npm as `smokejumper` (first release: 0.1.0). To try a change that is not released yet, build it and install the tarball into your app:

```sh
cd /path/outside/your-app   # clone next to your app, never inside it: the clone is a folder named smokejumper
git clone https://github.com/abhijitbansal/smokejumper.git
cd smokejumper
npx -y pnpm@12.23.0 install --frozen-lockfile
npx -y pnpm@12.23.0 build
cd packages/cli
npx -y pnpm@12.23.0 pack --pack-destination /tmp
cd /path/to/your-app
npm i -D /tmp/smokejumper-<version>.tgz   # the file name that pack printed
```

Do this before you ask your agent to QA the app. Skip every `npm i -D smokejumper@<version>` line of the [Try it page](https://abhijitbansal.github.io/smokejumper/try.html), because npm has no such version until the release is published. Then follow the [quickstart](docs/quickstart.md#2-install-chromium) from step 2. Rebuild, pack and install again after a change. Know four things about this build:

- Pack with `pnpm pack`, as above, not `npm pack`: only pnpm applies `publishConfig`, so an `npm pack` tarball is not what gets published. Its `exports["."].types` still says `./src/index.ts`, a file the package does not contain (TypeScript 6 with `moduleResolution: nodenext` found the declarations in `dist/index.d.ts` anyway; D171).
- Its version is the one in `packages/cli/package.json`, which moves only at release ([docs/releasing.md](docs/releasing.md)), so a local build can carry the number of a published release and still differ from it.
- The tarball holds `dist/` (with `THIRD-PARTY-LICENSES.txt`), the six slash commands (`commands/`), the skill (`skills/smokejumper/SKILL.md` and its `references/`), `config.schema.json` (the schema for editor help with the config), `LICENSE`, `README.md` and `package.json`, nothing from `src/` or `test/`.
- Its type declarations (`dist/index.d.ts`) import no module, so they need no `@smokejumper/*` package installed (D55).

## Layout and the package graph

The diagrams in [docs/architecture.md](docs/architecture.md) show the package graph, the run pipeline and the other flows with the code that implements each; read it before changing the runner. Every doc is listed in [docs/README.md](docs/README.md).

| Path | What it holds |
| --- | --- |
| `packages/spec` | `@smokejumper/spec`: the spec parser and schema, the pattern grammars, the config loader. |
| `packages/core` | `@smokejumper/core`: the runner (page passes, crawl), findings and fingerprints, the report builder and schema, the baseline, auth states. |
| `packages/checks` | `@smokejumper/checks`: the nine checks, `perf` and `security` advisory (except an over-limit `slow-load` or `slow-request`). |
| `packages/ai` | `@smokejumper/ai`: the model provider, budget, action cache, step rules, the flow executor, the judge and prompts (the AI layer). |
| `packages/impact` | `@smokejumper/impact`: git diff, import graph, framework adapters. |
| `packages/report` | `@smokejumper/report`: the JSON, HTML, JUnit and Markdown renderers and the GitHub comment upsert. |
| `packages/cli` | `smokejumper`: the commands; the only built and published package. |
| `action/` | The composite GitHub Action ([action/README.md](action/README.md)), and in `action/test-app` the small app that CI runs it against. |
| `skills/smokejumper/` | The skill (QA run, AI review and the command reference; works in any coding agent); `.claude-plugin/plugin.json` makes the repository a plugin that carries it. |
| `fixtures/buggy-shop/` | The Next.js fixture with planted bugs and traps. |
| `fixtures/held-out-vite/` | The Vite and React held-out fixture: other bugs and traps, scored separately (D165). |
| `site/` | The showcase site (a main page and a Try it page): its own Vite project, outside the workspace and the npm package (D375); `site/README.md` has its commands. Deployed to GitHub Pages by `.github/workflows/pages.yml`; `.github/workflows/site.yml` checks it on a pull request. |
| `scripts/` | The eval and fixture scripts. |
| `test/` | Repository-wide tests: package boundaries, the network guard, the action, the skill, the docs. |

The six libraries are private and export their TypeScript source (`"exports": "./src/index.ts"`), with no build of their own; tsup bundles them into the CLI. They depend on each other only along this graph (D14):

- `spec` <- `core` <- `checks`; `ai` and `report` depend on `core` (and `checks` and `ai` on `spec`); `impact` depends only on `spec`.
- `smokejumper` (`packages/cli`) depends on all six. `fixtures/buggy-shop` and `fixtures/held-out-vite` depend on `smokejumper` only.
- `checks` never imports `ai`. `core` imports none of `checks`, `ai`, `impact` and `report`: the CLI injects the checks, the flow executor and the judge into the runner.

`test/boundaries.test.ts` fails on any edge outside this graph and on a workspace import that is not declared as a dependency.

## Rules

- The report schema is versioned (`schemaVersion: 1`). Any change to `ReportSchema` needs a migration note in [docs/report-schema.md](docs/report-schema.md).
- Every check ships with a fixture page that triggers it and one that must not, under `packages/checks/test/fixtures/pages/<check>/` (`trigger-*.html` and `clean-*.html`).
- Never weaken a planted-trap expectation to make a test pass; fix the check.
- No network in unit tests: `vitest.setup.ts` blocks `fetch` to any host that is not loopback, and test browser contexts abort requests to other hosts.
- Each browser test run connects to the one browser server that vitest's global setup starts. A test file that attaches a second client to a browser (Lighthouse, `connectOverCDP`) starts its own with `launchOwnBrowser` (`test/helpers/own-browser.ts`): on the shared one it would let new windows of other tests load before their routes are set (D697). So one run shows as one to four browsers. At most five browser runs go at a time (AGENTS.md). Check `pgrep -fl chrome-headless-shell` and count the browsers before a browser run.
- The CLI is agent-facing: unknown flags, commands and config keys are errors that list the accepted ones (exit 2), and nothing prompts.
- Dependencies are pinned to exact versions (D6). A new dependency needs a DECISIONS.md entry first.
- Test first: write the failing test, see it fail, then write the code.
- The user docs (README.md, this file, `docs/*.md` apart from the decision logs and the product spec, and every `skills/**/*.md`) name only real commands and flags: `test/docs.test.ts` reads them from the CLI and fails otherwise. In prose, the product name followed by a lowercase word reads as a command, so write Smokejumper or rephrase. `skills/smokejumper/references/commands.md` is generated: after changing a command, a flag or a help text, add or edit its line in `scripts/skill-commands.ts` and run `npx -y pnpm@12.23.0 gen:skill-commands`; a test fails while the file is stale.

## Tests

- `unit` runs `*.test.ts` with no browser. `browser` runs `*.browser.test.ts`; its global setup (`test/browser-server.ts`) builds the CLI and launches one browser server, and test files run in parallel against it. Unit-only runs never build, so in a fresh clone run `build` once.
- CLI tests run the built `packages/cli/dist/cli.js` in a child process, connected to the shared browser (the Lighthouse tests: to their own) through `SMOKEJUMPER_BROWSER_WS` (D84).
- Write and review tests with the test-quality skill, [.agents/skills/test-quality/SKILL.md](.agents/skills/test-quality/SKILL.md) (also linked as `.claude/skills/test-quality`): behaviour over structure, exact oracles, the edge-case pass, a failing run seen first, and every guardrail shown firing.
- Property tests use `fast-check` and `@fast-check/vitest`. Mutation testing (`npx -y pnpm@12.23.0 mutate`) uses `vitest.mutation.config.ts`, which holds only the unit tests of the packages it mutates, so it starts no browser; a test that reads source text is left out there, since Stryker rewrites that text (D698); its incremental state and reports are in `.stryker-tmp/`.

## Continuous integration

`.github/workflows/ci.yml` checks a pull request in about five minutes, and one that changes only texts in about two. [docs/ci/README.md](docs/ci/README.md) has the figures.

| Job | What it runs | When |
| --- | --- | --- |
| `plan` | `scripts/ci-plan.ts`: the changed paths of the whole pull request decide which jobs run | always |
| `unit` | every unit test on Node 24, in six parts; they also hold the docs, the skill and the workflows to their rules | always |
| `oldest` | every unit test on Node 22.18.0, the oldest supported one | not for texts |
| `types` | `typecheck` and `build` | not for texts |
| `browser` | the browser tests, in six parts of about the same length | those of the changed packages and of every package that depends on them |
| `eval` | the fixture eval | not for texts |
| `action` | the Action itself, with the package packed from this commit, in five set-ups: a clean app and one with a planted fault, which must fail with exit code 1 (`action/test-app`), a plain HTML site for which the Action installs its own CLI (`action/test-site`, from `scripts/local-registry.ts`), a job that only reports, and the specs with a crawl | not for texts |
| `verify` | reads how all the others ended | always; it is the one required check |

- **In doubt, everything runs.** Texts are `docs/`, `skills/`, `commands/`, `site/` (it has a workflow of its own), `.changeset/`, `.agents/` and the texts at the root. A file under `src/` or `test/` of a package counts for that package. Any other path runs everything: a config, the lockfile, a workflow, a fixture, a script, a new folder.
- **A pull request into another branch runs everything too,** also when it changes only texts: GitHub keeps its check when it moves to `main`, and it then brings the code of that branch along.
- **`main` runs everything,** and there the browser tests and the `eval` run on Node 22.18.0 too. Look at that run after a merge and before a release.
- **`verify` passes only when every job that the plan named has passed.** A job that was skipped for any other reason fails it. A new job goes into its `needs`; `test/ci-workflow.test.ts` fails otherwise.
- **The parts are balanced by `test/browser-times.json`.** A new test file needs no entry. When one part takes much longer than the others, run `node scripts/ci-times.ts <run id> --write` with a full run.
- **A test that sometimes fails is a fault to fix.** There is no retry and no way to let a step fail unseen. The one `continue-on-error` is on the Action run that must fail, and the step after it fails the job unless that run ended with exit code 1 (`scripts/ci-action-check.ts`).

## The fixture and the eval loop

`fixtures/buggy-shop` is a Next.js App Router app with planted bugs, which must be found, and planted traps, which must not be flagged. `fixtures/buggy-shop/manifest.json` lists each one as `{ id, route, check, expected, modes, viewports?, match, needs?, pending? }`, where `expected` is `finding` (a planted bug), `no-finding` (a trap) or `clean` (a control route: `check` is `*`, `match` is `{}`, and any non-suppressed finding on it fails the gate). `modes` says whether `run`, `crawl` or both can reach it, `needs` marks items that need flows or a model, and `viewports` is the exact set of widths the finding must carry. A `finding` item needs a non-empty `match`. `pending: true` keeps an item out of recall until a later change makes it detectable, but not out of the gate: a run that detects a pending item (a new gating finding with its check, route, `match` keys and exact `viewports`) fails the gate, because the flag is stale, and the change that adds the check removes the flag and its reason. A pending item also carries a `pendingReason` that says why no check sees it yet (the lint rejects one without it, and a reason on an item that is not pending). An item with `check: perf` is scored apart (below): its `match.rule` must be one of the 13 perf rule ids (the lint rejects a missing or unknown one), it counts toward neither recall nor the gate, and the held-out manifest may not have one. An item with `check: security` is scored apart in the same way: its `match.rule` must be one of the seven security rule ids, and the held-out manifest may not have one. Every route has an approved spec in `fixtures/buggy-shop/smokejumper/specs/`.

The perf plants live under `/perf` (linked from `/about`): one page per audit rule (`/perf/oversized-image`, `uncompressed-text`, `no-cache-static`, `large-js`, `heavy-page`, `slow-api`, `render-blocking`, `lazy-offscreen`, `unused-js`) and `/perf/ok`, the near misses, which carries one `no-finding` trap per rule. `/perf/heavy-page` also has a `transferKb` budget in its spec (`budget-transfer`), and `/perf/ok` has budgets it stays under. No large file is committed: `fixtures/buggy-shop/lib/perf-payload.ts` generates every image, script, stylesheet and JSON body from a seed on each request, served by the route handlers under `app/perf-assets/[name]` and `app/api/perf/`. A perf page must not trigger any other check, and `/perf` itself must stay free of perf findings (its links do not prefetch, because Next would load the linked pages' images there).

The security plants live under `/security` (linked from `/about`): one page each for `missing-headers`, `server-disclosure`, `cookie-flags`, `open-cors`, `secret-in-page` and `secret-in-url`, and `/security/ok`, which carries one `no-finding` trap for each of those six rules. `mixed-content` has no planted page (it needs an https page, and the fixture is served over http); the check's own tests in `packages/checks/test` cover it.

`fixtures/held-out-vite` is a second app, a Vite and React single-page app with client routing, built to be different from the first on purpose: its bugs and traps are not buggy-shop's, so a check tuned on one is tested on the other. Nobody tunes a check against it; a check change that needs an edit of `fixtures/held-out-vite/manifest.json` needs a decision entry that says why (D165). It has the same manifest format, and its score is printed apart from buggy-shop's and gated the same way (recall over the items that are not pending is 100%, no false positive, no clean-route finding, no model call). It is served by `vite preview` on a free port that `eval` reads from the preview's output, next to two loopback backends that `scripts/held-out-backends.ts` starts on free ports: the app's separate API origin, which its config lists in `apiOrigins`, and a third party that it does not list.

`npx -y pnpm@12.23.0 eval`:

1. Builds the CLI, and the buggy-shop fixture unless its sources and the lockfile are unchanged since the last build; the held-out app is built on every run.
2. Refuses a busy port (exit 2), then starts buggy-shop on port 3100 (`FIXTURE_PORT`) with `PREVIEW_URL` pointing at it, and, once the browser is about to start, the held-out backends and preview on free ports.
3. Starts one browser server and runs the built CLI twice at once against it for buggy-shop, in its directory: `smokejumper run --json --no-model` and `smokejumper crawl http://localhost:3100/ --json`; then the same two runs for the held-out app, with its own preview URL.
4. Scores each run against its fixture's manifest. Recall is the planted bugs found out of those the mode can reach (items that need flows or a model, and pending items, are left out). A bug counts as found only when a new gating finding matches its check, route and `match` keys with exactly the item's `viewports`; a bug seen only as a non-gating, baseline or other-viewport finding is a miss. A false positive is any finding that matches no planted bug by check, route and `match` keys (pending bugs included), suppressed findings aside.
5. For buggy-shop, also runs `smokejumper plan --all --no-model` into an empty specs folder and checks that the drafts it writes all parse.
6. Prints one table per fixture (the held-out one also lists its pending items and why). Under the buggy-shop table it prints a perf section per mode, `perf (advisory, scored apart): <mode> recall <n>% (<found>/<applicable>), <n> false positive(s)`, because most `perf` findings never gate (a `slow-load` or `slow-request` over its fail limit can, and eval does not score gating) and the table above leaves them out. Found means any non-suppressed perf finding on the planted route with the planted rule (gating, status and viewports do not count); a false positive is any perf finding no planted perf item matches, on any route; the bar is 100% recall, no false positive, and every perf item's route reached by a completed pass, in both modes (D263). A `security (advisory, scored apart)` section follows for each mode, scored by the same rules over the `security` findings and items, with the same bar. `eval --url` is unchanged. It then exits 0 only when, for both fixtures and in both modes, recall is 100%, false positives are 0, no clean control route has a finding, the CLI itself exited 1 (it must gate on the planted bugs), no model call and no skipped flow happened (the committed action cache replays every fixture flow), no page pass was skipped or had a check throw and the budget did not run out (exit 1 would hide that, so the gate reads `pages[]`), and every clean control and trap route of the mode was reached by a completed page pass (a dropped nav link would otherwise leave a trap testing nothing; D193), and no pending item is detected (a stale flag); for the held-out app the beacon backend must also have received at least two beacons from the home page (a liveness check, so `trap-third-party-beacon` is not a trap that tested nothing); for buggy-shop the drafts must also parse and the perf and security sections must pass. It exits 1 otherwise, and 2 when the eval itself fails or a manifest is malformed.

The loop for a check change: add or adjust a trigger page and a clean page, run the check's browser test, then run the eval. When the eval reports a false positive, fix the check, never the expectation.

### Measuring noise on a real app: `eval --url`

`npx -y pnpm@12.23.0 eval --url https://your-app.example/` skips both fixtures, crawls that URL anonymously with no model (the crawl runs from an empty folder, so no project config, specs or auth apply), and writes `eval-url.json` (git-ignored) in the working directory: the findings per page, the distinct template groups (`groupKey`), the wall time and the pages per minute. There is no planted truth, so it exits 0 whatever it finds, unless the crawl did not complete (the CLI exited with a code other than 0 or 1, such as 3 or 130, or died on a signal, a check threw on a page, or the time budget ran out, which a gating finding's exit 1 would hide): then it still writes the file, with `exitCode`, `incompletePages` and `budgetExhausted`, prints `not measured: the crawl did not complete`, and exits 3 (D194). It exits 2 for a bad flag (a flag given twice, a flag with no value, or a `--url` that holds a user name or password, because the crawl is anonymous and the URL is written to `eval-url.json`) or an unreadable labels file. Only `--url` and `--labels` are accepted.

To measure the PLAN.md M7 target, review `eval-url.json` once and write `labels.json`, a list of `{ "fingerprint": "<finding fingerprint>", "label": "real" }` (or `"false-positive"`), then run the same command with `--labels labels.json`. It prints the false positives per 20 pages (distinct pages checked, not viewport passes; pages the time budget skipped are left out and counted in `skippedPages`, with a warning when any were skipped or the crawl did not complete) against the target of under 1, and lists findings nobody labelled and labels that match no finding in the run (the rate is a lower bound until none are unlabelled). A crawl that did not complete prints `not measured` instead of a target verdict. The exit code is 0, or 3 for such a crawl (D167, D194).

The weekly workflow `.github/workflows/real-targets.yml` runs this command on two real sites and lists every finding with no label in its job summary; it fails only when the eval exits 2, and emits a `::warning::` and a `not measured` line in the job summary when it exits 3. The labels live in `fixtures/real-targets/<site>.labels.json` (see `fixtures/real-targets/README.md`). It needs the optional secret `FOUNDRY_REPO_TOKEN` (read access to the private `abhijitbansal/foundry` repository) for the foundry job, which skips without it. A scheduled workflow runs only from the default branch, so it does not run until the workflow file is on `main`, and GitHub disables it after 60 days without repository activity (re-enable it in the Actions tab, or start it with `workflow_dispatch`).

### Reference reports and how to render them

`packages/cli/test/fixtures/reference/` holds the committed reports that the report page is tested against: `buggy-shop.report.json` and `buggy-shop.extras.json` (one real run of `fixtures/buggy-shop`), `buggy-shop-pass.report.json` (the same with its gating findings removed), and `v02.report.json` (a 0.2 report); `packages/cli/test/reference-fixture.ts` also builds two catch-all reports (one pattern route, 60 URLs, hostile text in every free-text field). Run ids, git facts, app versions and home folders in the files are pinned values, never those of the computer that made them (D321). To see the pages, set `SJ_RENDER_DIR` to an absolute path and run `npx -y pnpm@12.23.0 vitest run packages/cli/test/reference-render.test.ts`: it writes `<SJ_RENDER_DIR>/<name>/report.html` for each of the five names. Copy a run folder to `<SJ_RENDER_DIR>/buggy-shop/` first if you want the page to find its screenshots; the catch-all pages have none by design.

## Commits

Conventional commit messages, one logical change each, named files staged (never `git add -A`). Commit messages and pull request descriptions carry no attribution trailer: no `Generated with ...` line and no `Co-Authored-By:` line. Never push to `main`.
