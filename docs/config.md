# Config

The config is one YAML file at the root of your app, `smokejumper.config.yaml`, which `npx smokejumper init` writes for you. Only `baseURL` is required; every other key has a default.

## The config file

- Names, in lookup order: `smokejumper.config.yaml`, `smokejumper.config.yml`. They are looked for in the working directory first (`--cwd`, default the current directory). Then, only inside a git repository, in each folder above it up to the one that holds `.git` (see [Finding the config from a subfolder](#finding-the-config-from-a-subfolder)).
- `--config <file>` names the file instead, relative to the working directory. It takes any name that ends in `.yaml` or `.yml`. A file that does not exist is an error, and nothing is searched for.
- The directory that holds the config is the project root. `specsDir`, `runsDir`, `cache.dir`, `baseline.file`, the `auth` paths and the impact map's paths are all relative to it.
- The file is settings (`key: value`) in YAML 1.2. Lines that start with `#` are comments. Loading it runs no code.
- It is a regular file (a link to one is fine) of at most 256 KB, with at most 100 aliases (`*name`). A folder with a config name is no config and hides no other name. In the working directory, a link to nothing with a config name is a config that cannot be read, so a command does not go on without its settings. In a folder above it, such a link stops the search with a warning, like the other files that are refused there (see [Finding the config from a subfolder](#finding-the-config-from-a-subfolder)).
- A name (a key) counts as its text, so `1` and `"1"` are the same key and writing both is an error. An empty name, the merge key `<<` (not part of YAML 1.2) and a control character in a name or in a setting that is a path are errors too.
- What the file says can still do things. It decides which address is opened, which headers are sent, which environment variables are read and which sign-in script [`auth`](#auth-sign-in-states) runs. Look at a config from a stranger before you run it.

`run`, `baseline` (without `--crawl`), `impact` and `plan` need a config and exit 2 without one. `crawl`, `baseline --crawl`, `report`, `runs`, `compare` and `history` work without one, using the defaults below (`crawl` takes its base URL from the URL you give it). `comment` reads the config only for the `specsDir` of its adopt line, and only when the report has drafts; without a config it says `smokejumper/specs/`. A [config in the old TypeScript form](#coming-from-a-typescript-config) with no YAML file beside it is not the same as no config: it stops a command that reads a config, these ones too. `init` is the exception.

### Editor help

The first line of the file that `init` writes names a JSON Schema:

```yaml
# yaml-language-server: $schema=https://unpkg.com/smokejumper/config.schema.json
```

An editor with the YAML language server (in VS Code, the YAML extension) reads that line, then completes the setting names and marks a wrong one while you type. The schema is the file `config.schema.json` of the package. The address works from the publish of 0.4.0 on and gives the newest version. Only the editor fetches it; Smokejumper does not.

## Environment variables

Keep secrets and preview addresses in environment variables. A text value in the config can read one:

```yaml
baseURL: ${PREVIEW_URL:-http://localhost:3000}
http:
  headers:
    x-vercel-protection-bypass: ${VERCEL_AUTOMATION_BYPASS_SECRET}
```

- `${NAME}` is the value of the variable. When the variable is unset or empty, the command exits 2 with an error that names the setting and the variable.
- `${NAME:-text}` is `text` when the variable is unset or empty. `text` may be empty, and it may not hold `}` or `${`.
- `$${` is a literal `${`. A `$` with no brace after it is plain text.
- `${` with no closing brace, or with a name that is not a variable name (`[A-Za-z_][A-Za-z0-9_]*`), is an error.
- They work anywhere inside a text value, more than once in one value, and never in a key.
- They are replaced after the file is parsed, once. A value can therefore not add settings, and a `${...}` inside it is not read again.
- In `baseURL` and `model.baseURL`, a value in the user name or the password of the address (between the `//` and the `@` that the file writes) may not hold `/`, `\`, `?` or `#`: it would end the password early and send the command to another host. The command exits 2 and names the variable. A user name that is an e-mail address and a password with `@` are fine. When the start of the address is itself a variable (`${URL}`), nothing of this is checked. Write such a password percent-encoded (`%2F` for `/`), or give the password of the app in [`http.credentials`](#http).
- The result is always text. A setting that takes a number or `true` or `false` cannot come from the environment, and its error says so.
- They are read from the environment that the command was given.

Reading a value from the environment does not make it masked: Smokejumper masks the values of secret headers, the password of `http.credentials`, the passwords and secret query values in `baseURL` and `model.baseURL`, the model key, and the values of the variables that [`auth.<name>.env`](#auth-sign-in-states) names, each only when it has 8 characters or more. Any other setting is stored in the report as its value, so a secret does not belong there.

## Quoting

Most values need no quotes. Put a value in single quotes in these cases:

- It starts with `*`, as a glob often does. Without quotes YAML reads it as a reference to another value: `'**/login'`.
- It holds `${...}` and stands inside `[ ]` or `{ }`: `['${API_ORIGIN}']`.
- It is a number that the setting wants as text: `version: '1.4'`.
- It is the word `true`, `false` or `null` and you mean the text.
- It starts with a sign that YAML reads its own way, such as `[`, `{`, `!`, `&`, `|`, `>`, `%`, `@` or `#`, or it holds `: ` or ` #`.

In single quotes a backslash stays as written, which a regular expression needs: `match: '/item \d+/'`. Write a single quote inside them twice: `'it''s'`. A value that comes from `${...}` needs no quoting, whatever it holds.

## Coming from a TypeScript config

Before 0.4.0 the config was `smokejumper.config.ts` (or `.mts`, `.mjs`, `.js`). Those files are no longer read, never opened and never run. A command that finds one, and no YAML file beside it, exits 2 with an error that says configs are YAML since 0.4.0, and to run `smokejumper init` and copy your settings into the new file. `--config` that names one gives the same error. `init` writes `smokejumper.config.yaml` and warns that the old file is no longer read. Copy your settings, then delete the old file.

| In the TypeScript file | In the YAML file |
| --- | --- |
| `export default { ... }`, `defineConfig`, `satisfies SmokejumperConfig`, the import | nothing: write the settings at the left edge |
| `process.env.NAME` | `${NAME}` |
| `process.env.NAME ?? 'text'` | `${NAME:-text}` (an empty variable also gives `text`) |
| an object or a list | indented lines, one setting or one `- ` entry each |
| code that works out a value | no form: set an environment variable before the command and read it |

The package no longer exports `defineConfig` or the type `SmokejumperConfig`. The sign-in script of `auth` is still TypeScript.

### Finding the config from a subfolder

A command typed in a folder below the project finds the project's config, as `git` finds its repository. The order:

1. The working directory. A config there is used, with no other check: it is read as it was before the search existed, whoever owns the folder or the file, and whatever the folder's mode. You typed the command there, so you chose that folder (in a folder that another user can write to, such as `/tmp`, that is a choice to look at first).
2. If there is none, each folder above, nearest first, up to the folder that holds `.git` (a folder, or the file a worktree has). The nearest config wins, and nothing above the `.git` folder is searched. With no `.git` above the working directory, nothing is searched above it.
3. `--config` skips all of this.

An old TypeScript config in a folder above counts as a config for this search: the walk stops there, with the error of [Coming from a TypeScript config](#coming-from-a-typescript-config). Beside a YAML file it is ignored.

The search is a walk to a parent, and a config decides which address is opened, which headers are sent, which environment variables are read and which sign-in script runs, so the search follows the rules git uses for `safe.directory` (CVE-2022-24765). It starts from the real path of the working directory, and it stops, and says why, when:

- a folder on the way, or the config file itself, is not owned by the user who runs the command;
- a folder on the way can be written by everyone (the sticky bit is no excuse), or by its group when that is not your own private group: the group id equals your user id and is the group of the process, as on systems that give each user a group of their own. A shared group such as `staff` on macOS has other members, so a folder it can write to stops the walk;
- the config file can be written by everyone, or by a group that is not your own private group (the same rule as for a folder; a file of mode 0644 or 0600 is taken, and so is 0664 in your private group with umask 002);
- the config file is a link to a file that is not under the folder that holds the link, or to a file of another user, or the target (or a folder between the folder that holds the link and the target) can be written by everyone or by a group that is not your own (a link to a file of yours in the same folder or below it is taken, and the path printed is the link's);
- the folder above is named in `GIT_CEILING_DIRECTORIES`;
- the platform is Windows (it is never searched there).

When the config is found above the working directory, the command writes `config: <path>` to stderr before it uses the file, once per command line. Stdout is never changed, `--json` included, and `--quiet` leaves the line out. The run log records the file used with a `config` line. The project root is the folder of that config, so a command typed in `apps/web` reads and writes the runs, specs and cache of the project, not of `apps/web`. For a second app of a monorepo that needs its own config, run `npx smokejumper init --cwd apps/web`, or `npx smokejumper init --cwd .` from inside it: a config in the working directory itself is always the one used.

When one of these rules stops the search, or refuses a file that was found, and a file with a config name stands in a folder above (the names are looked for; nothing is read or run), a command that goes on with the defaults (`crawl`, `runs`) prints one warning on stderr. It names the folder, the reason and the way out. This holds also with `--json` (stdout stays clean JSON). A command that needs a config says the same once, in its error (below); `spec` and `review`, whose errors name no way out, keep the warning. There is no warning when nothing stopped the search, where no config stands above, and none with `--config`:

```text
warning: the folders above were not searched: /work/proj can be written by everyone (only /work/proj/apps/web was searched). Run it from the project root, or pass --config <path>
```

A common cause is a checkout that everyone can write to (mode 0777: some CI runners, WSL drives and shared VM folders). The way out is the one in the warning: run the command from the project root, where the config is used as it is, or pass `--config <path>`.

When no config is found, the message names the folder it looked in and, when it searched above, the folder it went up to and why it stopped:

For example, it says that it found no config in `/work/proj/apps/web` or in a folder above it up to `/work/proj`, which holds `.git`, and to create one with `smokejumper init`.

When a rule stopped the search or refused the file, and a config stands above, the message does not advise `init` (it would make a second config in the subfolder), and the hints after a command advise none either. It ends with the way out: `Run it from the project root, or pass --config <path>`. `init` with no `--cwd` writes nothing there, says why and names `init --cwd .`, as it does for a config that is used. Where no config stands above, there is no warning and the message advises `init` as before.

### What init writes

`npx smokejumper init` writes `smokejumper.config.yaml`, whatever `package.json` says. The file is made from the settings table below, so a setting added to the tool shows up in a new file by itself. `npx smokejumper init --print-config` prints it and writes nothing, also where a config exists: use it to see the settings an older config does not list. Three settings are on (`baseURL`, `framework`, `auth`). Every other setting follows once, in the order of the table, with a line that explains it, commented out at its default. Everything that is off has one `# ` in front: remove it from a setting's line to switch that setting on. A section (`http`, `model`, `crawl` and so on) is commented as a whole, with its explanations as comments inside it: toggle the comment of all its lines, or remove the mark from the line you want and from each line that opens a block around it. A section with nothing under it is an error, because it has no value. A setting with no default (headers, credentials, `app.version`, `model.pricing`, `crawl.auth`, `concurrency`) stands in its place, marked `Example`: it has a second `# `, so remove that one too and give it your own value. A key written twice in one block is an error.

The `setup` line of `auth` names the sign-in script that `init` wrote: `smokejumper/auth.setup.ts` in a package with `"type": "module"`, else `smokejumper/auth.setup.mts`. Without that field Node prints a `MODULE_TYPELESS_PACKAGE_JSON` warning each time it loads a `.ts` script, and an `.mts` file is always an ES module.

The three settings that are on:

```yaml
baseURL: ${PREVIEW_URL:-http://localhost:3000}
framework: nextjs-app
auth:
  user:
    storageState: .auth/user.json
    setup: smokejumper/auth.setup.ts
```

`framework` picks the impact-map adapter that `npx smokejumper impact` and `npx smokejumper run --changed` use to map a diff to specs (see [`framework`](#framework)).

## Errors

Config errors exit 2 and name the file. Unknown keys, at the top level or inside `http`, `http.credentials`, `app`, `model`, `cache`, `budget`, `crawl`, `baseline`, `impact`, `capture`, `checks` (at every level), `perf`, `lighthouse`, `logs` and `ci`, list the accepted keys. An invalid value under `http` or `apiOrigins` names the key and says what is wrong but never prints the value (it may be a secret):

```text
error: /app/smokejumper.config.yaml: unknown config key "framwork"; accepted keys: baseURL, framework, specsDir, viewports, colorSchemes, exclude, ignore, auth, loginPaths, http, apiOrigins, app, model, cache, budget, crawl, baseline, impact, capture, checks, perf, lighthouse, review, logs, runsDir, runIdHost, concurrency, ci
error: /app/smokejumper.config.yaml: unknown config key "budget.maxUsd"; accepted keys: maxUsdPerRun, maxMinutes
error: /app/smokejumper.config.yaml: invalid config key "framework": must be one of nextjs-app, nextjs-pages, remix, react-router, generic, astro, vite (got "vue")
error: /app/smokejumper.config.yaml: missing required config key "baseURL"
```

An `auth` entry with a key other than `storageState`, `setup` and `env` is an error too (`invalid config key "auth.user": Unrecognized key: "script"`).

A mistake in the YAML itself is also one error that names the file, with the line and the column where there is one:

| What is wrong | What the error says |
| --- | --- |
| YAML that does not parse, a key written twice, a tab, a second document, an unknown tag | the line and column, and what is wrong |
| `${NAME}` inside `[ ]` or `{ }` without quotes | put quotes around `${...}` there |
| a value that starts with `*` | a glob that starts with `*` needs quotes |
| a setting or a block with nothing after the colon | it has no value: give it one, or remove the line |
| a number where text is needed (`version: 1.4`) | put it in quotes |
| an empty file, a list or a plain text | the config must be settings (`key: value`), with the accepted keys |
| a variable that is unset or empty | the setting, the variable and the `${NAME:-text}` form |
| an old TypeScript config and no YAML file | configs are YAML since 0.4.0 (see [Coming from a TypeScript config](#coming-from-a-typescript-config)) |

No error prints a line of the file or a message of the YAML parser, and none prints a value that came from the environment or a value under `http` or `apiOrigins`. `(not shown)` in an error stands for a name (a key) that holds a space, `:` or `=`: it may be a `key: value` pair written as a name, so it may hold a secret.

## Keys

| Key | Type | Default | Used today by |
| --- | --- | --- | --- |
| `baseURL` | string | required | `run`, `baseline`, `plan`, auth setup, `auth from-chrome`, `auth login` |
| `framework` | `'nextjs-app' \| 'nextjs-pages' \| 'remix' \| 'react-router' \| 'generic' \| 'astro' \| 'vite'` | `'generic'` | `impact`, `run --changed` |
| `specsDir` | string | `'smokejumper/specs'` | `run`, `crawl`, `baseline`, `impact`, `plan`, `comment` (the adopt line for drafts) |
| `viewports` | (number, name or screen)[] | `['phone', 'tablet', 'windows-16', 'macbook-16']` | `run`, `crawl`, `baseline` |
| `colorSchemes` | `('light' \| 'dark')[]` | `['light']` | `run`, `crawl`, `baseline`: check in dark mode too (see [`colorSchemes`](#colorschemes)) |
| `exclude` | string[] | `[]` | `run`, `crawl`, `baseline`, `plan`, `impact`, `routes`: pages to leave out (see [`exclude`](#exclude)) |
| `ignore` | `{ check, rule?, route?, match?, reason }[]` | `[]` | `run`, `crawl`, `baseline`: findings that are reported but never fail a run (see [`ignore`](#ignore)) |
| `auth` | `Record<string, { storageState: string; setup?: string; env?: string[] }>` | `{}` | specs that set `auth`, `auth from-chrome`, `auth login` |
| `loginPaths` | string[] | `['**/login', '**/log-in', '**/signin', '**/sign-in', '**/sign_in', '/auth', '/auth/**', '/api/auth/signin/**']` | `run`, `crawl`, `baseline`: a page that lands on one gates |
| `http.headers` | `Record<string, string>` | `{}` | `run`, `crawl`, `baseline`, `plan`: sent on every request to the app's own origin |
| `http.credentials` | `{ username: string; password: string }` | none | the same: HTTP basic auth, sent to the app's own origin |
| `http.ignoreHTTPSErrors` | boolean | not set | every browser context and link probe: accept an invalid TLS certificate |
| `apiOrigins` | string[] | `[]` | `run`, `crawl`, `baseline`: a failed fetch or XHR to one of these origins gates; its duplicate requests count; an exception thrown by its scripts gates; the unused code of its scripts is reported |
| `app.version` | string, 1 to 64 characters from letters, digits, `.`, `_`, `+` and `-`, starting with a letter or a digit | not set | `run`, `crawl`, `baseline`: the version of the app under test, recorded as `run.app` (see [`app`](#app)); `SMOKEJUMPER_APP_VERSION` wins over it |
| `model.baseURL` | string | `'https://api.anthropic.com/v1'` | the OpenAI-compatible endpoint; an absolute `https:` URL, or `http:` on localhost, 127.x.x.x or `[::1]`; a loopback URL needs no key |
| `model.name` | string | `'claude-haiku-5-5'` | resolves flow steps and expectations, and judges |
| `model.planner` | string | `'claude-sonnet-5-5'` | drafts specs (`plan`, new-route drafts) |
| `model.apiKeyEnv` | string | `'SMOKEJUMPER_API_KEY'` | the environment variable that holds the key |
| `model.judge` | `'off' \| 'advisory'` | `'advisory'` | `off` skips the judge |
| `model.pricing` | `Record<string, { inputPerMTok: number; outputPerMTok: number }>` | `{}` | overrides the built-in prices used for the budget |
| `cache.dir` | string | `'.smokejumper/cache'` | `run` (flows read and write it), `impact`, `run --changed` |
| `budget.maxUsdPerRun` | number | `0.5` | model spend cap; calls stop when it would be exceeded |
| `budget.maxMinutes` | number | `10` | `run`, `crawl`, `baseline` |
| `crawl.maxPages` | integer | `50` | `crawl`, `plan`, `baseline --crawl` |
| `crawl.sameOrigin` | `true` | `true` | validated only |
| `crawl.exclude` | string[] | `[]` | `crawl`, `run`, `baseline`, `plan` |
| `crawl.excludeQuery` | string[] | `["add-to-cart", "addtocart", "add_to_cart", "remove_item", "delete", "action=delete", "action=remove", "action=add", "action=empty", "action=clear", "action=logout", "action=signout", "action=cancel", "action=unsubscribe", "action=buy"]` | `crawl`, `run`, `baseline`, `plan` |
| `crawl.robots` | `auto`, `respect` or `ignore` | `auto` | `crawl`, `baseline --crawl` |
| `crawl.auth` | string | none | `crawl`, `baseline --crawl`: a key of `auth`; every crawled page is requested with that saved sign-in |
| `baseline.file` | string | `'smokejumper/baseline.json'` | `baseline`, `run`, `crawl` |
| `impact.ignore` | string[] | `[]` | `impact`, `run --changed` |
| `impact.global` | string[] | `[]` | `impact`, `run --changed` |
| `capture.fullPage` | boolean | `true` | `run`, `crawl`, `baseline`: save a full-page screenshot of each page pass |
| `checks.<check>.enabled` | boolean | `true` | `run`, `crawl`, `baseline`: `false` leaves the check out of the run (see [`checks`](#checks)) |
| `checks.a11y.gate` | boolean | `false` | `run`, `crawl`, `baseline`: a critical or serious accessibility violation fails the run (see [`checks`](#checks)) |
| `checks.outside-links.enabled` | boolean | unset | `run`, `crawl`, `baseline`: `true` runs `outside-links` for an app on this machine or a private network too (see [`checks.outside-links`](#checksoutside-links)) |
| `checks.security.rules` | `Record<rule id, boolean>` | every rule `true` | the same: a rule set to `false` reports nothing |
| `perf.oversizedImageRatio` | number above 0 | `4` | `perf` check: an image whose natural pixels (width times height) are more than this many times the pixels it is shown at (an area ratio, not a width ratio: with width and height in proportion, `4` is 2 times wider and 2 times taller than needed; the comparison is strict, so an image at exactly the ratio is not flagged) |
| `perf.oversizedImageMinKb` | number above 0, KB | `50` | `perf` check: an oversized image must also transfer more than this. A right-sized file must also save at least 100 KB by estimate, so a value under about 100 changes nothing |
| `perf.uncompressedTextMinKb` | number above 0, KB | `10` | `perf` check: a text response (HTML, CSS, JS, JSON, SVG) sent with no `content-encoding` must be larger than this |
| `perf.largeJsKb` | number above 0, KB | `300` | `perf` check: one script that transfers more than this |
| `perf.heavyPageKb` | number above 0, KB | `3072` | `perf` check: the whole page transfers more than this |
| `perf.slowApiMs` | number above 0, ms | `1000` | `perf` check: a `fetch` or XHR response that took longer than this |
| `perf.renderBlockingCssKb` | number above 0, KB | `20` | `perf` check: a blocking stylesheet counts only above this size (a blocking script always counts) |
| `perf.lazyImageMinKb` | number above 0, KB | `10` | `perf` check: an image below the fold, not lazy-loaded, must transfer more than this |
| `perf.unusedJsPercent` | number above 0 and at most 100 | `60` | `perf` check: a script of which at least this share of the bytes never ran |
| `perf.unusedJsMinKb` | number above 0, KB | `250` | `perf` check: the unused bytes of such a script must also exceed this |
| `perf.slowWarnMs` | number above 0, ms | `5000` | `perf` check: a page load (`loadEventEnd`) or a finished request over this warns (`slow-load`, `slow-request`); must be less than `slowFailMs` |
| `perf.slowFailMs` | number above 0, ms | `10000` | `perf` check: a page load, or a finished request to the page's origin or an `apiOrigins` origin, over this fails the run (never with `--dev-server`); a page load over it is measured a second time and fails only when both are over ([checks.md](checks.md#slow-loads-and-slow-requests)); a request to another site, or one with no response at all, still only warns; must be greater than `slowWarnMs` |
| `perf.longRequests` | list of path globs, each starting with `/`, at most 50 | `[]` | `perf` check: requests that are meant to be long, such as long polling; see below |
| `perf.gateBudgets` | boolean | `false` | `perf` check: a spec's `budgets` finding of an approved spec gates (see [specs.md](specs.md#budgets)); never with `--dev-server` |
| `lighthouse.enabled` | boolean | `false` | `run`, `crawl`: run Lighthouse on each route after the checks, as `--lighthouse` does (needs the `lighthouse` package; see [checks.md](checks.md#lighthouse-opt-in)) |
| `lighthouse.formFactor` | `mobile` or `desktop` | `mobile` | Lighthouse: the form factor of the one run per route |
| `review.instructions` | a text or a list of at most 10 texts, each at most 300 characters | `[]` | the AI review (`review`) and the judge (`run`, `crawl`): your own wishes, in plain words, for every page (see [`review`](#review)) |
| `logs.keep` | integer from 0 to 10000 | `200` | `run`, `crawl`, `baseline`, `plan`, `review`, `analyze`, `auth from-chrome`, `auth login`: how many run-log files stay in the log folder; `0` stops this command writing a log (see [`logs`](#logs)) |
| `runsDir` | string | `'.smokejumper/runs'` | `run`, `crawl`, `baseline`, `plan` (the model log); `report`, `runs`, `review`, `analyze`, `compare`, `history` and `spec` (where runs are read); `impact` and `run --changed` (never counted as a change) |
| `runIdHost` | boolean | `true` | `run`, `crawl`, `baseline`, `plan`, `review`, `analyze`, `auth from-chrome`, `auth login`: whether a run id, the name of the shareable report copy and the name of a run-log file carry your user name (see [`runIdHost`](#runidhost)) |
| `concurrency` | integer | the machine's parallelism, clamped to 2..8 | `run`, `crawl`, `baseline` |
| `ci.test` | `'auto' \| 'specs' \| 'crawl' \| 'both'` | `'auto'` | `ci` (see [`ci`](#ci)) |
| `ci.gate` | boolean | `true` | `ci` |
| `ci.checks` | `'all'` or a list of check ids | `'all'` | `ci`, `run --ci` |
| `ci.scope` | `'changed' \| 'all'` | `'changed'` | `ci`, `run --ci` |
| `ci.ai` | `'off' \| 'on'` | `'off'` | `ci`, `run --ci` |
| `ci.app.start` | a shell command | none | `ci` |
| `ci.app.serve` | a folder inside the project | none | `ci` |
| `ci.app.url` | an http(s) URL with no user name or password | `baseURL` | `ci` |
| `ci.app.waitSeconds` | integer from 1 to 3600 | `300` | `ci` |

### `baseURL`

The app under test: an absolute `http://` or `https://` URL. `run --base-url <url>` overrides it (trailing slashes are dropped), and `crawl <url>` replaces it with the origin of `<url>`. `${PREVIEW_URL:-http://localhost:3000}` takes the address of a preview from the environment, and the local one when the variable is unset.

Before any browser starts, `run` and `baseline` request this URL (a crawl requests its start URL instead; both send the [`http`](#http) options) with a 10 s timeout and follow no redirect. Any HTTP answer counts as reachable; no answer exits 2 (`cannot reach http://localhost:3000: ECONNREFUSED`). Spec URLs are relative to its path: `url: /checkout` against `https://host/app` loads `https://host/app/checkout` (see [specs.md](specs.md#url)).

### `framework`

The impact-map adapter. `nextjs-app` (the Next.js App Router), `astro`, `vite` and `generic` have adapters. `nextjs-pages`, `remix` and `react-router` are accepted and run the generic adapter, which is coarser but still correct, with a warning. `init` writes the one it detects (`nextjs-app`, `astro`, `vite` or `generic`). See [impact.md](impact.md#adapters).

### `specsDir`

The folder of spec files. See [specs.md](specs.md#files).

### `viewports`

The screen sizes every page is checked at: for every spec without its own `viewports`, and for crawls (`crawl --viewports` overrides them for one crawl). At least one entry. An entry takes one of three forms, and a list may mix them:

```yaml
viewports:
  - phone                                        # a built-in name
  - 1440                                         # a width in pixels
  - { name: kiosk, width: 1080, height: 1920 }   # your own screen, with a height
  - { name: wall, width: 2560, ratio: '21:9' }   # your own screen, with a width:height ratio
```

The built-in screens, in CSS pixels. The default is all four:

| Name | Width x height | The report calls it |
|---|---|---|
| `phone` | 375 x 812 | phone |
| `tablet` | 768 x 1024 | tablet |
| `windows-16` | 1536 x 960 | 16-inch Windows laptop |
| `macbook-16` | 1728 x 1117 | 16-inch MacBook Pro |

These are the sizes of the whole screen, not of a browser window with its toolbars.

- A width is a whole number from 200 to 4000, and so is a height, given or worked out from a ratio.
- A width of a built-in screen gets that screen's height (`768` is 768 x 1024). Any other width is 812 px high below 768 and 900 px high from 768 up.
- A screen narrower than 768 px is emulated as a phone (mobile viewport, touch); from 768 up it is a desktop window.
- Your own screen has a `name` (1 to 32 lower-case letters, digits or hyphens, not a built-in name) and a `width`, and a `height` or a `ratio` or neither. The report shows the name as you wrote it.
- **The width tells sizes apart.** Findings, screenshots, file names and comparisons between runs are keyed by width, so two different entries of one width are refused (the same width or name written twice counts once). A change of height alone keeps the same key; `compare` says when a height changed, for runs that recorded it.
- Every page is loaded and checked once at each size, so each size adds one page pass for every page and makes the run longer; by how much depends on the app. List fewer for a quicker run.

### `colorSchemes`

The colour schemes every page is checked in: `[light]` (the default), `[dark]` or `[light, dark]`, each at most once. A spec may write its own [`colorSchemes`](specs.md#colorschemes); a crawl uses the config's.

```yaml
colorSchemes: [light, dark]
```

- A dark pass loads the page with the browser's `prefers-color-scheme` set to `dark`. **A site that switches its theme only by a class or by `localStorage`, without reading that preference, is not reached:** it shows its light theme again.
- With `dark` beside `light`, the dark passes run at the narrowest and the widest screen of a page only, so a page with four screens gets two passes more. They run every check but those that measure time (`vitals`, `perf` and its budgets). Flows run in light.
- With `[dark]` alone, every screen is checked in dark, measured and with flows, as light is by default.
- A fault seen in both schemes is one finding. One that only dark passes saw says `(dark only)`, lists `colorSchemes: ['dark']` in `report.json` and has a fingerprint of its own, so it needs its own baseline entry. Baselines of light runs stay as they are.
- A baseline recorded with `[dark]` alone also covers the same fault in light, once light is checked. **The other way round it does not:** a baseline recorded with light covers no finding that says `(dark only)`, so after a change to `[dark]` alone a fault that both schemes show is new until you record a baseline again.
- `compare` reads a scheme that a run did not check as not looked at, so turning `dark` off never reads as fixing its findings. A fault of dark from a run that did not check light is the same problem as that fault in light in the other run: still there, neither fixed nor new.
- `smokejumper review` shows a reader the light pictures and page text of a page checked in both, and the dark ones, which its pack says are dark, of a page checked in dark alone.

### `exclude`

Pages that no command visits or checks, as path globs that start with `/` or `*`. Use it for a page you do not want looked at; to keep looking and only quiet one finding, use [`ignore`](#ignore).

```yaml
exclude:
  - '/admin/**'
  - /reports/live
  - '/products/[id]'
```

- A glob matches the path of the page as [`crawl.exclude`](#crawl) does (with or without a trailing slash, any letter case, the base path included, and with a percent-coded letter or digit read as it is written, so `/%61dmin` is `/admin`). It also matches the route of a spec as written, so `/products/[id]` names that spec, and `/products/*` names it by the page it loads.
- `--exclude <glob>` on `run`, `crawl`, `baseline` and `plan` adds to it for one command. `crawl.exclude` adds to it in a crawl.
- A matching spec does not run, and a matching page is not crawled, probed by the link check, visited by `plan` or drafted.
- A redirect into a matching page that a `HEAD` request shows is not followed. With `exclude` set, a page that a run loads (a spec page, the pages of a changed run, a page of `plan`) is asked by hand before it is loaded, through up to 20 redirects, also ones that pass through another site or go from http to https, for at most 20 seconds in all (the run's time limit counts too); the `http` options and the saved sign-in go to the page's own origin only (so when a signed-in chain passes through another scheme or `www.` of the site, which is asked without them, a redirect behind it leaves no page out: the page is loaded and judged by where it lands). A request that fails as a `HEAD` is repeated as a `GET` at that hop, which reads the headers and asks for one byte of the body. The ordinary link probe of a crawl, and `plan` with `http` access, is another probe: it follows up to 5 redirects and stops at a hop to another origin, as without `exclude`; it also stops at a hop that a glob names. A server that redirects only a `GET` of a page it was not asked about, a chain that could not be seen to its end (longer, a timeout, an error), and a script of the page can still request the matching page once: it gets no page entry and no finding.
- An excluded path never hides a problem of a page you did ask to check. A page that ends up on another origin is a `page` finding that gates, whatever the globs say: only a move within the page's own site (its origin, or another scheme or `www.` of its host) can be left out. A landing on a login path gates too, and so does a page of a spec with `auth` that is sent to any other path: that is most likely the sign-in page after the saved login expired.
- Before a run starts, one request checks that the site answers. It asks no excluded page: the base URL, else the root, else a page of the run. When all of those are excluded it asks the root (`/`).
- The report has `run.excluded` (the globs and the paths) and the terminal says how many routes were left out. A crawl of another site keeps the paths only.
- `baseline --prune` keeps the entries of a page that was left out, and a comparison counts its problems as "not checked", never as fixed.
- A page that a redirect or a script takes to an excluded page of the site is not checked, and the flows of its spec do not run there.
- Not covered: a step of a flow that itself goes to an excluded page, and a request that a page's own script or markup makes to such a path (an image, a fetch).

### `ignore`

Findings that are checked and reported but never fail a run: a console message of a vendor script, a known overflow of one page. A finding a rule matches has the status `suppressed` in the report, with the rule and your reason.

```yaml
ignore:
  - check: console
    match: ResizeObserver loop
    reason: harmless browser message
  - check: a11y
    rule: color-contrast
    route: '/legal/**'
    reason: legal text, redesign planned
  - check: failed-requests
    match: GET https://stats.example.com/
    reason: blocked by ad blockers
  - check: overflow
    route: /reports
    match: .data-grid
    reason: the grid scrolls on purpose
```

| Field | Matches |
| --- | --- |
| `check` | required: the source of the finding, one of `overflow`, `duplicate-requests`, `console`, `failed-requests`, `a11y`, `broken-links`, `vitals`, `perf`, `security`, `layout`, `content`, `page-basics`, `outside-links`, `keyboard`, `flow` |
| `rule` | the rule id of the finding (`details.ruleId`): an axe rule of `a11y`, a rule of `perf` or `security`, `covered` or `spills` of `layout`, a rule of `content` or of `page-basics`, `dead-link` of `outside-links`, a rule of `keyboard` |
| `route` | a path glob that starts with `/`, against the route of the page and the path it loaded |
| `match` | part of the selector, the message or `METHOD url` of the request, as the report shows them (credentials read `REDACTED`), or `/a regular expression/` |
| `reason` | required: why, in one line of up to 200 characters |

- Every field that is given must match. At least one of `rule`, `route` and `match` is needed, and none may mean "everything", so a rule never switches a whole check off: for that, see [`checks`](#checks).
- "Everything" is judged by what a pattern matches, not by how it is written. Each `route` and `match` is tried on a dozen ordinary routes (the home page and routes of one, two and three segments) and a dozen ordinary messages, requests and selectors. One that matches 80 percent or more of them is refused, with `matches nearly every route` or `matches nearly every text`: `/**`, `/!(admin)/**`, `/./`, `/\w/`, `e`. This catches a mistake; it is no guarantee, and a rule that is broad in other ways is taken. `/*/*/**` (two segments or more) and `/(\d+\.)+\d+/` are taken.
- One finding can stand for several things: the same problem at several addresses of a route, at several screen sizes, or with texts that differ only in digits. A rule covers it only when it covers every one of them: every address for `route`, and the text at every screen size and page for `match`. Otherwise the finding stays and shows one that the rule does not cover, and it gates and is as severe as what is left open: it gates as before unless all that gated is covered. Two rules that cover a part each do not add up: write one that covers all, such as a wider glob. An entry of the ignore file names the finding as a whole. A page hands on at most 50 different texts of one finding. A finding with more says so (`details.moreTexts`), no `match` covers it, and the report has a warning that names the rule: ignore it with `route` alone, or with an entry of the ignore file.
- A `/regular expression/` is run under a time limit of a quarter of a second for one text and two seconds for all the texts of a run together, and reads the whole text. One that runs longer on a text, or has spent its two seconds, is switched off for the rest of the process: its rule ignores nothing in that run, also no finding it had matched before (so the result does not depend on the order of the findings), and the report has one warning that names the rule. One that is too slow already on the ordinary texts above is refused when the config is read. Write it without a repeated group inside a repeated group (`/(a+)+$/`) to avoid both. Plain text is looked for in all of the text.
- A secret the run knows (a header value, the password, the model key) is shown as `REDACTED` in the reason and the pattern of the report. The rule still matches as you wrote it.
- **Refused:** `check: 'page'` (a page that did not load was not checked: leave it out with [`exclude`](#exclude)). A rule without `route` holds for every page, so it is not applied to a secret in a URL or a page, nor to a page that scrolls sideways as a whole: name the page with `route`. The report then has a warning.
- A rule that matched nothing in a run that covered everything is named in one line of the terminal: it may be out of date.
- A crawl of another site reads no rules.
- To ignore one finding you have seen, without writing a rule: [`smokejumper ignore`](cli.md#ignore). Which way to use when: [checks.md](checks.md#ways-to-silence-a-finding).

### `auth`: sign-in states

Named sign-in states. A spec opts in with `auth: <name>`.

```yaml
auth:
  user:
    storageState: .auth/user.json
    setup: smokejumper/auth.setup.ts
    env: [SMOKEJUMPER_USER_EMAIL, SMOKEJUMPER_USER_PASSWORD]
```

`env` lists the environment variables that the `setup` script reads, by name and never by value. It is optional, and worth writing:

- Their values are masked like the model key: in the report, the saved page text, the logs and what the app prints. A value shorter than 8 characters is not masked, so give the test account a longer password. An email is also masked in lower case and in capitals. Screenshots and Playwright traces are not masked: they show what the page shows.
- List what is secret and nothing else. A value that is an ordinary word, or the address of the app, would be replaced everywhere in the report.
- An action of a flow that holds such a value is not kept in the cache, so a flow that types the email of the account is worked out again in each run. Let the flow start signed in, or leave the variable of the email out of the list: its value is then not masked.
- When one is unset or empty and the script would run, the command exits 2 and names the sign-in and the variable. It does so before it starts a browser, but for a crawl without `crawl.auth`: that signs in only when it reaches a page whose spec has `auth`. For a saved sign-in that has expired during a run, the pages gate as below and the warning names the variable.
- `env` needs `setup`. To use `auth from-chrome` or `auth login` for an entry, delete both lines.

Three ways to get the state file:

1. `npx smokejumper auth from-chrome <name>` copies the sign-in of your running Chrome. It needs no script, and it covers single sign-on and multi-factor sign-in.
2. `npx smokejumper auth login <name>` opens a window where you sign in by hand. Use it for device-bound sessions and for sign-ins kept only in IndexedDB.
3. A `setup` script signs in by itself. It is the only one of the three that works in CI ([an app with a login](action.md#an-app-with-a-login)).

An entry needs no `setup` for the two commands. **With `setup` present, an expired state is refreshed by the script, so remove `setup` (and `env` with it) when you sign in with the commands.** The state file is a credential: it is written with mode `0600` (which restricts nothing on Windows), under the `.auth/` folder that `init` adds to `.gitignore`. Turn Chrome's remote debugging off again after `from-chrome`, and use a test account where one exists. The flags and every outcome: [cli.md](cli.md#auth).

- `storageState`: a Playwright storage state file (cookies and local storage), relative to the config's directory.
- `setup` (optional): a script that signs in. When the state file is missing, the CLI imports the script, calls its default export with `{ page, context, baseURL }` in a fresh browser context (whose `baseURL` is set, so `page.goto('/login')` also works), then saves the context's storage state to `storageState`, creating folders as needed.
- The state file is reused for as long as it exists. Delete it to sign in again. On a CI runner it does not exist, so the script runs once per run.
- The state file is written with mode `0600`: it holds a session, so only its owner may read it. A file that already exists with a wider mode (written by hand or by an older version) is set to `0600` when a run uses it.
- If a state file exists and its `setup` script does not, the run stops with a config error (exit 2) before any page runs, as it does when the state file is missing.
- If a page of a spec with `auth` lands on a login path (see [`loginPaths`](#loginpaths)), the saved sign-in looks expired: the `setup` script runs again (once per run and state, however many pages hit it) and the page is tried once more with the new state. A state that the script itself created at the start of that run is not refreshed again (a second sign-in would only repeat the first); the page gates. If it lands on the login page again, or the state has no `setup` script, the page gates with a `page` finding whose message starts `Page was redirected to the login page`. When the state has no `setup` script, the message ends with `Run smokejumper auth from-chrome <name> to sign in again.` No check runs on the login page. A spec without `auth` that lands on a login path gates the same way at once (there is nothing to sign in again with).
- Page passes of a spec with `auth` use the state, and so do the link checks made from that spec's page. In a crawl, a link whose path matches such a spec is also checked with that session before it is followed.
- A script that fails when there is no saved state yet exits 2 too: `sign-in "user" failed in smokejumper/auth.setup.ts: <the first line of the error>; the browser was at /login`.
- A crawl that is sent to the login page and uses no sign-in, in a config that has one, says to set `crawl.auth`.
- These exit 2: a spec naming a state that is not in `auth`; a missing state file with no `setup` (the message ends `Run smokejumper auth from-chrome <name> to save one, or add a setup script`); a `setup` file that does not exist; a script without a default-exported function.
- `init` adds `.auth/` to `.gitignore`. Never commit a session.
- A pass that uses a state, and a pass that sends `http.headers` or `http.credentials`, never requests a logout or delete path: `/users/sign_out`, `/Account/LogOff`, `/account/delete`, `/unsubscribe/...` (not `/blog/how-to-delete-x`). A path segment that starts with `logout`, `logoff`, `signout`, `signoff`, `delete`, `destroy`, `deactivate` or `unsubscribe` is on the list, after it is decoded, lower-cased and stripped of `-` and `_`. A script, stylesheet or font file with its extension is loaded whatever it is called; an image or media file only when its name holds more than the listed word (`delete-icon.png`, not `sign_out.png` or `/logout/pixel.gif`). The report names every path it skipped: the warning `signed-in safety: N path(s) were not requested: ...` and `run.safety`. The rule, where it applies and its limits (the path only, not the method or the query; a copied Chrome session can be logged out or rotated by the app; trace files hold the session cookie, so use a test account): [cli.md](cli.md#signed-in-safety). A run that only sends `http.headers` skips paths that 0.2 requested.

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

Path globs that mean "the app sent me to sign in", default `['**/login', '**/log-in', '**/signin', '**/sign-in', '**/sign_in', '/auth', '/auth/**', '/api/auth/signin/**']`, so a sign-in page at any depth counts: `/login`, `/en/login`, `/accounts/login/` (Django), `/users/sign_in` (Devise), `/user/login` (Drupal), `/api/auth/signin` (NextAuth) and everything under `/auth`. A path is matched with and without its leading slash, in any letter case (`/Login` matches), and a trailing slash is ignored, so `/login/` matches `/login`, but `/login-help` and `/logins` do not; write `/sso/**` to cover everything under `/sso`. A page that was sent to another path of the same origin that is not a login path is checked there and gets a warning, `landed on <path> instead of <path>; checked where it landed`, unless its spec has `auth`: then it gates, with a `page` finding whose message starts `Page was redirected to another path`, because a signed-in page that lands elsewhere is most likely a sign-in page that `loginPaths` does not know (`/sso/start`, `/session/new`) after the saved login expired (D181). If that redirect is normal for the page (`/dashboard` to `/dashboard/overview`), write the final path as the spec's `route` or `url`. Setting `loginPaths` replaces the defaults. It applies to every page, with or without `auth` on its spec, and only when the page landed there after being sent somewhere else (a spec whose own route is the login page is fine). The landing is checked right after the page loads and again after the wait for the network to go idle, so a script that sends the page to the login page after load is caught too.

A crawl whose start URL is sent to a login path gates the same way (the start URL gives the `page` finding and no page behind the login is crawled), with or without a spec for it (D173).

A page of any spec that lands on another origin gates too, with a `page` finding whose message starts `Page was redirected to another origin`, whatever `loginPaths` says. A crawled page gates the same way when the redirect happens in the browser after it loaded; a crawl link with no spec that the link check already sees leave the origin is skipped with a warning instead (below). Neither case runs a check on the page it landed on.

In `crawl`, the link check follows redirects before a page is visited. A page that a spec covers keeps the URL as written when that check sees it sent to a login path or to another origin (and, when the spec has `auth`, to any other path of its origin, D197), so the browser meets the same redirect and the page gates. Any other link is crawled where it lands, or skipped with a warning when that is another origin. The start URL is handled apart (D145): a redirect to the same site under another scheme or with `www.` added or dropped makes the landing origin the crawl origin, with the warning `crawl origin moved to <origin>` (a chain of such moves is followed, at most 3, D179); a redirect anywhere else, or a start URL on an excluded path, exits 2 with `cannot crawl <url>: ...` instead of crawling nothing.

### `http`

Access to a protected preview (a Vercel Deployment Protection bypass, a header token, HTTP basic auth), applied to everything Smokejumper requests from the app: every page and flow context, the sign-in `setup` script's context, the link probes, the reachability check, and `plan` and the drafts of `run --changed`.

```yaml
http:
  headers:
    x-vercel-protection-bypass: ${VERCEL_AUTOMATION_BYPASS_SECRET}
  credentials:
    username: ci
    password: ${PREVIEW_PASSWORD}
  ignoreHTTPSErrors: false
```

- `headers`: header name to value. Each is added to every request the browser sends to the app's own origin: the first request, each hop of a redirect, scripts, images and fetches. A request to any other origin (a CDN, analytics, an API on another host) goes out without them, so the secret reaches no third party and a cross-origin fetch triggers no CORS preflight over a header the page did not set. A configured header replaces a header of the same name that the page set. An empty or blank value, the names `Host`, `Cookie`, `Content-Length` and `Connection` (in any letter case; the browser manages them, and a login cookie goes through `auth.storageState`), and two names that differ only in letter case are config errors (exit 2) that name the header and never its value, in `http.headers` and in `SMOKEJUMPER_HEADERS` alike. A header written `${NAME}` therefore never goes out empty: with the variable unset or empty, the command exits 2 and names the variable. `${NAME:-}` gives an empty text, which is refused the same way. The example that `init` writes (commented out, marked `Example`) names a variable, `PREVIEW_BYPASS`, that must be set before you turn it on. The first load of the page of a run pass (a page pass or a flow pass) is first asked by hand, hop by hop, and the page is not loaded when its redirect chain leaves the app's origin (a `redirected-offsite` finding, with nothing requested at the other origin; see [cli.md](cli.md#signed-in-safety) for the loads that are not asked first). **Known limit:** when the app itself answers any other request (an image, a fetch, a script) with a redirect to another origin (an OAuth hop to an identity provider, say), Playwright routes only the first request of the chain and puts the configured headers back on every later hop, so that origin receives them, and so does every origin the chain is redirected on to after it (an `Authorization` you put in `headers` included; `credentials` below are not affected). The fix would be to answer each request through the test runner, but the hop after a redirect it answers is not routed, so a same-origin redirect would reach the protected app without the header. A pinned test (`KNOWN LIMIT` in `http-access.browser.test.ts`) shows it for an image and a fetch. Do not put a secret in `headers` that an identity provider must not see.
- `credentials`: HTTP basic auth, offered to the app's own origin only after it answers 401 with a Basic challenge (Playwright's origin-scoped credentials, set after the trace starts so that the trace's context options carry no password). The password is never sent up front, so an app redirect to another origin cannot carry it there, and an app that answers 401 without a `WWW-Authenticate: Basic` challenge is not signed in (D155: send `Authorization: Basic <base64 of user:password>` through `headers` instead; it goes to the app's own origin only and is subject to the known limit above). The `username` may not contain `:`. The link probes, the reachability check and the request for the site's icon have no redirect to leak to and send it up front.
- `ignoreHTTPSErrors`: accept a self-signed or otherwise invalid certificate. It applies to the pages and the probes.
- The app's own origin is the origin of `baseURL` (after `--base-url`), and for a crawl the origin the start URL is typed on plus the origin it finally lands on after a scheme or `www.` redirect (D198). A hop the start URL only passes through is probed without `http.headers` and `http.credentials`, and an origin reached by a downgrade from `https` to `http` never gets them (the crawl follows the redirect, warns, and reads that origin anonymously). A spec page whose own `url` is on another origin gets none of it, and `crawl <url>` on a URL that is not the config's `baseURL` is anonymous (D152): it takes none of the project's `http` values.
- The Action's `headers` input, and any run, can add headers with the `SMOKEJUMPER_HEADERS` environment variable: one `Name: value` per line, merged over `http.headers` (the variable wins on the same name, in any letter case, and it applies to a crawl of any URL because you gave it for that run). A bad line exits 2 naming its number, never its text.

A credential carried in a URL is redacted too (D178). User info (`https://ci:secret@preview.example.com`, from `--base-url`, `baseURL`, a crawl URL or a link) is written as `REDACTED@host`, and the value of a query parameter whose name contains `token`, `key`, `secret`, `sig`, `code`, `auth`, `session`, `passw`, `pwd`, `credential`, `jwt`, `bearer`, `otp`, `nonce` or `bypass` (any letter case) is written as `REDACTED`, with the name kept (`/api/export?access_token=REDACTED`). So is the value of a name with `pass`, `pin`, `pw`, `pat`, `sid`, `csrf`, `hmac` or `ticket` as a whole word (`user_pass`, `authorPin`, `connect.sid`; not `compass` or `spin`). A word ends at `-`, `_`, `.`, a bracket, a digit or a change of case. The short stems inside `author`, `keyword`, `design`, `assign`, `assignee`, `assignment`, `postcode`, `zipcode` and `monkey` do not count (`?author=jane` stays readable, `?author_token=...` does not). This applies to every string of `report.json` (findings, pages, flow errors, warnings, `run.baseURL`), so to the HTML report, `junit.xml`, `summary.md`, the PR comment and the CLI's output, to `requests/*.json` and to every line the CLI prints to stderr while it runs (progress, warnings, errors and the `--verbose` debug lines, D182). Prefer `http.credentials` to user info in a URL: the browser may not accept it. The fingerprint of a finding is still computed from the unredacted target, so a baseline matches as before.

What is and is not recorded. The values are written to no `report.json`, `report.html`, `junit.xml`, `summary.md`, `requests/*.json`, `llm.jsonl`, log line or error message (a rejected value is not echoed). A **Playwright trace** (`traces/*.zip`, written when a page has a finding) records every request as it was sent, headers included, in its network log and its action log, so treat a trace as holding the secret: the Action leaves traces out of the artifact by default (`upload-traces: 'false'`), and a trace's recorded context options carry no header or password. The screenshot and the page's own text can show what the page itself displays. A run also replaces the secret values it knows where it writes a page's words; which values, and what stays (routes, pictures, traces, the cookies of a saved sign-in), is in [cli.md](cli.md#known-secrets).

```yaml
# Vercel: the bypass secret from the project's settings (Protection Bypass for Automation)
http:
  headers:
    x-vercel-protection-bypass: ${VERCEL_AUTOMATION_BYPASS_SECRET}
```

### `apiOrigins`

Origins of an API on another host from the page, such as `https://api.example.com` for a front end on a preview URL. A fetch or XHR that returns 4xx or 5xx, or fails at the network, on a listed origin is reported by the `failed-requests` check like a same-origin one: a gating, high-severity finding whose target is `<METHOD> <host><path> <status or failure>` (the host without the scheme, so it is never the same finding as the page's own request to that path; the message and `request.url` hold the full URL). Without the key, failures on other origins are ignored (analytics and beacons), except scripts and stylesheets. Only fetch and XHR count: an image or font from the API host does not. Each entry must be an origin (http or https, a host, an optional port; no path, query or user info) and is reduced to `URL.origin`. An `allow` entry in a spec's `failed-requests` checks matches by path, so `GET /orders 500` also allows that path on an API origin. `apiOrigins` is not given the `http` headers or credentials. The same list marks origins the app owns for two more checks (D157): `duplicate-requests` also counts a repeated fetch or XHR to a listed origin, and `console` treats an uncaught exception whose top stack frame is a script on a listed origin as the app's own (high, gating) instead of a third party's (medium, non-gating). List the CDN or asset host that serves your bundle (a Next.js `assetPrefix`, CloudFront) for that last case. A listed origin, with the other hosts of its domain, also counts as your site's: the `unused-js` audit leaves out the scripts of any other site, and `console` leaves out what is written inside a frame of one ([checks.md](checks.md#console)). So list your CDN for unused code too, when it is on another domain than the page.

### `app`

`app.version` names the version of the app under test, so a report says which build it tested (D347). The report records `run.app = { version, source }`, from the first of these that gives a version: `SMOKEJUMPER_APP_VERSION` (`source: env`, the owner's word for this one run: a CI step that knows the build sets it); `app.version` (`config`); the `version` of `package.json` in the config's folder, only when `baseURL` is `localhost`, `127.0.0.1` or `[::1]` (`package.json`; a deployed site is not the build of this folder, and the file is read only when it is a regular file of at most 1 MiB); then what the first page of the run says (`meta`: a `<meta name="version">`, `<meta name="app-version">` or `<meta name="build">`, in that order; `next-data`: the `buildId` of `script#__NEXT_DATA__`; `header`: the `x-app-version` header of the page's response). With none of them, `run.app` is absent.

A version is 1 to 64 characters from letters, digits, `.`, `_`, `+` and `-`, and starts with a letter or a digit (`1.4.2`, `v2.0.0-rc.1+build.5`, `a1b2c3d`). A value of the config or of the variable that is anything else exits 2 (`invalid config key "app.version": must be 1 to 64 characters ...`, `SMOKEJUMPER_APP_VERSION must be 1 to 64 characters ...`); the variable's message does not print the value. A page's value that is not a version is dropped, and the next source is tried, with no warning. A value that has the shape of a secret (an access key id is letters and digits, so it matches) is refused too, because the report is redacted as a whole and a masked version would no longer be one: `must not have the shape of a secret`. A crawl of a URL that is not the config's `baseURL` ignores `app.version` and does not read `package.json` either (it is anonymous, D152: the folder is not that app's build); `SMOKEJUMPER_APP_VERSION` applies to any run.

### `model`

The model provider and roles: `baseURL` (any OpenAI-compatible endpoint), `name` (the resolver and judge model), `planner`, `apiKeyEnv` (the environment variable that holds the key), `judge` (`off` or `advisory`) and `pricing` (USD per million input and output tokens, per model id, each at least 0). `baseURL` and `apiKeyEnv` pick the endpoint and the environment variable that holds the key (a key is never a config value; a loopback `baseURL` needs none). Because the key is sent to `baseURL`, it must be an absolute `https:` URL, or `http:` on a loopback host (a local model server); any other value is a config error (exit 2); `name` resolves flow steps and expectations that the cache and rules cannot, and judges invariants; `planner` drafts specs for `plan`; `judge: off` skips the judge (`--no-judge` does too) and the report then says `run.judge: "off"`; `pricing` overrides the built-in prices used for the budget. See [ai.md](ai.md).

### `cache`

`cache.dir` is the action cache folder. Flows read and write `<cache.dir>/<spec id>.json` (commit these files: they are stable, reviewable JSON), and the impact map treats a changed cache file as a change to that spec.

### `budget`

- `maxMinutes` (default 10, more than 0): the run's time budget, checked when each page pass or flow pass starts, so a pass that starts just before the limit can finish up to its own timeouts (navigation 30 s, network idle, settle, and 10 minutes for a check that is still at work) after it. A page pass that has not started when it runs out is skipped (`pages[].skipped: "time"`), `summary.budgetExhausted` becomes true, and the run exits 3 unless a finding gates. Passes already running finish.
- `maxUsdPerRun` (default 0.5, at least 0): the model spend cap. Model calls stop when it would be exceeded; the remaining flow steps and judgments are `skipped-budget` and the run exits 3 unless a finding gates.

### `crawl`

- `maxPages` (default 50, an integer from 1 to 1000): how many distinct URLs a crawl visits. `crawl --max-pages` overrides it for one crawl. It is the limit that the sentence `page limit reached: checked <maxPages> pages and found at least <moreFound> more` names, and `report.json` records it with the count as `run.crawl` (D309).
- `sameOrigin`: only `true` is accepted. A crawl never leaves the origin it starts on; that is the start URL's origin, or the origin a scheme or `www.` redirect of the start URL moves it to.
- `auth` (optional, a key of [`auth`](#auth); an unknown name is a config error that lists the accepted ones, `invalid config key "crawl.auth": unknown auth "x"; accepted: user`): every crawled page is requested with that saved sign-in, so a crawl of an app behind a login checks the pages and not the login page (D322). A page that a spec with its own `auth` covers keeps that spec's sign-in. It applies to a crawl of the config's `baseURL` origin, and to another origin only with `--project`; on any other crawl it is dropped and the anonymous notice says `(crawl.auth "<name>" is not used)`. `crawl --auth <name>` replaces it for one crawl. A crawl signed in this way follows the [signed-in safety](cli.md#signed-in-safety) list, writes `run.crawlAuth` in `report.json` and prints `crawling signed in as "<name>"` on stderr. A sign-in that the app does not accept, or ends mid-crawl (the session can be logged out or rotated), fails the run: a link that leads to a login path gates as `redirected-to-login`, and one that answers 401 or 403 gates as a failed request. The trace files hold the session cookie, so use a test account. See [cli.md](cli.md#crawl).
- `exclude`: path globs added to the built-in `**/logout*`, `**/log-out*`, `**/signout*` and `**/sign-out*`. A path is matched with and without its leading slash, and `*` does not cross a `/`, so `**/logout*` matches `/logout` and `/account/logout` but not `/logout/now`. A link is matched as written and without its trailing slashes, so `/admin` excludes `/admin/` and `/admin/*` excludes `/admin/x/` (D230). A glob matches the full path of the page, base path included: under a `baseURL` of `https://host/app`, `/app/admin` or `**/admin` excludes `/app/admin/`, and `/admin` does not. A glob matches in any letter case, so `**/logout*` matches `/Logout` and `/admin/**` matches `/Admin/users` (changes D230). Excluded paths are never visited by a crawl, and the broken-links check never requests a link whose own path is excluded, in `crawl` and in `run`. A redirect **hop** into an excluded path is stopped only in a few places: by the probe of a crawl that carries credentials (a saved sign-in, `http.headers` or `http.credentials`), and by the visits of `plan`, `routes` and the drafts of `run --changed` when `http.headers` or `http.credentials` are sent. In `run` mode, and for a crawl probe that carries no credentials, a link or a page that redirects through an excluded path is followed to its end (with the session when the pass has one), so `crawl.exclude` is not a way to keep a request away from a state-changing endpoint that a redirect leads to (D354). The top-level [`exclude`](#exclude) does stop a redirect before such a page. A crawl names the links it did not visit for this reason in one warning, `excluded: N path(s) matched an exclude glob and were not visited: ...`.
- `excludeQuery` (D438): query parameters that make a plain visit do something, such as adding to a cart or deleting an item. A link that carries one of them is neither visited nor requested by the link check, in `run`, `crawl`, `baseline` and `plan`, so `/shop?add-to-cart=5` is left alone while `/shop` is checked. An entry is a name, which counts whatever its value is, or `name=value`, which counts for that value only. Both are matched whole and in any case, and a `[...]` after a name is not read, so `?action[]=delete` is `action=delete`. The default is the names `add-to-cart`, `addtocart`, `add_to_cart`, `remove_item` and `delete`, and `action` with the values `delete`, `remove`, `add`, `empty`, `clear`, `logout`, `signout`, `cancel`, `unsubscribe` and `buy`, so `?action=view` is an ordinary page. Other parameters that act, such as `?do=delete`, are followed unless you list them. A list you give replaces the default, and `[]` turns the rule off. The address you give `crawl`, and the pages your specs name, are visited whatever their query is, so `plan` writes no listed parameter into the `url` of a draft. A step of a flow that names such a link clicks it as written, but of several links to such an address it takes none ([ai.md](ai.md)). `report.json` counts the links in `run.excluded.byQuery` (no name or value of them is stored), and `run` and `crawl` print `excluded: N links left out by their query (crawl.excludeQuery)`. A probe also does not follow a redirect into such an address; `plan` does, because it loads pages in the browser.
- `robots` (default `auto`, D439): whether a crawl obeys the site's `robots.txt`. `auto` obeys it only for a site that is not your `baseURL`; `respect` always; `ignore` never. `crawl --ignore-robots` ignores it for one crawl. See [cli.md](cli.md#crawl).

### `baseline`

`baseline.file` is where `npx smokejumper baseline` writes the known findings and where `run` and `crawl` read them; a missing file means no baseline. It holds `{ version: 1, createdAt, entries }`, each entry `{ fingerprint, source, route, message }`, sorted by fingerprint. Commit it. A file that is not a version 1 baseline makes the run exit 2.

### `impact`

`ignore` and `global` are globs added to the impact map's built-in lists: a matching changed file is ignored, or makes every spec run. They are matched against paths relative to the config's directory. An entry that starts with `!` takes back what the entries before it matched: with `[lib/**, "!lib/format.ts"]`, `lib/format.ts` does not match. Quote it, because YAML reads a bare `!` as a tag. A list of only such entries matches nothing. `!(a|b)` stays a pattern, so write an exception for a route group at the start of a path as `"!\\(shop)/**"`; an `ignore` entry that starts with `!(` matches nearly every file, and `impact` and `run --changed` warn about it. Yours come after the built-in ones, so `!docs/**` makes changes under `docs/` count again. An exception in `global` takes back entries of that list only, not the other files that are always global (a root layout, a global stylesheet). The built-in lists are in [impact.md](impact.md#3-global-files). An ignore glob (yours or built in) gives way to explicit hints: a file that a spec's `sources` glob matches, a file a page imports, and a content page (a Markdown or Astro page under `app/`, `src/app/` or `src/pages/`) is not ignored. So an `impact.ignore` entry `lib/**` hides a change to `lib/unused.ts` that no page imports, but not a change to a `lib` file that a page imports. Rules in [impact.md](impact.md#2-ignored-files).

### `capture`

`capture.fullPage` (boolean, default `true`) saves a second screenshot with each page pass: `screenshots/<key>-full.png`, the whole page from the top, named by `pages[].screenshotFull` in `report.json` and linked as `full page` in `report.html`. The width is the page's scroll width, at most 4,000 px, and the height is its scroll height, at least the viewport height and at most 12,000 px (a longer page is cut there). It is saved only for a page that loaded and did not land on another origin or the login page, never for a flow pass, and a capture that fails is a warning (`full-page screenshot failed: ...`), not a failure. Before the picture the page is scrolled down screen by screen (at most 15 screens, 100 ms each, at most 3 s in all, waiting for the pictures it passes) and back to the top. Then the pass waits for CSS animations and transitions that can still end inside those 3 s, so lazy pictures and content that fades or slides in on scroll are in the full-page picture and the slices; an endless, paused or longer animation is pictured as it is. Content that the page still does not show stays blank, also content that a page hides again when it leaves the screen. The first-screen picture and the checks' numbers are taken before the scroll. The request log is written as it stood before that scroll, so what the scroll or the capture loaded is not in it. With the picture come its slices from the top, `screenshots/<key>-part<n>.png` in `pages[].screenshotParts`: 1,200 px high at widths under 768 px and 1,400 px otherwise, to the end of the page or to 12,000 px, at most ten at widths under 768 px and nine at wider ones (D534). A page that goes on past the last slice has `pages[].slicesEnd`, the pixel the slices end at and the height of the page, and the review packs say both. Before the picture and the slices, the pages of frames that the scroll loaded are waited for, at most 3 s: only at a width that gets slices, and only those of frames that are shown in the scrolled part (not one that is hidden, fully see-through, or off the page to the left or above it). Slices are saved at the narrowest and the widest width of the run only. On a page that scrolls inside a box (the document is no higher than the window, and a box that covers half of the window or more holds 1.3 times its height or more), that box is scrolled instead, the slices are pictures of the window one box height apart, the page entry has `innerScroller: true` (at every width, also one with no slices), and the full-page picture is the first screen. The same number of slices is taken of a box as of a page, and each is as high as the window, so a box can end before 12,000 px: at 1440 x 900 nine slices show 8,100 px of it. With less than 30 s of `budget.maxMinutes` left, a page is neither scrolled nor sliced, and a warning says so; no slice is started with less than 15 s left, which is warned too. A page that moves to another origin or path while it is scrolled or pictured keeps no full-page picture, no slice and no page text, with a warning. Set `capture.fullPage` to `false` to save only the viewport screenshot and to skip the scroll.

`capture.hide` (a list of CSS selectors, default `[]`, at most 20 of up to 200 characters; D535) leaves boxes out of the full-page picture and its slices, for example a cookie notice that covers every page:

```yaml
capture:
  hide: ['#cookie-notice', '.chat-button']
```

The boxes are hidden in those pictures only. The first-screen screenshot, the page text and every check see them as a visitor does, so a notice that covers a button is still found. A selector may not hold `{`, `}`, `<`, `@`, a backslash or a comment, and must close each bracket and quote it opens.

### `checks`

One switch for every check, and the settings of the `a11y`, `security` and `outside-links` checks.

```yaml
checks:
  layout:
    enabled: false
```

- The checks are `overflow`, `duplicate-requests`, `console`, `failed-requests`, `a11y`, `broken-links`, `vitals`, `perf`, `security`, `layout`, `content`, `page-basics`, `outside-links` and `keyboard`. Each is on by default; `outside-links` is off for some runs ([below](#checksoutside-links)).
- A check that is off does not run. The report names it (`run.looked.off`, and "Checks switched off" in `report.html`), and a comparison with an earlier run says that what it found there was not looked for, never that it is fixed.
- When every check that can fail a run is off (`overflow`, `duplicate-requests`, `console`, `failed-requests`, `broken-links`, `perf`, and `a11y` with `gate: true`), the run says so in one warning. A page that does not load or is redirected, and a journey, can still fail it.
- To quiet one finding and keep looking, use [`ignore`](#ignore) or a spec's `checks.<check>` instead.

#### `checks.a11y`

Accessibility findings do not fail a run by default. The report lists a critical or serious violation as "Should fix" (and a moderate one; a minor one is "Worth a look"), with the severity axe gave it. To fail the run on critical and serious violations, as 0.3 did:

```yaml
checks:
  a11y:
    gate: true
```

- `gate` (boolean, default `false`): `true` makes a critical or serious violation "Must fix": the run exits 1. A draft spec's violations never gate, and neither do accepted (baseline) or ignored ones. A crawl of a site with no config uses the default.
- To ignore a violation on one route, use that spec's [`checks.a11y.ignore`](specs.md#a11yignore-axe-rule-ids). The spec file holds that list; this config does not take it.
- Comparing a run with an earlier one, a violation that failed the run then and is only reported now is still there, not fixed.

#### `checks.outside-links`

The [`outside-links`](checks.md#outside-links) check asks whether the links to other sites still answer. Left unset, it is off when the app under test is on this machine or a private network.

```yaml
checks:
  outside-links:
    enabled: true
```

- `enabled` (boolean, no default): `true` runs the check for an app on this machine or a private network too; `false` removes it from every run.
- In a run that signs in or sends configured HTTP access ([`auth`](#auth-sign-in-states), [`http`](#http)) the check is off whatever this says.

#### `checks.security`

The `security` check has a switch for the whole check and one for each rule; its findings are advisory and never gate.

```yaml
checks:
  security:
    enabled: true
    rules:
      missing-headers: false
```

- `enabled` (boolean, default `true`): `false` removes the check from the run.
- `rules` (rule id to boolean, every rule `true` by default): a rule set to `false` reports nothing, and the other rules still do. A rule you leave out stays on. The seven ids are `secret-in-url`, `secret-in-page`, `mixed-content`, `cookie-flags`, `missing-headers`, `open-cors` and `server-disclosure`.

An unknown key is an error that lists the accepted ones, and a value that is not a boolean is an error that names the key:

```text
error: /app/smokejumper.config.yaml: unknown config key "checks.perfs"; accepted keys: overflow, duplicate-requests, console, failed-requests, a11y, broken-links, vitals, perf, security, layout, content, page-basics, outside-links, keyboard
error: /app/smokejumper.config.yaml: unknown config key "checks.a11y.ignore"; accepted keys: enabled, gate (an ignore list is checks.a11y.ignore in the frontmatter of a spec file, not in this config)
error: /app/smokejumper.config.yaml: unknown config key "checks.security.rule"; accepted keys: enabled, rules
error: /app/smokejumper.config.yaml: unknown config key "checks.security.rules.missing-header"; accepted keys: secret-in-url, secret-in-page, mixed-content, cookie-flags, missing-headers, open-cors, server-disclosure
```

The config switches a rule off for every page. To accept one finding on one route, use that spec's [`checks.security.ignore`](specs.md#securityignore-rule-ids), which keeps the finding in the report as suppressed.

### `perf`

The numbers the audits of the `perf` check compare against (rule ids in [specs.md](specs.md#perfignore-audit-ids)). Every key except `gateBudgets` and `longRequests` is a number above 0; `unusedJsPercent` is at most 100. A key you leave out keeps its default, so setting only `perf.slowApiMs` to `2500` changes one threshold. An unknown key is an error that lists the fourteen accepted names. 1 KB is 1,024 bytes.

`slowWarnMs` and `slowFailMs` are the two limits of the `slow-load` and `slow-request` rules ([checks.md](checks.md#perf)); `slowFailMs` must be greater than `slowWarnMs`, or the config is an error.

`longRequests` is a list of pathname globs (no query). List the long-polling paths of your app here:

```yaml
perf:
  longRequests:
    - /api/notifications/poll
    - '/api/live/**'
```

A request to a listed path is never counted by the `slow-request` rule (the time rule) and never waited for. The list works for a crawl too, which has no spec to hold a `checks.perf.ignore`. A server-sent event stream or a websocket needs no entry: `slow-request` never counts it.

Two rules look at a listed path differently, on purpose:

- `slow-request` (the time rule) skips a listed path.
- The `slow-api` tip (an own-origin API call over the API limit) still sees a listed path and a finished stream. A tip never fails the run. In a spec, `checks.perf.ignore` with `slow-api` silences it for that spec; a crawl has no spec, so the only way to quiet it there is a higher `slowApiMs`, which changes the limit for every call.

To accept one slow request on one page instead, use that spec's `checks.perf.ignore`, for example `slow-request /api/events*` ([specs.md](specs.md#perfignore-audit-ids)).

`gateBudgets` (boolean, default `false`) is not a threshold: it decides whether the findings of a spec's [`budgets`](specs.md#budgets) can fail a run. Off, a budget finding is `medium` and never gates. On, the budget findings of an `approved` spec gate (a draft spec's never do, and nothing gates with `--dev-server`). Turn it on knowing that the timing budgets (`lcpMs` and `cls`) are noisy: they depend on the machine and the network of the run and can fail a build that changed nothing. `transferKb` and `requests` are stable between runs of the same build.

Three defaults are floors that keep an ordinary production framework page quiet; the first two were set from a measurement of the `buggy-shop` fixture served by `next start` (D259):

- `renderBlockingCssKb: 20`. A blocking script always counts, but the one 907-byte stylesheet in the head of every route is how Next.js ships its CSS, and a page cannot avoid it.
- `unusedJsMinKb: 250`. The largest script of the fixture is 229,281 bytes with 66 to 67 percent of it unused (about 152,000 bytes), on every route; a share alone would flag every page. The unused bytes, not the file size, must exceed this.
- `lazyImageMinKb: 10`. An icon or a small image below the fold gains almost nothing from `loading="lazy"`. This one is a floor, not a measured value.

### `lighthouse`

`lighthouse.enabled` (boolean, default `false`) is the config form of `--lighthouse` on `run` and `crawl`: Lighthouse runs on each route after the checks. `baseline` never runs it. `lighthouse.formFactor` (`mobile`, the default, or `desktop`) is the form factor of its one run per route; `desktop` uses Lighthouse's own desktop settings. Any other value is an error that lists the two. Lighthouse is advisory and never gates. It needs the `lighthouse` package (`npm i -D lighthouse@13.8.0`) and is skipped, with a warning, when `http.headers` or `http.credentials` is set. What it writes, every skip and the DevTools port it needs: [checks.md](checks.md#lighthouse-opt-in).

### `review`

`review.instructions` is your own prompt for the AI review and the judge: one text, or a list of at most 10, each at most 300 characters, in plain words.

```yaml
review:
  instructions:
    - Prices always show the currency
    - Never address the reader informally
```

These hold for every page; a spec's [`review`](specs.md#review) key holds for its page. The review pack, its picture jobs and the judge give each one a short id (`c1`, `c2` for these; `s1`, `s2` for the specs'). A finding that rests on one names it, and the report shows your words beside the finding. Every instruction is listed with what came of it: holds, broken, could not be judged, or not checked. So an instruction that nobody looked at is never read as passed. No instruction ever fails a run. A model reads these words, so write no secret in them; what looks like a secret is masked before it is sent or stored. Without an AI review or a model (`--no-model`) they are not used. More: [review.md](review.md#your-own-instructions).

### `logs`

`logs.keep` (a whole number from 0 to 10000, default `200`) is how many run-log files stay in the log folder after a command ends: the oldest beyond it are removed, and only files that are run logs of this tool and were last written more than an hour ago (see [The run log](cli.md#the-run-log)). That folder is `~/.smokejumper/logs`, shared by every project of the user, and this key belongs to one project, so when projects differ the smallest value that runs wins: a command with `keep: 20` prunes the folder down to 20 files, whatever another project says. `0` only stops the command that reads it from writing a log (nothing is made and nothing is removed); it does not delete the logs that exist. The command reads the key once it has loaded the config, so a command that exits 2 before that (a bad `--run-id`, a crawl URL, `--viewports` or `--max-pages` that is refused, a config that cannot be loaded) still writes a log of its error, as it does with no config. A crawl of a URL that is not the project's `baseURL` uses the default 200. Any other key under `logs` (a `logs.dir`, for one) is an error that lists `keep`: the folder moves with the environment variable `SMOKEJUMPER_LOG_DIR`, never with the config.

### `runsDir`

Where runs are written: `<runsDir>/<run id>/` for each run, or `<runsDir>/<name>/<run id>/` with `--run-id <name>`, and `<runsDir>/latest.txt` for the latest run. `init` adds `**/.smokejumper/runs/` to `.gitignore`. The layout is in [cli.md](cli.md#the-run-directory). The impact map ignores every file under `runsDir`, so a custom directory that is not in `.gitignore` does not make `impact` or `run --changed` run every spec.

### `runIdHost`

`true` by default: a run id carries your user name (what `whoami` prints) between the time and the four random characters (`20261219-221500-pat-tester-a1b2`), and the report is also written as a file for sharing, `smokejumper-<run id>.html`, beside `report.html` (see [The run directory](cli.md#the-run-directory)). The name of the setting is from 0.3, which put the computer's name there; a run made by 0.3 keeps its id and is still listed, compared and updated. The name is written lowercase, with every other character turned to `-` (`Pat.Tester` becomes `pat-tester`; of `DOMAIN\user` only `user`), cut at 20 characters in the id and at 63 in the file name. On a CI runner it is the user the job runs as. Where the user id has no entry in the password file (some containers), or the name has no letter from `a` to `z` and no digit, the id has no name, with no warning.

**A user name is personal, and it travels with a file you send.** It is in `report.json`, the report page, `summary.md`, the pull request comment and, for the name of a log file, in the log folder in your home folder (see [The run log](cli.md#the-run-log)). `runIdHost: false` leaves it out of all of these: ids are `<time>-<4 hex>`, the shareable copy is `smokejumper-<run id>.html`, and a log file is named with the time and four random characters only. The environment variable `SMOKEJUMPER_RUN_ID_HOST=0` does the same for one command, with a config or without one, and wins over `runIdHost: true`; unset or empty leaves the config in charge; any other value (`1` and `false` included) exits 2 ([cli.md](cli.md#environment-variables), D374). Only the command that makes a run puts the name into a run folder; `review` and `analyze` read it for their own log file and write it nowhere in a run folder that exists.

### `concurrency`

How many page passes run at once, all in one browser: an integer from 1 to 16. The default is the machine's available parallelism, clamped to 2..8.

### `ci`

What a CI job does. The `ci` command reads the whole block, and the [GitHub Action](action.md) runs that command. `run --ci` reads `checks`, `scope` and `ai` only: it tests specs, against an app that already runs. No other command reads the block.

```yaml
ci:
  test: auto      # auto: the specs when one is approved, else a crawl; or specs, crawl, both
  gate: true      # false: report only, findings never fail the job
  checks: all     # all, or a list such as [console, failed-requests, overflow]
  scope: changed  # changed: only the specs the pull request affects; all: every spec
  ai: off         # off: no model call; on: the model runs journeys and judges, with your own key
  app:
    start: npm run preview       # or serve: dist, a folder of ready pages
    url: http://localhost:4321   # left out: baseURL
    waitSeconds: 300
```

Without the block the job tests what `baseURL` answers with, with the values above. With neither `start` nor `serve`, the app has to run already, or be a deployed preview.

| Key | What it does | Flag that wins over it |
| --- | --- | --- |
| `test` | `auto` runs the specs when at least one is approved, and crawls the app when none is. Drafts do not count, since a draft never fails a run. `specs` and `crawl` do only that; `both` runs the specs, then the crawl | `--test <auto\|specs\|crawl\|both>` |
| `gate` | `false` lets the job pass whatever was found (exit 1 and 3 become 0). A broken setup (exit 2) and a run that checked no page still fail, so that a job which tests nothing is noticed | `--gate <on\|off>` |
| `checks` | The checks a CI run runs. A list only narrows: a check that `checks.<id>.enabled: false` switches off stays off. The ids are those of [`checks`](#checks) | `--checks <all\|id,id>` |
| `scope` | `changed` runs what the diff from the base branch affects, as `run --changed` does. The base is `--base <ref>`, else `origin/$GITHUB_BASE_REF`; with neither, every spec runs and a warning says so. A crawl always visits the whole app | `--scope <changed\|all>`, `--changed` |
| `ai` | `off` calls no model: a flow replays from the action cache and the rules, and one that needs a model leaves the run incomplete (exit 3). `on` lets the model resolve flow steps and judge, within `budget` | `--ai <off\|on>`, `--no-model`, `--no-judge` |
| `app.start` | The command that starts the app, run by a shell in the folder of the config. It is ended with the processes it started once the tests are over | `--start <command>` |
| `app.serve` | A folder inside the project that is served for you, for a site of plain files. Not together with `start` | `--serve <folder>` |
| `app.url` | The address to test, when it is not `baseURL`, such as `${PREVIEW_URL}` | `--base-url <url>` |
| `app.waitSeconds` | How long the app may take to answer, from 1 to 3600 | `--wait <seconds>` |

`start` and `serve` are taken as written: `${NAME}` in them is not replaced by smokejumper. The shell that runs `start` reads its own variables, so `PORT=${PORT} npm start` works, and the text of a variable, such as the name of a branch, is never made part of the command.

`url` does take `${NAME}`. Use the address that the deploy step gives. Do not build a host from the name of a branch: whoever names the branch would choose where your `http` headers and credentials go.

With `ai: on` the key is read from the variable that `model.apiKeyEnv` names (`SMOKEJUMPER_API_KEY`). The `ci` command also takes it from `SMOKEJUMPER_API_KEY` when that variable is empty, so one secret serves any provider. Keep it in a CI secret, never in the config. **With no key set, the run does not fail for it:** a warning says that no model was called, and flows that need one are listed as not run instead of making the run incomplete. So a pull request from a fork, which gets no secret, still gets the result of the code checks. Everything else that can fail a run still does.

So that a green CI run is not read as a full one, the terminal, `summary.md` (the pull request comment) and the report page say in one line what was left out: the specs the change does not affect, the checks switched off, and AI.

## A config with every key

Every key at its default, except `baseURL`, `framework`, `auth`, `http`, `apiOrigins`, `app`, the `crawl.exclude` and `impact` entries, and `concurrency`. `VERCEL_AUTOMATION_BYPASS_SECRET` must be set, or a command exits 2. This block is written by hand; `npx smokejumper init --print-config` prints the same settings, each with its explanation, made from the table above, so it is always current.

```yaml
# yaml-language-server: $schema=https://unpkg.com/smokejumper/config.schema.json
baseURL: ${PREVIEW_URL:-http://localhost:3000}
framework: nextjs-app
specsDir: smokejumper/specs
viewports: [phone, tablet, windows-16, macbook-16]
colorSchemes: [light]
exclude: []
ignore: []
auth:
  user:
    storageState: .auth/user.json
    setup: smokejumper/auth.setup.ts
loginPaths:
  - '**/login'
  - '**/log-in'
  - '**/signin'
  - '**/sign-in'
  - '**/sign_in'
  - /auth
  - '/auth/**'
  - '/api/auth/signin/**'
http:
  headers:
    x-vercel-protection-bypass: ${VERCEL_AUTOMATION_BYPASS_SECRET}
apiOrigins:
  - https://api.example.com
app:
  version: '1.4.2'
model:
  baseURL: https://api.anthropic.com/v1
  name: claude-haiku-5-5
  planner: claude-sonnet-5-5
  apiKeyEnv: SMOKEJUMPER_API_KEY
  judge: advisory
  pricing: {}
cache:
  dir: .smokejumper/cache
budget:
  maxUsdPerRun: 0.5
  maxMinutes: 10
crawl:
  maxPages: 50
  sameOrigin: true
  exclude:
    - '/admin/**'
  excludeQuery: [add-to-cart, addtocart, add_to_cart, remove_item, delete, action=delete, action=remove, action=add, action=empty, action=clear, action=logout, action=signout, action=cancel, action=unsubscribe, action=buy]
  robots: auto
baseline:
  file: smokejumper/baseline.json
impact:
  ignore:
    - 'storybook/**'
  global:
    - src/styles/tokens.ts
capture:
  fullPage: true
checks:
  a11y:
    gate: false
  security:
    enabled: true
    rules:
      secret-in-url: true
      secret-in-page: true
      mixed-content: true
      cookie-flags: true
      missing-headers: true
      open-cors: true
      server-disclosure: true
perf:
  oversizedImageRatio: 4
  oversizedImageMinKb: 50
  uncompressedTextMinKb: 10
  largeJsKb: 300
  heavyPageKb: 3072
  slowApiMs: 1000
  slowWarnMs: 5000
  slowFailMs: 10000
  longRequests: []
  renderBlockingCssKb: 20
  lazyImageMinKb: 10
  unusedJsPercent: 60
  unusedJsMinKb: 250
  gateBudgets: false
lighthouse:
  enabled: false
  formFactor: mobile
review:
  instructions: []
logs:
  keep: 200
runsDir: .smokejumper/runs
runIdHost: true
concurrency: 4
ci:
  test: auto
  gate: true
  checks: all
  scope: changed
  ai: off
  app:
    start: npm run preview
    url: http://localhost:4321
    waitSeconds: 300
```
