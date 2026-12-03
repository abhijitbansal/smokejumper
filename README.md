# smokejumper

Smokejumper is a QA agent for web apps. It opens each page of your app in headless Chromium at phone, tablet and desktop widths, runs code checks for layout overflow, duplicate requests, console errors, failed requests, accessibility and broken links (and records Web Vitals), and fails only on findings from checks that gate. Page specs in your repository name the routes to test and hold per-route suppressions, a baseline stops an existing app's known findings from failing CI, and the impact map works out which specs a git diff touches.

Everything described here runs with no model and no API key: code checks decide pass or fail.

Status: v0.1 is in development and not published to npm yet. Spec flows and invariants are parsed and validated, but not run yet. Running flows and the advisory judge: see `docs/ai.md` (lands with the AI layer).

## Requirements

- Node.js 22.18 or later. Node strips TypeScript types itself, which is how `smokejumper.config.ts` and the auth setup script load.
- Chromium, installed through Playwright (step 2 below).
- git, for `npx smokejumper impact`.

## Quickstart

These steps work for a Next.js app or any other web app that serves pages over HTTP.

### 1. Install

```sh
npm i -D smokejumper
```

This works once the package is published. For now, build it from source and install the tarball into your app: see [CONTRIBUTING.md](CONTRIBUTING.md#use-a-local-build-in-your-app).

### 2. Install Chromium

```sh
npx playwright install chromium
```

npm links the `playwright` package the CLI depends on (1.64.1), so this installs the Chromium build it expects. If `npx playwright --version` prints another version (pnpm, Yarn, or a project with its own Playwright), run `npx playwright@1.64.1 install chromium` instead.

### 3. Write the starter files

```sh
npx smokejumper init
```

It writes `smokejumper.config.ts`, `smokejumper/specs/.gitkeep`, `smokejumper/auth.setup.ts` and `.github/workflows/smokejumper.yml`, and adds `**/.smokejumper/runs/` and `.auth/` to `.gitignore`. It never overwrites a file: each one that exists is listed as skipped. The framework is `nextjs-app` when `package.json` lists `next` and an `app/` or `src/app/` directory exists, else `generic`; `--framework` picks one.

If your `package.json` has no `"type": "module"`, Node prints a `MODULE_TYPELESS_PACKAGE_JSON` warning every time it loads the config. Rename the file to `smokejumper.config.mts` to remove it.

### 4. Crawl the running app

Start your app, then crawl it (use your app's URL if it is not on port 3000):

```sh
npx smokejumper crawl http://localhost:3000
```

The crawl follows same-origin links from the start URL (up to 50 pages), loads each page at 375, 768 and 1440 px, and runs every check. It needs no specs and never clicks or submits anything. It prints a verdict line and the path of `report.html` on stderr; `npx smokejumper report` opens the latest report, and `npx smokejumper report --print` prints its path.

Against a development server (`next dev`, `vite`), add `--dev-server`: React StrictMode fires effects twice in development, so duplicate requests are then reported without gating. A production build (`npm run build && npm start`) needs no flag.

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

It loads every spec in `smokejumper/specs/` and runs the checks on each spec's URL at each viewport, against the config's `baseURL` (`PREVIEW_URL` when set, else `http://localhost:3000`; edit it if your app runs elsewhere). `--base-url` overrides it and `--spec <glob>` picks specs by id. A finding on an approved spec that gates makes the exit code 1. Add `--dev-server` against a development server, as with the crawl.

### 7. Record a baseline on an existing app

```sh
npx smokejumper baseline
```

It runs the specs, writes every finding that is not suppressed to `smokejumper/baseline.json` and exits 0. Commit the file: later runs and crawls mark those findings `baseline`, and only new ones gate. `npx smokejumper baseline --crawl http://localhost:3000` records what a crawl finds instead.

### 8. See what a change touches

```sh
npx smokejumper impact --base origin/main
```

It maps the files your branch changed since it left `origin/main` (plus uncommitted ones) to the specs they affect, and runs no browser. When it cannot tell, it escalates to every spec. See [docs/impact.md](docs/impact.md).

### 9. Run it in CI

`init` wrote `.github/workflows/smokejumper.yml`, which uses the composite GitHub Action in [action/](action/README.md): it restores the action cache, installs Chromium, waits for your app or preview deploy, runs the specs, uploads the run directory and upserts one pull request comment. The action's run step passes flags for changed-only runs and the judge that the CLI does not accept yet; read [docs/action.md](docs/action.md) before you rely on it.

### 10. Use the Claude Code skill

[skills/smokejumper/SKILL.md](skills/smokejumper/SKILL.md) teaches Claude Code to check what a change touches, run the affected specs against your dev server, read `report.json` and fix the gating findings. Copy the `skills/smokejumper/` folder into your project's `.claude/skills/` (or `~/.claude/skills/` for every project). This repository is also a Claude Code plugin (`.claude-plugin/plugin.json`). Two of its steps, the changed-only run and drafting specs for new routes, need CLI features that land later; until then it can run every spec with `npx smokejumper run --dev-server --json`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Pass: no gating findings. |
| 1 | At least one gating finding. |
| 2 | Config, spec or infrastructure error, or a usage error (unknown command or flag, missing argument). |
| 3 | The budget ran out before the run completed. Today that is the time budget, `budget.maxMinutes`: page passes not started in time are skipped. |

A gating finding outranks a budget stop: a run with both exits 1.

## Documentation

- [docs/cli.md](docs/cli.md): every command and flag, outputs, the run directory, exit codes and environment variables.
- [docs/specs.md](docs/specs.md): the spec format, suppressions, drafts and approval.
- [docs/config.md](docs/config.md): every config key and default, auth setup scripts.
- [docs/checks.md](docs/checks.md): what each check detects, severity and gating, built-in false-positive rules, limitations.
- [docs/impact.md](docs/impact.md): how a diff maps to specs.
- [docs/action.md](docs/action.md): the GitHub Action and an example workflow.
- [docs/report-schema.md](docs/report-schema.md): the `report.json` schema.
- [CONTRIBUTING.md](CONTRIBUTING.md): building, testing and the fixture eval.

## License

Apache-2.0. See [LICENSE](LICENSE).
