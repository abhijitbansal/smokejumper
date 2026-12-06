# Config

The config is one file at the root of your app, `smokejumper.config.ts`, which `npx smokejumper init` writes for you. Only `baseURL` is required; every other key has a default.

## The config file

- Names, in lookup order: `smokejumper.config.ts`, `smokejumper.config.mts`, `smokejumper.config.mjs`, `smokejumper.config.js`. They are looked for in the working directory only (`--cwd`, default the current directory), never in parent directories.
- `--config <file>` names the file instead, relative to the working directory. A file that does not exist is an error.
- The directory that holds the config is the project root. `specsDir`, `runsDir`, `cache.dir`, `baseline.file`, the `auth` paths and the impact map's paths are all relative to it.
- The file must default-export the config. `defineConfig` returns its argument unchanged and only adds types.
- Node loads the file with a dynamic import and strips TypeScript types itself (Node 22.18 or later), so write only TypeScript that can be erased: types and interfaces are fine, `enum`, `namespace` and constructor parameter properties are not.
- The `init` template imports `defineConfig` from `smokejumper`, so the package has to be installed in the project.
- If your `package.json` has no `"type": "module"`, Node prints a `MODULE_TYPELESS_PACKAGE_JSON` warning each time it loads a `.ts` config or setup script. `init` avoids this: in such a package it writes `smokejumper.config.mts` and `smokejumper/auth.setup.mts` (an `.mts` file is always an ES module); with `"type": "module"` it writes `.ts` files. An existing `.ts` config or setup script can be renamed to `.mts` (update `auth.<name>.setup` too).

`run`, `baseline` (without `--crawl`) and `impact` need a config and exit 2 without one. `crawl`, `baseline --crawl` and `report` work without one, using the defaults below (`crawl` takes its base URL from the URL you give it). `comment` does not read the config.

This is the config `init` writes, without its comments (the framework is `nextjs-app` or `generic`, as detected):

```ts
import { defineConfig } from 'smokejumper';

export default defineConfig({
  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3000',
  framework: 'nextjs-app',
  auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
});
```

The generated file's comment on `framework` mentions changed-only runs, which `run` does not support yet; today `framework` is used by `npx smokejumper impact`.

## Errors

Config errors exit 2 and name the file. Unknown keys, at the top level or inside `model`, `cache`, `budget`, `crawl`, `baseline` and `impact`, list the accepted keys:

```text
error: /app/smokejumper.config.ts: unknown config key "framwork"; accepted keys: baseURL, framework, specsDir, viewports, auth, loginPaths, model, cache, budget, crawl, baseline, impact, runsDir, concurrency
error: /app/smokejumper.config.ts: unknown config key "budget.maxUsd"; accepted keys: maxUsdPerRun, maxMinutes
error: /app/smokejumper.config.ts: invalid config key "framework": must be one of nextjs-app, nextjs-pages, remix, react-router, generic, astro, vite (got "vue")
error: /app/smokejumper.config.ts: missing required config key "baseURL"
```

An `auth` entry with a key other than `storageState` and `setup` is an error too (`invalid config key "auth.user": Unrecognized key: "script"`). A config that throws while loading, or has no default export, is an error that names the file.

## Keys

