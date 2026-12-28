# smokejumper GitHub Action

> [!NOTE]
> **First release: 0.7.0.** Reference it as `abhijitbansal/smokejumper/action@v0.7.0` or a later tag. The tags before `v0.7.0` hold an `action/` folder that never ran, so reference none of them. The project needs smokejumper 0.7.0 or newer in its dependencies, because the Action calls `run --ci`. This repository's own CI runs the Action on `ubuntu-latest` against the small app in [test-app/](test-app/), once on the clean app, which must pass, and once with a planted fault, which must fail it (the `action` job of [ci.yml](../.github/workflows/ci.yml)). Not shown on a runner: a private repository, a pull request from a fork, a protected preview, a `deployment_status` event, a named run, what the uploaded artifact holds, and macOS or Windows runners.

A composite action that runs `smokejumper run --ci` against your app on a pull request, uploads the run directory, upserts one pull request comment (findings table plus links), and fails the job when smokejumper fails. [`smokejumper init --ci`](../docs/cli.md#init) writes the workflow for your project; what a run does is the [`ci` block](../docs/config.md#ci) of your config.

> [!WARNING]
> Never run this action on `pull_request_target` with code from a fork. That event runs in the base repository with its secrets and a write-capable `GITHUB_TOKEN`; checking out and building the fork's code there (and running its `npm` scripts or sign-in script, or smokejumper with its `smokejumper.config.yaml`, which picks the address that is opened, the headers and the variables that are read) hands both to whoever opened the pull request. Use the `pull_request` event: a fork's run then gets a read-only token and no secrets, and the comment step fails without failing the job.

## Usage

`npx smokejumper init --ci` writes a workflow like this one from your lockfile and scripts, with the actions pinned to commit SHAs:

```yaml
name: smokejumper
on:
  pull_request: {}

permissions:
  contents: read
  pull-requests: write # the PR comment

jobs:
  qa:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # the diff is taken against origin/<base branch>
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci # installs smokejumper from your devDependencies
      - run: npm run build # skip this if your app needs no build
      - uses: abhijitbansal/smokejumper/action@v0.7.0
        with:
          base-url: http://localhost:3000
          start-command: npm start # the action starts the app, waits for it and stops it
          api-key: ${{ secrets.SMOKEJUMPER_API_KEY }} # used only when ci.ai is on
```

`start-command` makes the action start your app itself, in the background, and stop it after the run. For a preview deploy (Vercel, Netlify), leave it out and pass the preview's URL as `base-url`. The action polls the URL every 5 seconds for up to `wait-timeout` seconds, so the job can start before the deploy finishes.

### Vercel (`deployment_status`)

```yaml
on: deployment_status
jobs:
  smokejumper:
    if: github.event.deployment_status.state == 'success'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.deployment.sha }}
      - run: npm ci
      - uses: abhijitbansal/smokejumper/action@v0.7.0
        with:
          base-url: ${{ github.event.deployment_status.target_url }}
          mode: all
```

Pass the URL through `with:`; it never goes into a `run:` script. A `deployment_status` event has no pull request base ref and no pull request number, so use `mode: all` (with the scope `changed` the action warns and runs every spec) and expect no comment: the comment step runs only on `pull_request` events. The run directory is still uploaded.

## Inputs

| Input | Required | Default | What it does |
| --- | --- | --- | --- |
| `base-url` | yes | | URL of the app to test. It must answer 2xx or 3xx within `wait-timeout`. |
| `start-command` | no | | Shell command that starts the app, such as `npm start`. The action runs it in `working-directory`, in the background, before it waits for `base-url`, and stops it and its child processes after the run (its output goes to a file that the wait step prints when `base-url` never answers). Empty: nothing is started, so test a server you started yourself or a preview deploy. |
| `base-ref` | no | `${{ github.base_ref }}` | Branch to diff against, without `origin/`. A ref that already starts with `origin/`, or a full 40 or 64 digit commit SHA, is used as given (a short hex word is taken as a branch name). Used when the scope is `changed`. |
| `mode` | no | `''` | Empty: `ci.scope` of the config decides (`changed` by default). `changed` runs only the specs the diff touches and `all` runs every spec, whatever the config says. Any other value fails with exit 2. When `base-ref` is empty (an event other than `pull_request`), the scope `changed` runs every spec and the job warns. You need it only to differ from the config. |
| `api-key` | no | | Model API key, passed to smokejumper as `SMOKEJUMPER_API_KEY`. It is used only when `ci.ai` is `on` (or `judge` is `true`). Without a key, as on a pull request from a fork, the run says that no model was called and does not fail for the flows that need one. |
| `judge` | no | `''` | Empty: `ci.ai` of the config decides whether a model is called, the judge included. `'true'` turns AI on for this run; `'false'` skips the advisory judge. The judge never fails the job. You need neither value when the config says what you want. |
| `headers` | no | | HTTP headers for a protected preview, one `Name: value` per line, built from a repository secret. The wait for `base-url` sends them, and so does smokejumper (through the `SMOKEJUMPER_HEADERS` variable, never an argument) on every request to the app's own origin and to no other origin, except that an app redirect to another origin carries them to that origin and to every later hop of the same redirect chain. A name is letters, digits, `-` and `_`; a bad line exits 2 and names its line number, not its text. See [docs/action.md](../docs/action.md#protected-previews). |
| `github-token` | no | `${{ github.token }}` | Token for the comment. It needs `pull-requests: write`. Pass `''` to post no comment. |
| `specs-dir` | no | `smokejumper/specs` | The config's `specsDir`, relative to `working-directory`; part of the cache key. |
| `runs-dir` | no | `.smokejumper/runs` | The config's `runsDir`, relative to `working-directory`; the run step reads `latest.txt` there and only the run this job wrote (`<runs-dir>/<run-id>`, see the `run-id` output) is uploaded as the artifact, never the whole folder. |
| `working-directory` | no | `.` | Directory that holds `smokejumper.config.yaml` (or `.yml`). |
| `wait-timeout` | no | `'300'` | Seconds to wait for `base-url`. |
| `upload-traces` | no | `'false'` | `'true'` also uploads the Playwright traces. A trace holds every request and response of the page, cookies and authorization headers included, so the default leaves the `traces/` folder out. Any other value fails with exit 2. |
| `retention-days` | no | `'7'` | Days the artifact is kept, a whole number from 1 to 90. Any other value fails with exit 2. |

## Outputs

| Output | What it holds |
| --- | --- |
| `exit-code` | smokejumper's exit code (0, 1, 2 or 3, see below). Empty when the run step never ran. |
| `run-id` | Id of the run directory this job wrote, relative to `runs-dir`: `<id>` (on a runner the id carries the runner's name, `20261219-221500-runner-7-a1b2`; `runIdHost: false` leaves it out), or `<name>/<id>` when the job names its run (`SMOKEJUMPER_RUN_ID`, for example `pr-${{ github.event.number }}`; a branch name with `/` or capitals breaks the name rule and exits 2). The artifact is `smokejumper-<run-id>`, with `/` written as `-`; read it from `artifact-name`. Empty when it wrote none. |
| `artifact-name` | Name of the artifact this job uploaded: `smokejumper-<run-id>` with `/` written as `-` (`smokejumper-pr-42-<id>` for the run `pr-42/<id>`). GitHub expressions have no replace function, so a later job that downloads the artifact (`actions/download-artifact`) takes the name from this output, not from `run-id`. Empty when no run directory was written. |
| `report` | Path of the `report.json` this job wrote. Empty when it wrote none. |

Read them in a later step with `steps.<id>.outputs.<name>`, giving the action step an `id`. The job still fails on a non-zero exit code; use `if: always()` on a later step to read the outputs after a failure.

## What it runs

1. Checks the inputs. A bad value exits 2 and names the accepted values.
2. Restores `.smokejumper/cache` with `actions/cache/restore`. The key is the runner OS plus a hash of `smokejumper/specs/**` and any committed `.smokejumper/cache/**`.
3. With `start-command`, starts the app in the background (its own process group, output to a file in the runner's temp folder).
4. Restores `~/.cache/ms-playwright` (key: runner OS, runner CPU architecture and the Playwright version, 1.64.1), installs Chromium with `npx playwright@1.64.1 install chromium` (the exact version, so a project with no `playwright` of its own gets the browser the CLI needs), and saves the browser cache when the key was new.
5. Waits for `base-url` to answer 2xx or 3xx, sending the `headers` input when it is set. If it never answers and `start-command` was used, the last 50 lines of the app's output are printed.
6. First checks `npx --no-install smokejumper --version`; if smokejumper is not a dependency of the project it prints an error that names the missing install and records exit code 2 (a setup error, not "gating findings"). Then runs `npx --no-install smokejumper run --ci --base-url <base-url> --json`, which takes the checks, the scope and the AI setting from the [`ci` block](../docs/config.md#ci). Only an input that is set adds a flag: `--scope <mode>`, `--base <ref>` when `base-ref` is not the base branch of the pull request, `--ai on` or `--no-judge` for `judge`. The step records the exit code instead of failing.
7. With `start-command`, stops the app (even after a failing run).
8. Saves the cache with `actions/cache/save` when the key is new, even after a failing run.
9. Uploads `.smokejumper/runs/<run-id>/` (`<id>`, or `<name>/<id>` for a named run; report.json, report.html, screenshots, request logs, and the traces when `upload-traces` is `'true'`) as the artifact `smokejumper-<run-id>` (`/` written as `-`), kept for `retention-days`. A job whose run wrote no run directory uploads nothing.
10. On `pull_request` events, runs `npx --no-install smokejumper comment` to create or update the one smokejumper comment.
11. Exits with the saved code.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Pass. |
| 1 | Gating findings: new findings from code checks or failed flows, or a page that did not load or was redirected to a login page or another origin, on specs that are not drafts. |
| 2 | Config or infrastructure error: a bad input, an unreachable `base-url`, an invalid spec or config, a missing browser. |
| 3 | The run did not complete and nothing gates: the model or time budget ran out, a check threw on a page, or a flow of an approved spec had no model or cached action to run it with. |

The job fails on any code other than 0.

## Notes

- The runner must be able to reach `base-url`. A preview behind deployment protection (Vercel Authentication, a Netlify password) answers 401 or redirects to a login page, so pass the bypass header in `headers` (see [docs/action.md](../docs/action.md#protected-previews)), allow the runner through, or test a server started in the job.
- Install your dependencies before this step. The action runs `npx --no-install smokejumper` from `working-directory`, so it resolves to your project's install; `--no-install` makes a missing smokejumper a failure instead of a download of whatever package carries that name. The browser is installed with `npx playwright@1.64.1`, the version the CLI depends on: a project that already has that playwright uses its copy, and any other (a pnpm or Yarn project that links no playwright binary) gets the package downloaded by that exact version.
- The Chromium install does not pass `--with-deps` (it would reinstall the system packages on every run, cached browser or not), so Chromium's system libraries must already be on the runner. A runner image that lacks them needs `sudo npx playwright@1.64.1 install-deps chromium` before this step. The `ubuntu-latest` image has them.
- `fetch-depth: 0` gives the run the base branch. With a shallow clone the impact map cannot diff, so every spec runs.
- What a run left out (specs, checks, AI) is one line in the comment, in `summary.md` and in the report, so that a green job is not read as a full run.
- Committing `.smokejumper/cache` keeps replays deterministic and reviewable. The cache key covers the committed files, so a restored CI copy never replaces newer committed entries. A key that already exists is not saved again, so commit the cache files a run heals.
- On a pull request from a fork the token is read-only. The comment step then fails without failing the job; the exit code still decides the result.
- Traces record the test session's requests and page state, cookies included, so they are not uploaded unless you set `upload-traces: 'true'`. Use a test account either way, and keep `retention-days` short.
- The `actions/cache` and `actions/upload-artifact` steps in `action.yml` are pinned to full commit SHAs (each line names its tag in a comment), so a moved tag cannot change what runs in your job.
