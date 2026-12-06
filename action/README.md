# smokejumper GitHub Action

A composite action that runs `smokejumper run` against your app on a pull request, uploads the run directory, upserts one pull request comment (findings table plus links), and fails the job when smokejumper fails.

## Usage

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
          fetch-depth: 0 # --changed diffs against origin/<base-ref>
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci # installs smokejumper from your devDependencies
      - run: npm run build && (npm start &) # or skip this and test a preview deploy
      - uses: abhijitbansal/smokejumper/action@<release tag or commit SHA>
        with:
          base-url: http://localhost:3000
          api-key: ${{ secrets.SMOKEJUMPER_API_KEY }} # optional
```

For a preview deploy (Vercel, Netlify), pass its URL as `base-url`. The action polls it every 5 seconds for up to `wait-timeout` seconds, so the job can start before the deploy finishes.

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
      - uses: abhijitbansal/smokejumper/action@<release tag or commit SHA>
        with:
          base-url: ${{ github.event.deployment_status.target_url }}
          mode: all
```

Pass the URL through `with:`; it never goes into a `run:` script. A `deployment_status` event has no pull request base ref and no pull request number, so use `mode: all` (with the default `changed` the action warns and runs every spec) and expect no comment: the comment step runs only on `pull_request` events. The run directory is still uploaded.

## Inputs

| Input | Required | Default | What it does |
| --- | --- | --- | --- |
| `base-url` | yes | | URL of the app to test. It must answer 2xx or 3xx within `wait-timeout`. |
| `base-ref` | no | `${{ github.base_ref }}` | Branch to diff against, without `origin/`. Used when `mode` is `changed`. |
| `mode` | no | `changed` | `changed` runs only the specs the diff touches; `all` runs every spec. Any other value fails with exit 2. When `base-ref` is empty (an event other than `pull_request`), `changed` runs every spec and prints a warning. |
| `api-key` | no | | Model API key, passed to smokejumper as `SMOKEJUMPER_API_KEY`. Without one, flows replay from the cache and the plain-step rules, and the judge is skipped. |
| `judge` | no | `'false'` | `'true'` runs the advisory judge. It needs `api-key` and never fails the job. |
| `github-token` | no | `${{ github.token }}` | Token for the comment. It needs `pull-requests: write`. |
| `specs-dir` | no | `smokejumper/specs` | The config's `specsDir`, relative to `working-directory`; part of the cache key. |
| `runs-dir` | no | `.smokejumper/runs` | The config's `runsDir`, relative to `working-directory`; the run step reads `latest.txt` there and the whole folder is uploaded as the artifact. |
| `working-directory` | no | `.` | Directory that holds `smokejumper.config.ts` (or `.mts`). |
| `wait-timeout` | no | `'300'` | Seconds to wait for `base-url`. |

## What it runs

1. Checks the inputs. A bad value exits 2 and names the accepted values.
2. Restores `.smokejumper/cache` with `actions/cache/restore`. The key is the runner OS plus a hash of `smokejumper/specs/**` and any committed `.smokejumper/cache/**`.
3. Installs Chromium: `npx playwright install --with-deps chromium`.
4. Waits for `base-url` to answer 2xx or 3xx.
5. Runs `npx smokejumper run --base-url <base-url> --json`, plus `--changed --base origin/<base-ref>` when `mode` is `changed`, and `--no-judge` unless `judge` is `'true'`. The step records the exit code instead of failing.
6. Saves the cache with `actions/cache/save` when the key is new, even after a failing run.
7. Uploads `.smokejumper/runs/` (report.json, report.html, screenshots, traces, request logs) as the artifact `smokejumper-<run id>`.
8. On `pull_request` events, runs `npx smokejumper comment` to create or update the one smokejumper comment.
9. Exits with the saved code.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Pass. |
| 1 | Gating findings: new findings from code checks or failed flows, on specs that are not drafts. |
| 2 | Config or infrastructure error: a bad input, an unreachable `base-url`, an invalid spec or config, a missing browser. |
| 3 | The run did not complete: the model or time budget ran out, or a check threw on a page. |

The job fails on any code other than 0.

## Notes

- The runner must be able to reach `base-url`. A preview behind deployment protection (Vercel Authentication, a Netlify password) answers 401 or redirects to a login page, so allow the runner through or test a server started in the job.
- Install your dependencies before this step. The action runs `npx smokejumper` and `npx playwright` from `working-directory`, so both resolve to your project's install; without one, npx downloads the latest release. With pnpm or Yarn, which link only direct dependencies' binaries, add `playwright` to your devDependencies at the version smokejumper depends on, so the installed Chromium matches.
- `fetch-depth: 0` gives `--changed` the base branch. With a shallow clone the impact map cannot diff, so every spec runs.
- Committing `.smokejumper/cache` keeps replays deterministic and reviewable. The cache key covers the committed files, so a restored CI copy never replaces newer committed entries. A key that already exists is not saved again, so commit the cache files a run heals.
- On a pull request from a fork the token is read-only. The comment step then fails without failing the job; the exit code still decides the result.
- Traces record the test session's requests and page state, cookies included. Use a test account.