| Key | Type | Default | Used today by |
| --- | --- | --- | --- |
| `baseURL` | string | required | `run`, `baseline`, auth setup |
| `framework` | `'nextjs-app' \| 'nextjs-pages' \| 'remix' \| 'react-router' \| 'generic' \| 'astro' \| 'vite'` | `'generic'` | `impact` |
| `specsDir` | string | `'smokejumper/specs'` | `run`, `crawl`, `baseline`, `impact` |
| `viewports` | number[] | `[375, 768, 1440]` | `run`, `crawl`, `baseline` |
| `auth` | `Record<string, { storageState: string; setup?: string }>` | `{}` | specs that set `auth` |
| `loginPaths` | string[] | `['/login', '/signin', '/sign-in', '/auth']` | `run`, `crawl`, `baseline`: a page that lands on one gates |
| `model.baseURL` | string | `'https://api.anthropic.com/v1'` | the OpenAI-compatible endpoint; an absolute `https:` URL, or `http:` on localhost, 127.x.x.x or `[::1]`; a loopback URL needs no key |
| `model.name` | string | `'claude-haiku-4-5'` | resolves flow steps and expectations, and judges |
| `model.planner` | string | `'claude-sonnet-4-5'` | drafts specs (`plan`, new-route drafts) |
| `model.apiKeyEnv` | string | `'SMOKEJUMPER_API_KEY'` | the environment variable that holds the key |
| `model.judge` | `'off' \| 'advisory'` | `'advisory'` | `off` skips the judge |
| `model.pricing` | `Record<string, { inputPerMTok: number; outputPerMTok: number }>` | `{}` | overrides the built-in prices used for the budget |
| `cache.dir` | string | `'.smokejumper/cache'` | `impact` |
| `budget.maxUsdPerRun` | number | `0.5` | model spend cap; calls stop when it would be exceeded |
| `budget.maxMinutes` | number | `10` | `run`, `crawl`, `baseline` |
| `crawl.maxPages` | integer | `50` | `crawl`, `baseline --crawl` |
| `crawl.sameOrigin` | `true` | `true` | validated only |
| `crawl.exclude` | string[] | `[]` | `crawl`, `run`, `baseline` |
| `baseline.file` | string | `'smokejumper/baseline.json'` | `baseline`, `run`, `crawl` |
| `impact.ignore` | string[] | `[]` | `impact` |
| `impact.global` | string[] | `[]` | `impact` |
| `runsDir` | string | `'.smokejumper/runs'` | `run`, `crawl`, `baseline`, `report` |
| `concurrency` | integer | the machine's parallelism, clamped to 2..8 | `run`, `crawl`, `baseline` |

### `baseURL`

The app under test: an absolute `http://` or `https://` URL. `run --base-url <url>` overrides it (trailing slashes are dropped), and `crawl <url>` replaces it with the origin of `<url>`. The config is a module, so an expression such as `process.env.PREVIEW_URL ?? 'http://localhost:3000'` works.

