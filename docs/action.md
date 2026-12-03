# GitHub Action

The composite action in [action/](../action/README.md) runs the CLI on a pull request: it checks its inputs, restores the action cache, installs Chromium, waits for your app, runs the specs, saves the cache, uploads the run directory as an artifact, upserts one pull request comment, and exits with the CLI's exit code. [action/README.md](../action/README.md) is the reference for its inputs, its steps and its exit codes; this page adds a complete workflow and notes on preview URLs.

## Status on this branch

The action's run step calls `npx smokejumper run` with `--base-url` and `--json`, adds `--no-judge` unless the `judge` input is `'true'`, and in `changed` mode (the default) adds `--changed` and `--base origin/<base-ref>`. `run` on this branch accepts `--base-url` and `--json` but not the other three, which land with changed-only runs and the AI layer, so the step exits 2 until they do, and the job fails with a config or infrastructure error. The command the comment step calls (`npx smokejumper comment --report <report.json>`) works today, but the step is skipped when the run wrote no report.

## A complete workflow

`npx smokejumper init` writes a workflow like this one to `.github/workflows/smokejumper.yml`. This version starts a production build in the job and tests it:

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
      - run: npm run build && (npm start &)
      - uses: abhijitbansal/smokejumper/action@<release tag or commit SHA>
        with:
          base-url: http://localhost:3000
          mode: changed # or all
          api-key: ${{ secrets.SMOKEJUMPER_API_KEY }} # optional
```

- `fetch-depth: 0` gives the impact map the base branch. With a shallow clone git cannot diff, so every spec runs.
- The workflow `init` writes uses `smokejumper/action@v1`, the planned release reference, which does not resolve yet. Until it does, use the action from this repository (`abhijitbansal/smokejumper`) with a release tag or a commit SHA, as above.
- Install your dependencies before the action. It runs `npx smokejumper` and `npx playwright` from `working-directory`, so both resolve to your project's install. With pnpm or Yarn, add `playwright` at the version the CLI uses (1.64.1) to your devDependencies, so the installed Chromium matches.
- In a monorepo, set `working-directory` to the folder that holds `smokejumper.config.ts`; the workflow file itself must live in the repository root's `.github/workflows/`.
- The action looks for runs in `.smokejumper/runs` and caches `.smokejumper/cache` under `working-directory`, whatever the config's `runsDir` and `cache.dir` say. With another `runsDir`, the comment still works from the JSON report the run printed, but the artifact upload finds no run directory.
- `api-key` becomes `SMOKEJUMPER_API_KEY` for the run step only. Nothing on this branch calls a model, so it has no effect yet.

## Testing a preview deploy

Pass the preview's URL as `base-url` instead of starting a server, and drop the build and start steps. The action polls the URL every 5 seconds until it answers 2xx or 3xx, for at most `wait-timeout` seconds (default 300), so the job can start before the deploy finishes. Chromium is installed before the wait, so the install overlaps the deploy.

```yaml
      - uses: abhijitbansal/smokejumper/action@<release tag or commit SHA>
        with:
          base-url: https://deploy-preview-${{ github.event.pull_request.number }}--my-site.netlify.app
          wait-timeout: '600'
```

The example uses Netlify's deploy-preview URL pattern; use the pattern your host gives a pull request's preview.

- The runner must be able to reach the URL. A preview behind deployment protection (Vercel Authentication, a Netlify password) answers 401, which the wait never accepts, or redirects to a login page, which then is what gets tested. Allow the runner through, or test a server started in the job.
- `base-url` overrides the config's `baseURL` for the run, so the config needs no preview URL for the action. `npx smokejumper baseline` has no `--base-url`: to record a baseline against a preview, set `PREVIEW_URL` (which the `init` config template reads) to its URL.
- A URL that never answers 2xx or 3xx within `wait-timeout` fails the job with exit 2 and names the last status.

## Results

- The run directory (`report.json`, `report.html`, screenshots, traces, request logs) is uploaded as the artifact `smokejumper-<run id>`, even when the run fails.
- On `pull_request` events the comment step creates or updates one comment, found by the marker `<!-- smokejumper:report -->`. On a pull request from a fork the token is read-only: the comment step fails without failing the job.
- The job's result is the CLI's exit code: 0 passes; 1, 2 and 3 fail with an annotation that says which.
