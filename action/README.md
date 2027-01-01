# smokejumper GitHub Action

> [!NOTE]
> This page is about `abhijitbansal/smokejumper/action@v0.9.0` and later. A project that has smokejumper in its dependencies needs 0.9.0 or newer there too, because the Action calls `smokejumper ci`; a project that does not list it needs nothing. The input `upload-signed-in` and a [login](../docs/action.md#an-app-with-a-login) need 0.10.0 of both. This repository's own CI runs the Action on `ubuntu-latest` in seven set-ups (the `action` job of [ci.yml](../.github/workflows/ci.yml)): a small app that must pass, the same app with a planted fault, which must fail the job, the fault in a job that only reports, the specs with a crawl, an [app with a login](test-app/login/), the same app with one variable of its login left out, and a [plain HTML site](test-site/) for which the Action installs its own Smokejumper. AI in the Action was shown once, with a small model that the runner hosted ([Tested with](../docs/ai.md#tested-with)). Not shown on a runner: a hosted AI provider with a real key, a private repository, a pull request from a fork or by Dependabot, a runner without the system libraries of Chromium, a protected preview, a `deployment_status` event, a named run, what the uploaded artifact holds, and macOS or Windows runners.

A composite action that runs [`smokejumper ci`](../docs/cli.md#ci): it tests your app as the [`ci` block](../docs/config.md#ci) of your config says, uploads the run, upserts one pull request comment, and fails the job when the result counts and is a failure. [`smokejumper init --ci`](../docs/cli.md#init) writes the workflow for your project. Complete examples for a Node.js app, a plain HTML site, an app with a login, a preview deploy and AI with any provider are in [docs/action.md](../docs/action.md).

> [!WARNING]
> Never run this action on `pull_request_target` with code from a fork. That event runs in the base repository with its secrets and a write-capable `GITHUB_TOKEN`; checking out and building the fork's code there (and running its `npm` scripts or sign-in script, or smokejumper with its `smokejumper.config.yaml`, which picks the address that is opened, the headers and the variables that are read) hands both to whoever opened the pull request. Use the `pull_request` event: a fork's run then gets a read-only token and no secrets, and the comment step fails without failing the job.

## Usage

```yaml
      - uses: abhijitbansal/smokejumper/action@v0.10.0
        with:
          api-key: ${{ secrets.SMOKEJUMPER_API_KEY }} # used only when ci.ai is on
```

It needs no input. An input that is set wins over the config.

## Inputs

| Input | Required | Default | What it does |
| --- | --- | --- | --- |
| `base-url` | no | `''` | URL of the app to test. Empty: `ci.app.url` of the config, else its `baseURL`. |
| `start-command` | no | `''` | Shell command that starts the app, such as `npm start`. Empty: `ci.app` of the config says how the app starts or which folder is served; with neither, the app has to run already. |
| `base-ref` | no | `${{ github.base_ref }}` | Branch to diff against, without `origin/`. A ref that already starts with `origin/`, or a full 40 or 64 digit commit SHA, is used as given (a short hex word is taken as a branch name). Used when the scope is `changed`. |
| `mode` | no | `''` | Empty: `ci.scope` of the config decides (`changed` by default). `changed` runs only the specs the diff touches and `all` runs every spec, whatever the config says. Any other value fails with exit 2. |
| `api-key` | no | | Model API key, passed to smokejumper as `SMOKEJUMPER_API_KEY`. It is used only when `ci.ai` is `on` (or `judge` is `true`). Without a key, as on a pull request from a fork, the run says that no model was called and does not fail for the flows that need one. |
| `judge` | no | `''` | Empty: `ci.ai` of the config decides whether a model is called, the judge included. `'true'` turns AI on for this run; `'false'` skips the advisory judge. The judge never fails the job. You need neither value when the config says what you want. |
| `headers` | no | | HTTP headers for a protected preview, one `Name: value` per line, built from a repository secret. smokejumper sends them (it gets them in the `SMOKEJUMPER_HEADERS` variable, never as an argument) while it waits for the app and on every request to the app's own origin and to no other origin, except that an app redirect to another origin carries them to that origin and to every later hop of the same redirect chain. A name is letters, digits, `-` and `_`; a bad line exits 2 and names its line number, not its text. See [docs/action.md](../docs/action.md#protected-previews). |
| `github-token` | no | `${{ github.token }}` | Token for the comment. It needs `pull-requests: write`. Pass `''` to post no comment. |
| `specs-dir`, `runs-dir` | no | `''` | No longer needed: the config is read (`specsDir`, `runsDir`). A value that differs from it prints a warning, and the config's folder is used. |
| `working-directory` | no | `.` | Directory that holds `smokejumper.config.yaml` (or `.yml`), or one below it. |
| `wait-timeout` | no | `''` | Seconds the app may take to answer 2xx or 3xx, from 1 to 3600. Empty: `ci.app.waitSeconds` of the config (300). |
| `upload-traces` | no | `'false'` | `'true'` also uploads the Playwright traces. A trace holds every request and response of the page, cookies and authorization headers included, so the default leaves the `traces/` folder out. Any other value fails with exit 2. |
| `upload-signed-in` | no | `'false'` | `'true'` also uploads a run that used a sign-in of the config (`auth`) when the repository is not known to be private. Its screenshots show the account, and other GitHub users can download an artifact of a public repository, so the default holds such a run back. The page of the job and the comment are written all the same. A private (or internal) repository uploads it either way, when the event of the job says that it is private; that of a scheduled job may not. A login that a flow does by itself, with no `auth` in the config, is not known as a sign-in, and its run is uploaded. Any other value fails with exit 2. |
| `retention-days` | no | `'7'` | Days the artifact is kept, a whole number from 1 to 90. Any other value fails with exit 2. |

## Outputs

| Output | What it holds |
| --- | --- |
| `exit-code` | What the job ends with (0, 1, 2 or 3, see below). Empty when the run step never ran. |
| `verdict` | What the runs say, with the same numbers. It differs from `exit-code` only when `ci.gate` is off. |
| `run-id` | Id of the run this job wrote, relative to the runs folder (with `ci.test: both`, the run of the specs): `<id>` (on a runner the id carries the runner's name, `20261219-221500-runner-7-a1b2`; `runIdHost: false` leaves it out), or `<name>/<id>` when the job names its run (`SMOKEJUMPER_RUN_ID`, for example `pr-${{ github.event.number }}`; a branch name with `/` or capitals breaks the name rule and exits 2). The artifact is `smokejumper-<run-id>`, with `/` written as `-`; read it from `artifact-name`. Empty when it wrote none. |
| `artifact-name` | Name of the artifact this job uploaded: `smokejumper-<run-id>` with `/` written as `-` (`smokejumper-pr-42-<id>` for the run `pr-42/<id>`). GitHub expressions have no replace function, so a later job that downloads the artifact (`actions/download-artifact`) takes the name from this output, not from `run-id`. When only the crawl of `both` is uploaded, the id is that of the crawl. Empty when nothing was uploaded: no run directory was written, or the run was held back (`upload-signed-in`). `actions/download-artifact` with an empty name takes every artifact, so let the later job ask for `artifact-name != ''` first. |
| `report` | Path of the `report.json` of that run. Empty when there is none. |
| `crawl-run-id`, `crawl-report` | The same two for the crawl that ran beside the specs (`ci.test: both`). Empty otherwise. |
| `comment` | How the step that writes the pull request comment ended: `success`, `failure` or `skipped`. A failure there never fails the job. |

Read them in a later step with `steps.<id>.outputs.<name>`, giving the action step an `id`. The job still fails on a non-zero exit code; use `if: always()` on a later step to read the outputs after a failure.

## What it runs

1. Checks the inputs. A bad value exits 2 and names the accepted values.
2. Finds smokejumper: the nearest `node_modules/.bin/smokejumper` from `working-directory` up to the workspace, else one on the `PATH`. When a `package.json` on that way lists it and it is not installed, the job ends with exit 2 and asks for the install. When none lists it, `npm install --ignore-scripts` puts the version of the Action into the runner's temp folder, outside your project. One without the command `ci` (older than 0.9.0) is refused.
3. Runs `smokejumper ci --print` with the inputs that are set, so the log shows each setting with its source, and a mistake in the config ends the job before anything is downloaded.
4. Restores the action cache (the config's `cache.dir`) with `actions/cache/restore`. A `cache.dir` that holds the runs or a saved sign-in ends the job with exit 2, because pull requests from forks can read the cache of the default branch. The key is the runner OS plus a hash of the specs and of any committed cache.
5. Restores `~/.cache/ms-playwright` (key: runner OS, runner CPU architecture and the Playwright version, 1.64.1), installs Chromium with `npx playwright@1.64.1 install chromium`, and saves the browser cache when the key was new.
6. Runs `smokejumper ci`, which starts or serves the app, waits for it, runs the specs, a crawl or both, and stops the app. The step records the exit code instead of failing. The summary goes to the page of the job.
7. Saves the action cache when the key is new, even after a failing run.
8. Uploads the run (`report.json`, `report.html`, screenshots, request logs, and the traces when `upload-traces` is `'true'`) as the artifact `smokejumper-<run-id>` (`/` written as `-`), kept for `retention-days`. A job that wrote no run uploads nothing. A run that used a sign-in of the config is uploaded only from a private repository or with `upload-signed-in: 'true'`; the log says so, and with `ci.test: both` each run is decided by itself (with one run in it, the files are at the top of the artifact; with two, each run has its folder). A smokejumper older than 0.10.0 does not say whether it used a sign-in: then the run is held back unless its report says that it was not signed in.
9. On `pull_request` events, runs `smokejumper comment` to create or update the one smokejumper comment.
10. Exits with the saved code.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Pass. |
| 1 | Gating findings: new findings from code checks or failed flows, or a page that did not load or was redirected to a login page or another origin, on specs that are not drafts. |
| 2 | Config or infrastructure error: a bad input, an unreachable `base-url`, an invalid spec or config, a missing browser. |
| 3 | The run did not complete and nothing gates: the model or time budget ran out, a check threw on a page, or a flow of an approved spec had no model or cached action to run it with. |

The job fails on any code other than 0. With `ci.gate: false`, 1 and 3 become 0 and are kept in `verdict`; 2 fails the job all the same.

## Notes

- **A login:** give the step an `env:` with one repository secret for each variable that `auth.<name>.env` of the config names ([an app with a login](../docs/action.md#an-app-with-a-login)). Use secrets only: GitHub prints every other value in the log, and every step inside the Action gets them.
- The runner must be able to reach `base-url`. A preview behind deployment protection (Vercel Authentication, a Netlify password) answers 401 or redirects to a login page, so pass the bypass header in `headers` (see [docs/action.md](../docs/action.md#protected-previews)), allow the runner through, or test a server started in the job.
- Install your dependencies before this step, so that your project's own smokejumper is used. The browser is installed with `npx playwright@1.64.1`, the version the CLI depends on: a project that already has that playwright uses its copy, and any other gets the package downloaded by that exact version.
- Node.js 22.18 or later has to be on the runner; `actions/setup-node` puts it there.
- The Chromium install does not pass `--with-deps` (it would reinstall the system packages on every run, cached browser or not), so Chromium's system libraries must already be on the runner. A runner image that lacks them needs `sudo npx playwright@1.64.1 install-deps chromium` before this step. The `ubuntu-latest` image has them. What is tested on which runner: [docs/action.md](../docs/action.md#runners).
- `fetch-depth: 0` gives the run the base branch. With a shallow clone the impact map cannot diff, so every spec runs.
- What a run left out (specs, checks, AI) is one line in the comment, in `summary.md` and in the report, so that a green job is not read as a full run.
- Committing `.smokejumper/cache` keeps replays deterministic and reviewable. The cache key covers the committed files, so a restored CI copy never replaces newer committed entries. A key that already exists is not saved again, so commit the cache files a run heals.
- On a pull request from a fork the token is read-only. The comment step then fails without failing the job; the exit code still decides the result.
- Traces record the test session's requests and page state, cookies included, so they are not uploaded unless you set `upload-traces: 'true'`. Use a test account either way, and keep `retention-days` short.
- The `actions/cache` and `actions/upload-artifact` steps in `action.yml` are pinned to full commit SHAs (each line names its tag in a comment), so a moved tag cannot change what runs in your job.