Before any browser starts, `run` and `baseline` fetch this URL (a crawl fetches its start URL instead) with a 10 s timeout. Any HTTP answer counts as reachable; no answer exits 2 (`cannot reach http://localhost:3000: ECONNREFUSED`). Spec URLs are relative to its path: `url: /checkout` against `https://host/app` loads `https://host/app/checkout` (see [specs.md](specs.md#url)).

### `framework`

The impact-map adapter. `nextjs-app` (the Next.js App Router), `astro`, `vite` and `generic` have adapters. `nextjs-pages`, `remix` and `react-router` are accepted and run the generic adapter, which is coarser but still correct, with a warning. `init` writes only `nextjs-app` or `generic`; set `astro` or `vite` by hand. See [impact.md](impact.md#adapters).

### `specsDir`

The folder of spec files. See [specs.md](specs.md#files).

### `viewports`

Default widths for every spec without its own `viewports`, and for crawls (`crawl --viewports` overrides them for one crawl). Integers from 200 to 4000, at least one. Below 768 a page is emulated as a phone (mobile viewport, touch, 812 px high); from 768 up it is a desktop window 900 px high.

### `auth` and setup scripts

Named sign-in states. A spec opts in with `auth: <name>`.

```ts
auth: {
  user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' },
},
```

- `storageState`: a Playwright storage state file (cookies and local storage), relative to the config's directory.
- `setup` (optional): a script that signs in. When the state file is missing, the CLI imports the script, calls its default export with `{ page, context, baseURL }` in a fresh browser context (whose `baseURL` is set, so `page.goto('/login')` also works), then saves the context's storage state to `storageState`, creating folders as needed.
- The state file is reused for as long as it exists. Delete it to sign in again. On a CI runner it does not exist, so the script runs once per run.
- The state file is written with mode `0600`: it holds a session, so only its owner may read it.
- If a page of a spec with `auth` lands on a login path (see [`loginPaths`](#loginpaths)), the saved sign-in looks expired: the `setup` script runs again (once per run and state, however many pages hit it) and the page is tried once more with the new state. If it lands on the login page again, or the state has no `setup` script, the page gates with a `page` finding whose message starts `Page was redirected to the login page`. No check runs on the login page. A spec without `auth` that lands on a login path gates the same way at once (there is nothing to sign in again with).
- Page passes of a spec with `auth` use the state, and so do the link checks made from that spec's page. In a crawl, a link whose path matches such a spec is also checked with that session before it is followed.
- These exit 2: a spec naming a state that is not in `auth`; a missing state file with no `setup`; a `setup` file that does not exist; a script without a default-exported function.
- `init` adds `.auth/` to `.gitignore`. Never commit a session.

The script `init` writes, without its header comment. Change the steps to match your sign-in page, and keep credentials in environment variables, never in the file:

```ts
interface SetupPage {
  goto(url: string): Promise<unknown>;
  getByLabel(text: string): { fill(value: string): Promise<void> };
  getByRole(role: 'button', options: { name: string }): { click(): Promise<void> };
  waitForURL(url: string | RegExp | ((url: URL) => boolean)): Promise<void>;
}

export default async function setup({ page, baseURL }: { page: SetupPage; baseURL: string }): Promise<void> {
  await page.goto(`${baseURL}/login`);
  await page.getByLabel('Email').fill(process.env.SMOKEJUMPER_USER_EMAIL ?? '');
  await page.getByLabel('Password').fill(process.env.SMOKEJUMPER_USER_PASSWORD ?? '');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}
```

`page` and `context` are real Playwright objects; the template declares a small interface so the file needs no Playwright import. `SMOKEJUMPER_USER_EMAIL` and `SMOKEJUMPER_USER_PASSWORD` are read by this template only, not by the CLI.

### `loginPaths`

Path globs that mean "the app sent me to sign in", default `['/login', '/signin', '/sign-in', '/auth']`. A path is matched with and without its leading slash and a trailing slash is ignored, so `/login/` matches `/login`, but `/login-help` and `/account/login` do not; write `/sso/**` to cover everything under `/sso`. Setting `loginPaths` replaces the defaults. It applies to every page, with or without `auth` on its spec, and only when the page landed there after being sent somewhere else (a spec whose own route is the login page is fine). The landing is checked right after the page loads and again after the wait for the network to go idle, so a script that sends the page to the login page after load is caught too.

A page of any spec (or crawled page) that lands on another origin gates too, with a `page` finding whose message starts `Page was redirected to another origin`, whatever `loginPaths` says. Neither case runs a check on the page it landed on.

In `crawl`, the link check follows redirects before a page is visited. A page that a spec covers keeps the URL as written when that check sees it sent to a login path or to another origin, so the browser meets the same redirect and the page gates. Any other link is crawled where it lands, or skipped with a warning when that is another origin. The start URL is handled apart (D145): a redirect to the same site under another scheme or with `www.` added or dropped makes the landing origin the crawl origin, with the warning `crawl origin moved to <origin>`; a redirect anywhere else, or a start URL on an excluded path, exits 2 with `cannot crawl <url>: ...` instead of crawling nothing.

### `model`

The model provider and roles: `baseURL` (any OpenAI-compatible endpoint), `name` (the resolver and judge model), `planner`, `apiKeyEnv` (the environment variable that holds the key), `judge` (`off` or `advisory`) and `pricing` (USD per million input and output tokens, per model id, each at least 0). `baseURL` and `apiKeyEnv` pick the endpoint and the environment variable that holds the key (a key is never a config value; a loopback `baseURL` needs none). Because the key is sent to `baseURL`, it must be an absolute `https:` URL, or `http:` on a loopback host (a local model server); any other value is a config error (exit 2); `name` resolves flow steps and expectations that the cache and rules cannot, and judges invariants; `planner` drafts specs for `plan`; `judge: off` skips the judge (`--no-judge` does too) and the report then says `run.judge: "off"`; `pricing` overrides the built-in prices used for the budget. See [ai.md](ai.md).

### `cache`

`cache.dir` is the action cache folder. Flows read and write `<cache.dir>/<spec id>.json` (commit these files: they are stable, reviewable JSON), and the impact map treats a changed cache file as a change to that spec.

### `budget`

- `maxMinutes` (default 10, more than 0): the run's time budget, checked when each page pass or flow pass starts, so a pass that starts just before the limit can finish up to its own timeouts (navigation 30 s, network idle, settle) after it. A page pass that has not started when it runs out is skipped (`pages[].skipped: "time"`), `summary.budgetExhausted` becomes true, and the run exits 3 unless a finding gates. Passes already running finish.
- `maxUsdPerRun` (default 0.5, at least 0): the model spend cap. Model calls stop when it would be exceeded; the remaining flow steps and judgments are `skipped-budget` and the run exits 3 unless a finding gates.

### `crawl`

- `maxPages` (default 50, an integer from 1 to 1000): how many distinct URLs a crawl visits. `crawl --max-pages` overrides it for one crawl.
- `sameOrigin`: only `true` is accepted. A crawl never leaves the origin it starts on; that is the start URL's origin, or the origin a scheme or `www.` redirect of the start URL moves it to.
- `exclude`: path globs added to the built-in `**/logout*`, `**/log-out*`, `**/signout*` and `**/sign-out*`. A path is matched with and without its leading slash, and `*` does not cross a `/`, so `**/logout*` matches `/logout` and `/account/logout` but not `/logout/now`. Excluded paths are never visited by a crawl and never requested by the broken-links check, in `crawl` and in `run`.

### `baseline`

`baseline.file` is where `npx smokejumper baseline` writes the known findings and where `run` and `crawl` read them; a missing file means no baseline. It holds `{ version: 1, createdAt, entries }`, each entry `{ fingerprint, source, route, message }`, sorted by fingerprint. Commit it. A file that is not a version 1 baseline makes the run exit 2.

### `impact`

`ignore` and `global` are globs added to the impact map's built-in lists: a matching changed file is ignored, or makes every spec run. They are matched against paths relative to the config's directory. The built-in lists are in [impact.md](impact.md#3-global-files). An ignore glob (yours or built in) gives way to explicit hints: a file that a spec's `sources` glob matches, a file a page imports, and a content page (a Markdown or Astro page under `app/`, `src/app/` or `src/pages/`) is not ignored. So `ignore: ['lib/**']` hides a change to `lib/unused.ts` that no page imports, but not a change to a `lib` file that a page imports. Rules in [impact.md](impact.md#2-ignored-files).

### `runsDir`

Where runs are written: `<runsDir>/<run id>/` for each run and `<runsDir>/latest.txt` for the latest id. `init` adds `**/.smokejumper/runs/` to `.gitignore`. The layout is in [cli.md](cli.md#the-run-directory). The impact map ignores every file under `runsDir`, so a custom directory that is not in `.gitignore` does not make `impact` or `run --changed` run every spec.

### `concurrency`

How many page passes run at once, all in one browser: an integer from 1 to 16. The default is the machine's available parallelism, clamped to 2..8.

## A config with every key

Every key at its default, except `baseURL`, `framework`, `auth`, the `crawl.exclude` and `impact` entries, and `concurrency`:

```ts
import { defineConfig } from 'smokejumper';

export default defineConfig({
  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3000',
  framework: 'nextjs-app',
  specsDir: 'smokejumper/specs',
  viewports: [375, 768, 1440],
  auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
  loginPaths: ['/login', '/signin', '/sign-in', '/auth'],
  model: {
    baseURL: 'https://api.anthropic.com/v1',
    name: 'claude-haiku-4-5',
    planner: 'claude-sonnet-4-5',
    apiKeyEnv: 'SMOKEJUMPER_API_KEY',
    judge: 'advisory',
    pricing: {},
  },
  cache: { dir: '.smokejumper/cache' },
  budget: { maxUsdPerRun: 0.5, maxMinutes: 10 },
  crawl: { maxPages: 50, sameOrigin: true, exclude: ['/admin/**'] },
  baseline: { file: 'smokejumper/baseline.json' },
  impact: { ignore: ['storybook/**'], global: ['src/styles/tokens.ts'] },
  runsDir: '.smokejumper/runs',
  concurrency: 4,
});
```
