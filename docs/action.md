# GitHub Action

> [!NOTE]
> **Status: unreleased.** The Action has never run on a real GitHub runner, so no workflow should depend on it yet, and `smokejumper init` does not write a workflow. CI support is planned for a later release (D196). This page is the design reference for that work. A release tag, `v0.1.0` or any later one, holds the `action/` folder untested until the Action ships, so no release tag may be referenced as a GitHub action. The examples use `action@<release-tag>`: the first tested Action will ship under a later tag, and that tag is the one to put there.

The composite action in [action/](../action/README.md) runs the CLI on a pull request: it checks its inputs, restores the action cache, installs Chromium, waits for your app, runs the specs, saves the cache, uploads the run directory as an artifact, upserts one pull request comment, and exits with the CLI's exit code. [action/README.md](../action/README.md) is the reference for its inputs, its steps and its exit codes; this page adds a complete workflow and notes on preview URLs.

The run step calls `npx --no-install smokejumper run --base-url ... --json`, adds `--no-judge` unless the `judge` input is `'true'`, and in `changed` mode (the default) adds `--changed --base origin/<base-ref>`. All of these flags exist: a pull request runs only the specs the diff touches, and the comment step posts `npx --no-install smokejumper comment --report <report.json>`.

> [!WARNING]
> Never run this action on `pull_request_target` with code from a fork. That event runs in the base repository with its secrets and a write-capable `GITHUB_TOKEN`; checking out and building the fork's code there (and running its `npm` scripts or sign-in script, or Smokejumper with its `smokejumper.config.yaml`, which picks the address that is opened, the headers and the variables that are read) hands both to whoever opened the pull request. Use the `pull_request` event: a fork's run then gets a read-only token and no secrets, and the comment step fails without failing the job.

## A complete workflow

A workflow like this one is the design for CI (`init` does not write it). This version starts a production build in the job and tests it:

```yaml
name: smokejumper

on:
  pull_request: {}

permissions:
  contents: read
  pull-requests: write # the PR comment

jobs:
  smokejumper:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # the impact map diffs against the base branch
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci # installs the CLI from your devDependencies
      - run: npm run build
      - uses: abhijitbansal/smokejumper/action@<release-tag>
        with:
          base-url: http://localhost:3000
          start-command: npm start # the action starts the app, waits for it and stops it
          mode: changed # or all
          api-key: ${{ secrets.SMOKEJUMPER_API_KEY }} # optional
```

