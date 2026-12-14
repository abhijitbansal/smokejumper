# smokejumper

Smokejumper is a QA agent for web apps. It opens each page of your app in headless Chromium at phone, tablet and desktop widths, runs code checks for layout overflow, duplicate requests, console errors, failed requests, accessibility and broken links (and records Web Vitals), and fails only on findings from checks that gate. Page specs in your repository name the routes to test and hold per-route suppressions, a baseline stops an existing app's known findings from failing CI, and the impact map works out which specs a git diff touches.

Code checks decide pass or fail and need no model or API key. An optional model (any OpenAI-compatible endpoint) drafts specs, resolves plain-English flow steps once into a committed action cache, and gives advisory judgments that never fail a build: see [docs/ai.md](docs/ai.md). With no API key, your coding agent's own model can judge the invariants and draft the specs instead ([docs/review.md](docs/review.md#judging-invariants-with-your-agent-no-api-key)).

Status: 0.1.0 is published on npm as [`smokejumper`](https://www.npmjs.com/package/smokejumper).

## What it does

- **Code checks** at 375, 768 and 1440 px: layout overflow, console errors, failed requests, duplicate requests, accessibility (axe), broken links, plus Web Vitals.
- **Crawl** any site with no setup (`crawl <url>`), or run **page specs** (`run`) with per-route suppressions, auth states and a baseline for an existing app.
- **Impact map**: `impact` and `run --changed` run only the specs a git diff touches, failing open to every spec; new routes get a draft spec in the run directory.
- **Flows** written in plain English, resolved once by a model into a committed action cache and replayed with no model; an **advisory judge** for spec invariants (with no API key, your coding agent's model judges them: `review --judge-only`).
- **`plan`** drafts specs for routes that have none (with no API key, `plan --pack` and `plan --ingest` let your coding agent's model draft them).
- **Reports**: `report.json`, a self-contained `report.html`, `junit.xml` and a pull request comment `summary.md`.
- A **Claude Code skill** and an `init` command.

How it fits together: [docs/architecture.md](docs/architecture.md) (with an [interactive diagram](docs/diagrams/architecture.html)). Every doc: [docs/README.md](docs/README.md).

## Requirements

- Node.js 22.18 or later (23.6 or later on the 23 line). Node strips TypeScript types itself, which is how `smokejumper.config.ts` and the auth setup script load. On an older Node the CLI exits 2 at once and says which version it found.
- Chromium, installed through Playwright (step 2 below).
- git, for `npx smokejumper impact` and `run --changed`.

## What it supports

| Use | Works on | Notes |
| --- | --- | --- |
| `crawl <url>` and `run` | Any web app that serves pages over HTTP, whatever it is built with | Chromium only. A crawl needs no setup; `run` needs a spec per route. |
| `impact` and `run --changed`, precise | Next.js App Router (`framework: 'nextjs-app'`) and Astro (`'astro'`) | The import graph maps a changed file to the routes and specs it reaches. |
| `impact` and `run --changed`, coarse | Vite, Next.js Pages Router, Remix, React Router and everything else (`'vite'`, `'generic'`, ...) | A changed source file selects specs only through the specs' `sources` globs, and otherwise runs every spec (it fails open, never to nothing). See [docs/impact.md](docs/impact.md#adapters). |

## Quickstart

These steps work for a Next.js app or any other web app that serves pages over HTTP.

### 1. Install

```sh
npm i -D smokejumper
```

To try an unreleased build instead, build it from source and install the tarball into your app: see [CONTRIBUTING.md](CONTRIBUTING.md#use-a-local-build-in-your-app).

### 2. Install Chromium

```sh
npx playwright install chromium
```

npm links the `playwright` package the CLI depends on (1.64.1), so this installs the Chromium build it expects. If `npx playwright --version` prints another version (pnpm, Yarn, or a project with its own Playwright), run `npx playwright@1.64.1 install chromium` instead.

### 3. Write the starter files

```sh
npx smokejumper init
```

It writes `smokejumper.config.ts` (`.mts` when `package.json` has no `"type": "module"`), `smokejumper/specs/.gitkeep`, and `smokejumper/auth.setup.ts` (`.mts` likewise), and adds `**/.smokejumper/runs/` and `.auth/` to `.gitignore`. It never overwrites a file: each one that exists is listed as skipped. The framework is `nextjs-app` when `package.json` lists `next` and an `app/` or `src/app/` directory exists, else `astro` when it lists `astro`, else `vite` when it lists `vite`, else `generic`; `--framework` picks one (`nextjs-app`, `astro`, `vite` or `generic`), and the first line `init` prints names the one it wrote.

In a package without `"type": "module"`, `init` writes `.mts` files so Node prints no `MODULE_TYPELESS_PACKAGE_JSON` warning.

`init` writes the adapter it detects: `nextjs-app`, `astro`, `vite` or `generic`. Check the line it printed; change `framework` in the config if it guessed wrong. It only matters for `impact` and `run --changed` (step 8).

### 4. Crawl the running app

Start your app. `init` wrote its framework's dev-server address as `baseURL` (port 3000 for Next and `generic`, 4321 for Astro, 5173 for Vite); if your app is elsewhere, set `baseURL` in `smokejumper.config.ts` (or `.mts`) to its address first. Then crawl that same address (shown here for port 3000):

```sh
npx smokejumper crawl http://localhost:3000
```

A crawl applies the project's specs, auth, `http` options, `apiOrigins` and baseline only when the URL has the origin of the config's `baseURL`. Another origin (`localhost` and `127.0.0.1` differ) prints `crawl: <origin> is not this project's baseURL; running anonymously` and ignores them; `--project` applies them anyway. `SMOKEJUMPER_HEADERS` is the exception: it applies to any crawl, so do not export it when you crawl a site that must not see the token (see [docs/config.md](docs/config.md#http)).

If the front end calls an API on another origin (another host or port), list that origin in `apiOrigins` in the config. A failed fetch or XHR to an origin that is not listed is ignored, so without the key the crawl and `run` miss a broken API call: see [docs/config.md](docs/config.md#apiorigins).

The crawl follows same-origin links from the start URL (up to 50 pages), loads each page at 375, 768 and 1440 px, and runs every check. It needs no specs and never clicks or submits anything. It prints a verdict line and the path of `report.html` on stderr; `npx smokejumper report` opens the latest report, and `npx smokejumper report --print` prints its path.

Against a development server (`next dev`, `vite`), add `--dev-server`: React StrictMode fires effects twice in development, so duplicate requests are then reported without gating. A production build (`npm run build && npm start`) needs no flag.

The code checks catch what a rule can describe. For what a manual tester would notice (wording, layout that looks wrong, confusing UX), run `npx smokejumper review` on the latest run: it reads the run's files and writes a review pack (`pack.md`, with the screenshots and page text of each route and the code findings to skip) for a coding agent to review. It makes no model call itself; `npx smokejumper review '<run directory>' --ingest '<run directory>/review/answer.json'` (the command `pack.md` prints; name the run directory, since a bare `--ingest` reads the latest run) then attaches the agent's findings to the report as an "AI review (advisory)" section, and a review's findings never gate. The `smokejumper` skill (`skills/smokejumper/references/review.md`) walks any coding agent through the whole flow: [docs/review.md](docs/review.md) (where each agent loads it from, the answer format, cost) and [docs/cli.md](docs/cli.md#review) (the command).

### 5. Write a spec

One Markdown file per route in `smokejumper/specs/`, for example `smokejumper/specs/checkout.md`:

```markdown
---
route: /checkout
purpose: Let a shopper review the cart and place an order.
status: approved
---
```

A spec without `status: approved` is a draft: it runs and reports, but never fails the build. Dynamic routes add a concrete `url`, for example `route: /products/[id]` with `url: /products/1`. Every key, suppression grammar and validation rule is in [docs/specs.md](docs/specs.md).

### 6. Run the specs

```sh
npx smokejumper run
```

It loads every spec in `smokejumper/specs/` and runs the checks on each spec's URL at each viewport, against the config's `baseURL` (`PREVIEW_URL` when set, else the dev-server address `init` wrote: `http://localhost:3000` for Next and `generic`, `http://localhost:4321` for Astro, `http://localhost:5173` for Vite; edit it if your app runs elsewhere). `--base-url` overrides it and `--spec <glob>` picks specs by id. A finding on an approved spec that gates makes the exit code 1. Add `--dev-server` against a development server, as with the crawl.

Without `SMOKEJUMPER_API_KEY` (the config's `model.apiKeyEnv`) the report carries the warning `no model: ...`: flows replay from the cache and the judge is skipped; the `smokejumper` skill has your coding agent's own model judge the invariants and draft specs instead ([docs/review.md](docs/review.md#judging-invariants-with-your-agent-no-api-key)). The summary counts it in a line `N warning(s) (see the report, or use --verbose)`, where N includes every other warning. Code checks are unaffected; `--no-model` silences the warning.

When a run fails, the summary lists up to 10 gating findings, one per line as `[severity] source route@viewports: message`. Open `report.html` for the evidence, then fix the app, suppress the finding in the spec with a reason (a 403 on an admin link or a poller that asks again on purpose are typical: [docs/specs.md](docs/specs.md#suppressions)), or record it in the baseline (step 7).

### 7. Record a baseline on an existing app

```sh
npx smokejumper baseline
```

It runs the specs, writes every finding that is not suppressed to `smokejumper/baseline.json` and exits 0. Commit the file: later runs and crawls mark those findings `baseline`, and only new ones gate. `npx smokejumper baseline --crawl http://localhost:3000` records what a crawl finds instead (a URL that is not the config's `baseURL` is refused with exit 2 unless you pass `--project`, so another site's findings never land in your baseline). It takes `--base-url` and `--dev-server` like `run`. Re-baselining replaces the entries of the routes it visited and keeps the rest, so `--spec checkout` touches only that spec's routes; `--prune` also drops the entries of routes it did not visit. A run that did not complete (a skipped page pass, or a page that did not load or was sent to the login page or another origin) writes nothing and exits 3: a page that was never tested is never recorded, and a `page` finding in the file never hides one.

### 8. See what a change touches

```sh
npx smokejumper impact --base origin/main
```

It maps the files your branch changed since it left `origin/main` (plus uncommitted ones) to the specs they affect, and runs no browser. When it cannot tell, it escalates to every spec. See [docs/impact.md](docs/impact.md).

### 9. Run it in CI

CI support (a GitHub Action) is not part of 0.1.0 and will come in a later release; `init` writes no workflow. Until then, a CI job can run `npx smokejumper run --changed --base origin/main` itself (check out with full history so the base ref exists, and start your app or point `--base-url` at a preview deploy); any non-zero exit fails the job: 1 is a gating finding, 2 a config or setup error, 3 a run that did not complete. The unreleased Action's design is in [docs/action.md](docs/action.md).

### 10. Use the skills

One skill ships in `skills/`. [skills/smokejumper/SKILL.md](skills/smokejumper/SKILL.md) teaches Claude Code to check what a change touches, run the affected specs against your dev server, read `report.json` and fix the gating findings; with no API key it then has the agent's own model judge the invariants and draft specs for new routes. Its review reference ([skills/smokejumper/references/review.md](skills/smokejumper/references/review.md)) has any coding agent review the pages like a manual tester after a run and attach the findings to the report ([docs/review.md](docs/review.md) says where each agent loads it from). Install it with `npx smokejumper skills install`, which copies it into `.claude/skills/` and `.agents/skills/` at your repository root and never overwrites a file you edited; `npx smokejumper skills install --global` installs it for every project, under your home directory. This repository is also a Claude Code plugin (`.claude-plugin/plugin.json`) that carries it.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Pass: no gating findings. |
| 1 | At least one gating finding. |
| 2 | Config, spec or infrastructure error, or a usage error (unknown command or flag, missing argument), or a run that stopped early on an error (the browser disconnected): the partial `report.json` then has `exitCode` 2. |
| 3 | The run did not complete and nothing gates: the time budget (`budget.maxMinutes`, page passes not started in time are skipped) or the model budget (`budget.maxUsdPerRun`, flow steps and judgments are reported as `skipped-budget`) ran out; a check threw on a page (listed in `pages[].incomplete` and shown as a JUnit `<error>`); or a flow of an approved spec had no model or cached action to run it with. |

A gating finding outranks a budget stop: a run with both exits 1.

## Documentation

- [docs/cli.md](docs/cli.md): every command and flag, outputs, the run directory, exit codes and environment variables.
- [docs/specs.md](docs/specs.md): the spec format, suppressions, drafts and approval.
- [docs/config.md](docs/config.md): every config key and default, auth setup scripts.
- [docs/checks.md](docs/checks.md): what each check detects, severity and gating, built-in false-positive rules, limitations.
- [docs/impact.md](docs/impact.md): how a diff maps to specs.
- [docs/action.md](docs/action.md): the planned GitHub Action (unreleased, not part of 0.1.0) and its design.
- [docs/report-schema.md](docs/report-schema.md): the `report.json` schema.
- [docs/ai.md](docs/ai.md): flows, the action cache, the judge, `plan`, providers and budget.
- [docs/review.md](docs/review.md): AI review of the pages, judging invariants with your agent (no API key), the review skill and the answer format.
- [docs/architecture.md](docs/architecture.md): architecture diagrams; [docs/README.md](docs/README.md): index of every doc.
- [CONTRIBUTING.md](CONTRIBUTING.md): building, testing and the fixture eval.

## License

Apache-2.0. See [LICENSE](LICENSE).
