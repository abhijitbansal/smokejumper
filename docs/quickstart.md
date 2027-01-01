# Quickstart

Smokejumper is a QA agent for web apps. It opens each page of your app in headless Chromium at phone, tablet and desktop widths, runs code checks for layout overflow, duplicate requests, console errors, failed requests, accessibility and broken links (records Web Vitals, and reports advisory performance, security and layout findings), and fails only on findings from checks that gate. Page specs in your repository name the routes to test and hold per-route suppressions, a baseline stops an existing app's known findings from failing CI, and the impact map works out which specs a git diff touches.

Code checks decide pass or fail and need no model or API key. An optional model (any OpenAI-compatible endpoint) drafts specs, resolves plain-English flow steps once into a committed action cache, and gives advisory judgments that never fail a build: see [docs/ai.md](ai.md). With no API key, your coding agent's own model can judge the invariants and draft the specs instead ([docs/review.md](review.md#judging-invariants-with-your-agent-no-api-key)).

## What it does

- **Code checks** at phone, tablet and 16-inch laptop sizes: layout overflow, console errors, failed requests, duplicate requests, accessibility (axe), broken links, plus Web Vitals and advisory performance audits (heavy pages, slow API calls, oversized images and more; they never fail a run unless a spec's budget gates, a page loads in over 10 s both of the two times it is loaded or a request to your own origin takes over 10 s, see [docs/checks.md](checks.md#perf)), advisory security audits (secrets in the page or a URL, missing headers, cookie flags and more, see [docs/checks.md](checks.md#security)) and advisory layout findings (a box over text or a button, content that runs into the next block, see [docs/checks.md](checks.md#layout)).
- **Crawl** any site with no setup (`crawl <url>`), or run **page specs** (`run`) with per-route suppressions, auth states and a baseline for an existing app.
- **Impact map**: `impact` and `run --changed` run only the specs a git diff touches, failing open to every spec; new routes get a draft spec in the run directory.
- **Flows** written in plain English, resolved once by a model into a committed action cache and replayed with no model; an **advisory judge** for spec invariants (with no API key, your coding agent's model judges them: `review --judge-only`).
- **`plan`** drafts specs for routes that have none (with no API key, `plan --pack` and `plan --ingest` let your coding agent's model draft them).
- **`routes`** lists every route the CLI can find and the spec that covers it; **`runs`** lists the runs on disk (`--run-id <name>` groups the runs of one task); **`analyze`** computes network statistics for a run, compares them with the previous run and writes a pack for your agent to find anomalies ([docs/analyze.md](analyze.md)).
- **Reports**: `report.json`, a self-contained `report.html` (the address that was scanned and the numbers of the run under the title, four levels of findings that say what to fix first, a Day page with a Night switch), `junit.xml` and a pull request comment `summary.md` ([docs/cli.md](cli.md#reporthtml)).
- **Signed in**: `auth from-chrome` or `auth login` saves a sign-in, and `crawl --auth <name>` crawls with it; a run that signs in never requests a logout or delete path ([docs/cli.md](cli.md#signed-in-safety)).
- **Logs**: `run`, `crawl`, `baseline`, `plan`, `review`, `analyze` and `auth` write a private run log in `~/.smokejumper/logs`; `logs` lists them and shows the slowest passes ([docs/cli.md](cli.md#logs)).
- **Compare runs**: see what is new, fixed, slower and faster since an earlier run, in the terminal, in the Compare tab of `report.html`, or with `compare` and `history` ([docs/analyze.md](analyze.md#comparing-runs)).
- **Next steps**: a command ends with a `next:` line that says what you may do next ([docs/cli.md](cli.md#next-steps)).
- A **Claude Code skill**, six slash commands such as `/smokejumper-qa`, and an `init` command. The whole tool on one page: [docs/guide.md](guide.md).

How it fits together: [docs/architecture.md](architecture.md) (with an [interactive diagram](diagrams/architecture.html)). Every doc: [docs/README.md](README.md).

## Requirements

- Node.js 22.18 or later (23.6 or later on the 23 line). Node strips TypeScript types itself, which is how the auth setup script loads. On an older Node the CLI exits 2 at once and says which version it found.
- Chromium, installed through Playwright (step 2 below).
- git, for `npx smokejumper impact` and `run --changed`.

## What it supports

| Use | Works on | Notes |
| --- | --- | --- |
| `crawl <url>` and `run` | Any web app that serves pages over HTTP, whatever it is built with | Chromium only. A crawl needs no setup; `run` needs a spec per route. |
| `impact` and `run --changed`, precise | Next.js App Router (`framework: 'nextjs-app'`) and Astro (`'astro'`) | The import graph maps a changed file to the routes and specs it reaches. |
| `impact` and `run --changed`, coarse | Vite, Next.js Pages Router, Remix, React Router and everything else (`'vite'`, `'generic'`, ...) | A changed source file selects specs only through the specs' `sources` globs, and otherwise runs every spec (it fails open, never to nothing). See [docs/impact.md](impact.md#adapters). |

## Steps

These steps work for a Next.js app or any other web app that serves pages over HTTP.

### Start from the agent skill

To let your coding agent do the running, start with its skill. With the package installed (step 1), run `npx smokejumper skills install`: it copies the skill the package carries into your repository (step 10).

Or start from the skill alone, before the package: `npx skills add abhijitbansal/smokejumper --skill smokejumper`. Name the skill: without `--skill`, the command also installs `test-quality`, a skill for contributors to this repository. The skill holds no CLI, so on first use it asks before it installs the pinned version. The installer, `npx skills`, is a separate tool, not Smokejumper: version 1.10.1 of it sends usage data unless `DISABLE_TELEMETRY=1` (or `DO_NOT_TRACK=1`) stands in front of the command. A step-by-step run of this route, with prompts to try, is on the [Try it page](https://abhijitbansal.github.io/smokejumper/try.html) of the [showcase site](https://abhijitbansal.github.io/smokejumper/).

### 1. Install

```sh
npm i -D smokejumper
```

In a pnpm or Yarn project, use your own manager (`pnpm add -D smokejumper`, `yarn add -D smokejumper`). When the project has its lockfile but that program is not on the computer, npm is enough:

- **No `node_modules` yet:** `npm i -D --no-package-lock smokejumper@0.10.0`. It leaves `pnpm-lock.yaml` or `yarn.lock` as it is and writes no `package-lock.json`. Without the flag, npm writes a `package-lock.json` and also rewrites a `yarn.lock`. Your lockfile does not list Smokejumper then: run your own manager's install before you commit `package.json`.
- **`node_modules` made by pnpm:** do not run npm over it. npm takes pnpm's links for your own folders and tries to install the development tools of your packages too (a dry run with three dependencies listed 619 packages to add instead of 1), and `--no-package-lock` does not change that. Run pnpm through npm instead, in the version of the `packageManager` field or the one that made the lockfile: `npx -y pnpm@<version> add -D smokejumper@0.10.0`. Another major version can rewrite the lockfile.
- **`workspace:` versions in `package.json`:** npm cannot read them and stops with `EUNSUPPORTEDPROTOCOL`. Run pnpm or Yarn.

To try an unreleased build instead, build it from source and install the tarball into your app: see [CONTRIBUTING.md](../CONTRIBUTING.md#use-a-local-build-in-your-app).

### 2. Install Chromium

```sh
npx playwright install chromium
```

npm links the `playwright` package the CLI depends on (1.64.1), so this installs the Chromium build it expects. If `npx playwright --version` prints another version (pnpm, Yarn, or a project with its own Playwright), run `npx playwright@1.64.1 install chromium` instead.

### 3. Write the starter files

```sh
npx smokejumper init
```

It writes `smokejumper.config.yaml`, `smokejumper/specs/.gitkeep`, `smokejumper/specs/specs.yaml` (the legend of the spec keys and no spec), and `smokejumper/auth.setup.ts` (`.mts` when `package.json` has no `"type": "module"`), and adds `**/.smokejumper/runs/` and `.auth/` to `.gitignore`. It never overwrites a file: each one that exists is listed as skipped. The framework is `nextjs-app` when `package.json` lists `next` and an `app/` or `src/app/` directory exists, else `astro` when it lists `astro`, else `vite` when it lists `vite`, else `generic`; `--framework` picks one (`nextjs-app`, `astro`, `vite` or `generic`), and the first line `init` prints names the one it wrote.

The config lists every setting: the ones `init` found are on, the rest are commented out at their default, each with one line that explains it. `npx smokejumper init --print-config` prints it and writes nothing, so you can see the settings an older config does not list. In a git repository you can run the commands from a subfolder: they find the config above ([docs/cli.md](cli.md#where-the-config-is-looked-for)).

The config is YAML. A secret or a preview address comes from the environment, as `${NAME}` or `${NAME:-text}` ([docs/config.md](config.md#environment-variables)). In a package without `"type": "module"`, `init` writes the sign-in script as `.mts` so Node prints no `MODULE_TYPELESS_PACKAGE_JSON` warning. A project with a `smokejumper.config.ts` from before 0.4.0: see [Coming from a TypeScript config](config.md#coming-from-a-typescript-config).

`init` writes the adapter it detects: `nextjs-app`, `astro`, `vite` or `generic`. Check the line it printed; change `framework` in the config if it guessed wrong. It only matters for `impact` and `run --changed` (step 8).

### 4. Crawl the running app

Start your app. `init` wrote its framework's dev-server address as `baseURL` (port 3000 for Next and `generic`, 4321 for Astro, 5173 for Vite); if your app is elsewhere, set `baseURL` in `smokejumper.config.yaml` to its address first. Then crawl that same address (shown here for port 3000):

```sh
npx smokejumper crawl http://localhost:3000
```

A crawl applies the project's specs, auth, `http` options, `apiOrigins` and baseline only when the URL has the origin of the config's `baseURL`. Another origin (`localhost` and `127.0.0.1` differ) prints `crawl: <origin> is not this project's baseURL; running anonymously` and ignores them; `--project` applies them anyway. `SMOKEJUMPER_HEADERS` is the exception: it applies to any crawl, so do not export it when you crawl a site that must not see the token (see [docs/config.md](config.md#http)).

If the front end calls an API on another origin (another host or port), list that origin in `apiOrigins` in the config. A failed fetch or XHR to an origin that is not listed is ignored, so without the key the crawl and `run` miss a broken API call: see [docs/config.md](config.md#apiorigins).

The crawl follows same-origin links from the start URL (up to 50 pages), loads each page at four screen sizes (phone, tablet, 16-inch Windows laptop, 16-inch MacBook Pro), and runs every check. It needs no specs and never clicks or submits anything. A link whose query makes a visit do something, such as `?add-to-cart=5`, is left out ([`crawl.excludeQuery`](config.md#crawl)), and a crawl of a site that is not your `baseURL` obeys its `robots.txt` (`--ignore-robots` turns that off). It prints a verdict line and the path of `report.html` on stderr; `npx smokejumper report` opens the latest report, and `npx smokejumper report --print` prints its path.

Against a development server (`next dev`, `vite`), add `--dev-server`: React StrictMode fires effects twice in development, so duplicate requests are then reported without gating. A production build (`npm run build && npm start`) needs no flag.

The code checks catch what a rule can describe. For what a manual tester would notice (wording, layout that looks wrong, confusing UX), run `npx smokejumper review` on the latest run: it reads the run's files and writes a review pack (`pack.md`, with the screenshots and page text of each route and the code findings to skip) for a coding agent to review. The pack also names jobs that look at the screens only, two routes each (`visual-1.md` and so on; `--no-visual` leaves them out). It makes no model call itself; `npx smokejumper review '<run directory>' --ingest '<run directory>/review/answer.json'` (the command `pack.md` prints; name the run directory, since a bare `--ingest` reads the latest run) then attaches the agent's findings to the report as an "AI review (advisory)" section, and a review's findings never gate. The `smokejumper` skill (`skills/smokejumper/references/review.md`) walks any coding agent through the whole flow: [docs/review.md](review.md) (where each agent loads it from, the answer format, cost) and [docs/cli.md](cli.md#review) (the command).

### 5. Write a spec

One Markdown file per route in `smokejumper/specs/`, for example `smokejumper/specs/checkout.md`. Many small specs can instead share one compact `smokejumper/specs/specs.yaml` ([docs/specs.md](specs.md)), and `npx smokejumper routes` lists the routes of the app with and without a spec (the skill's bootstrap reference fills the gaps). A Markdown spec looks like this:

```markdown
---
route: /checkout
purpose: Let a shopper review the cart and place an order.
status: approved
---
```

A spec without `status: approved` is a draft: it runs and reports, but never fails the build. Dynamic routes add a concrete `url`, for example `route: /products/[id]` with `url: /products/1`. Every key, suppression grammar and validation rule is in [docs/specs.md](specs.md).

A spec may also carry `summary`, `criticality` (`high`, `normal` or `low`), `tags` and a `reviewed` stamp: the report shows them and `--tag` picks specs by tag ([docs/specs.md](specs.md#frontmatter-keys)). The AI review refreshes the tool-written fields of a draft in place; a change to an approved spec, to a field you wrote or to `flows` is a proposal that `smokejumper spec proposals` shows and `smokejumper spec accept` applies on your yes ([docs/specs.md](specs.md#refreshing-specs)). `smokejumper plan --refresh` does the same for specs no review covered, and `smokejumper review --no-spec-refresh` leaves the spec files alone.

For a page behind a login, give the spec `auth: user`. `npx smokejumper auth from-chrome user` saves the sign-in of your running Chrome for it (delete `setup` and `env` from the `auth.user` entry first). For a sign-in that cannot be copied, `npx smokejumper auth login user` opens a window where you sign in by hand. See [config.md](config.md#auth-sign-in-states).

### 6. Run the specs

```sh
npx smokejumper run
```

It loads every spec in `smokejumper/specs/` and runs the checks on each spec's URL at each viewport, against the config's `baseURL` (`PREVIEW_URL` when set, else the dev-server address `init` wrote: `http://localhost:3000` for Next and `generic`, `http://localhost:4321` for Astro, `http://localhost:5173` for Vite; edit it if your app runs elsewhere). `--base-url` overrides it and `--spec <glob>` picks specs by id. A finding on an approved spec that gates makes the exit code 1. Add `--dev-server` against a development server, as with the crawl.

Without `SMOKEJUMPER_API_KEY` (the config's `model.apiKeyEnv`) the report carries the warning `no model: SMOKEJUMPER_API_KEY is not set, so the CLI calls no model: flows replay from the action cache, and spec rules that need judgment are left to your coding agent`; the `smokejumper` skill has your coding agent's own model judge the invariants and draft specs instead ([docs/review.md](review.md#judging-invariants-with-your-agent-no-api-key)). The summary counts it in a line `N warning(s) (see the report, or use --verbose)`, where N includes every other warning. Code checks are unaffected; `--no-model` silences the warning.

When a run fails, the summary lists up to 10 gating findings, one per line as `[severity] source route@viewports: message`. Open `report.html` for the evidence, then fix the app, ignore the finding (`smokejumper ignore <id> --reason "..."`), suppress it in the spec with a reason (a 403 on an admin link or a poller that asks again on purpose are typical: [docs/specs.md](specs.md#suppressions)), or record it in the baseline (step 7).

From the second run on, the summary has a `compare:` line: what is new, fixed and still there since an earlier run of the same group, else of the same command and address. `npx smokejumper compare` prints the whole difference and draws the report again with it (`--with <run>` picks any run), and `npx smokejumper history` lists your runs over time (`--route <path>` shows the times of one page).

### 7. Record a baseline on an existing app

```sh
npx smokejumper baseline
```

It runs the specs, writes every finding that is not suppressed to `smokejumper/baseline.json` and exits 0. Commit the file: later runs and crawls mark those findings `baseline`, and only new ones gate. `npx smokejumper baseline --crawl http://localhost:3000` records what a crawl finds instead (a URL that is not the config's `baseURL` is refused with exit 2 unless you pass `--project`, so another site's findings never land in your baseline). It takes `--base-url` and `--dev-server` like `run`. Re-baselining replaces the entries of the routes it visited and keeps the rest, so `--spec checkout` touches only that spec's routes; `--prune` also drops the entries of routes it did not visit. A run that did not complete (a skipped page pass, or a page that did not load or was sent to the login page or another origin) writes nothing and exits 3: a page that was never tested is never recorded, and a `page` finding in the file never hides one.

### 8. See what a change touches

```sh
npx smokejumper impact --base origin/main
```

It maps the files your branch changed since it left `origin/main` (plus uncommitted ones) to the specs they affect, and runs no browser. When it cannot tell, it escalates to every spec. See [docs/impact.md](impact.md).

### 9. Run it in CI

`npx smokejumper init --ci` writes a GitHub workflow for your project: on each pull request (or each push, with `--on push`) it installs and builds your app and runs `npx smokejumper ci` through [the Action](action.md). How the app starts, specs or a crawl, which checks, whether a finding fails the job and whether a model is called are the [`ci` block](config.md#ci) of your config. Run `npx smokejumper ci` on your computer first: it is the same job.

On another CI, run that command yourself after the build. Check out with full history so that the base branch exists, and give `--base origin/main`. Any non-zero exit fails the job: 1 is a gating finding, 2 a config or setup error, 3 a run that did not complete.

### 10. Use the skill

One skill ships in `skills/`. [skills/smokejumper/SKILL.md](../skills/smokejumper/SKILL.md) teaches Claude Code to check what a change touches, run the affected specs against your dev server, read `report.json` and fix the gating findings; with no API key it then has the agent's own model judge the invariants and draft specs for new routes. Its review reference ([skills/smokejumper/references/review.md](../skills/smokejumper/references/review.md)) has any coding agent review the pages like a manual tester after a run and attach the findings to the report ([docs/review.md](review.md) says where each agent loads it from). Install it with `npx smokejumper skills install`, which copies it into `.claude/skills/` and `.agents/skills/` at your repository root and never overwrites a file you edited; `npx smokejumper skills install --global` installs it for every project, under your home directory. The same command adds six slash commands to Claude Code: `/smokejumper-qa`, `/smokejumper-crawl`, `/smokejumper-setup`, `/smokejumper-specs`, `/smokejumper-ai-review` and `/smokejumper-compare` (as a plugin, `/smokejumper:qa` and so on; [docs/review.md](review.md)). Before its first run the skill also asks, as a separate question from the review, whether to draft specs for the routes that have none; it drafts them only on your yes, and every draft is `status: draft` until you approve it. This repository is also a Claude Code plugin (`.claude-plugin/plugin.json`) that carries it.