- `fetch-depth: 0` gives the impact map the base branch. With a shallow clone git cannot diff, so every spec runs.
- `start-command` is run in `working-directory`, in the background, before the action waits for `base-url`, and stopped (with its child processes) after the run, even a failing one. Its output goes to a file and is printed, last 50 lines, only when `base-url` never answers. Leave it out when you start the app in an earlier step or test a preview deploy.
- The design references `abhijitbansal/smokejumper/action@<release-tag>`: a release tag of this repository, or a commit SHA. No tag carries a tested Action yet, so no release tag may be referenced until the Action ships.
- Install your dependencies before the action. It runs `npx --no-install smokejumper` from `working-directory`, so it resolves to your project's install; a CLI that is not installed is never downloaded: the run step checks `npx --no-install smokejumper --version` first, prints an error that names the missing install (`npm i -D smokejumper`) and ends the job with exit code 2. Chromium is installed with `npx playwright@1.64.1 install chromium`, the version the CLI uses, so a pnpm or Yarn project needs no `playwright` of its own. The browser folder `~/.cache/ms-playwright` is cached under a key made of the runner OS, the runner CPU architecture and that version. The install passes no `--with-deps`, so Chromium's system libraries must already be on the runner (see [action/README.md](../action/README.md#notes)).
- The action's outputs are `exit-code`, `run-id`, `artifact-name` and `report`; give the step an `id` to read them in a later step.
- `base-ref` is a branch name (`main`) in the usual case and the action diffs against `origin/<base-ref>`. A value that already starts with `origin/`, or a full commit SHA, is used as given.
- In a monorepo, set `working-directory` to the folder that holds `smokejumper.config.yaml`; the workflow file itself must live in the repository root's `.github/workflows/`.
- Set `runs-dir` and `specs-dir` when the config's `runsDir` or `specsDir` differ from the defaults: `runs-dir` is where the run step reads `latest.txt` and what the artifact upload collects, `specs-dir` is part of the cache key. The cache folder is still `.smokejumper/cache` under `working-directory`.
- `api-key` becomes `SMOKEJUMPER_API_KEY` for the run step only. It is read from `model.apiKeyEnv` (default `SMOKEJUMPER_API_KEY`); without it flows replay from the committed action cache and the judge is skipped.

## Testing a preview deploy

Pass the preview's URL as `base-url` instead of starting a server, and drop the build and start steps. The action polls the URL every 5 seconds until it answers 2xx or 3xx, for at most `wait-timeout` seconds (default 300), so the job can start before the deploy finishes. Chromium is installed before the wait, so the install overlaps the deploy.

```yaml
      - uses: abhijitbansal/smokejumper/action@<release-tag>
        with:
          base-url: https://deploy-preview-${{ github.event.pull_request.number }}--my-site.netlify.app
          wait-timeout: '600'
```

### Vercel: the `deployment_status` event

Vercel reports a finished preview as a GitHub `deployment_status` event. Start the workflow on it and read the URL from the event:

```yaml
on: deployment_status

jobs:
  smokejumper:
    if: github.event.deployment_status.state == 'success'
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.deployment.sha }}
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - uses: abhijitbansal/smokejumper/action@<release-tag>
        with:
          base-url: ${{ github.event.deployment_status.target_url }}
          mode: all
```

Pass the URL through `with:` as shown: the action hands it to its scripts as an environment variable, and it must never be written into a `run:` script.

A `deployment_status` event carries no pull request base ref and no pull request number. So `github.base_ref` is empty: use `mode: all` as above, or leave the default `changed` and the action prints a warning and runs every spec. The comment step runs only on `pull_request` events, so it is skipped here; the run directory is still uploaded and the exit code still fails the job. To get a comment and changed-only runs, run on `pull_request` and pass the preview URL your host gives a pull request (the Netlify pattern below).

The example above uses Netlify's deploy-preview URL pattern; use the pattern your host gives a pull request's preview.

- The runner must be able to reach the URL. A preview behind deployment protection (Vercel Authentication, a Netlify password) answers 401, which the wait never accepts, or redirects to a login page, which then is what gets tested. Send the bypass header (see [Protected previews](#protected-previews)), allow the runner through, or test a server started in the job.
- `base-url` overrides the config's `baseURL` for the run, so the config needs no preview URL for the action. To record a baseline against a preview, pass the same URL to `npx smokejumper baseline --base-url <preview URL>` (add `--dev-server` for a development server).
- A URL that never answers 2xx or 3xx within `wait-timeout` fails the job with exit 2 and names the last status.

## Protected previews

A preview behind Vercel's Deployment Protection answers 401 until a request carries the project's Protection Bypass for Automation secret in the `x-vercel-protection-bypass` header. Create the secret in the Vercel project's settings, store it as the repository secret `VERCEL_AUTOMATION_BYPASS_SECRET`, and pass it in the `headers` input:

```yaml
      - uses: abhijitbansal/smokejumper/action@<release-tag>
        with:
          base-url: ${{ github.event.deployment_status.target_url }}
          mode: all
          headers: |
            x-vercel-protection-bypass: ${{ secrets.VERCEL_AUTOMATION_BYPASS_SECRET }}
```

`headers` takes one `Name: value` per line (blank lines are ignored, and so are Windows line endings). The wait step sends them to `base-url`; the run step hands them to the CLI in the `SMOKEJUMPER_HEADERS` variable, which adds them to the config's `http.headers` (the variable wins on the same name). The CLI sends them on every request it makes to the app's own origin (every page, same-origin redirect hop, script, image and fetch, the link probes and the reachability check) and to no other origin, so a third-party script never sees the secret. Any other header-based gate works the same way (for example a Cloudflare Access service token: `CF-Access-Client-Id` and `CF-Access-Client-Secret`, one line each). HTTP basic auth goes in the config's `http.credentials`; see [config.md](config.md#http).

- One exception: when the app itself answers any request (a page, an image, a fetch) with a redirect to another origin (an OAuth hop to an identity provider, say), Playwright does not route the redirected request and puts the headers back on it, so that origin receives them, and so does every origin the chain is redirected on to after it. The config's `http.credentials` (basic auth) are not affected: they are offered only to the app after it challenges. Pinned tests show it. Do not use a protection secret that matters to that provider's operator, and rotate it if it should not leave your hands.
- The values are secrets. They are written to no report, request log, junit file, summary or log line, and a bad line fails the step naming its line number only. A Playwright trace records the requests as sent, so a trace holds them: leave `upload-traces` at `'false'` (the default).
- An API on another host (`https://api.example.com` for a front end on a preview) is not given the headers. If it needs access of its own, that is a matter for the API (CORS, a token the page already sends); Smokejumper only watches it: list the origin in the config's [`apiOrigins`](config.md#apiorigins) so a failing fetch or XHR there gates like a same-origin one.

## Results

- The run directory this job wrote (`report.json`, `report.html`, screenshots, request logs) is uploaded as the artifact `smokejumper-<run-id>` (`<id>`, or `<name>/<id>` for a named run, with `/` written as `-`; the `artifact-name` output has it), even when the run fails, and kept for `retention-days` (default 7). Earlier runs in `runs-dir` are never uploaded. On a runner the run id carries the runner's name (`20261219-221500-runner-7-a1b2`; `runIdHost: false` in the config leaves it out). Traces hold cookies and authorization headers, so they are left out unless you set `upload-traces: 'true'`.
- On `pull_request` events the comment step creates or updates one comment, found by the marker `<!-- smokejumper:report -->` at the start of a comment the job's own token wrote (a comment that quotes the marker is ignored). On a pull request from a fork the token is read-only: the comment step fails without failing the job.
- The job's result is the CLI's exit code: 0 passes; 1, 2 and 3 fail with an annotation that says which.
