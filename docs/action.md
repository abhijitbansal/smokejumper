# GitHub Action

> [!NOTE]
> This page is about `abhijitbansal/smokejumper/action@v0.9.0` and later. A project that has Smokejumper in its dependencies needs 0.9.0 or newer there too. What has and has not been shown on a GitHub runner is listed at the top of [action/README.md](../action/README.md).

The Action runs [`smokejumper ci`](cli.md#ci) on a GitHub runner. What it tests, how your app starts, whether a finding fails the job and whether a model is called are in the [`ci` block](config.md#ci) of `smokejumper.config.yaml`, so the workflow is a few lines that stay the same. Around that command the Action finds or installs Smokejumper, installs Chromium, keeps the caches, uploads the run as an artifact, and creates or updates one pull request comment.

See what a job would do before you push: `npx smokejumper ci --print` shows each setting and where it comes from, and `npx smokejumper ci` does the same job on your computer.

> [!WARNING]
> Never run this action on `pull_request_target` with code from a fork. That event runs in the base repository with its secrets and a write-capable `GITHUB_TOKEN`; checking out and building the fork's code there (and running its `npm` scripts or sign-in script, or Smokejumper with its `smokejumper.config.yaml`, which picks the address that is opened, the headers and the variables that are read) hands both to whoever opened the pull request. Use the `pull_request` event: a fork's run then gets a read-only token and no secrets, and the comment step fails without failing the job.

## A Node.js app

`npx smokejumper init --ci` writes this workflow for your project, with the package manager and the build script read from it, and the actions pinned to commit SHAs ([cli.md](cli.md#init)). It marks what it could not tell. With `--on push` it writes one for a repository without pull requests: each push to the default branch is tested, the token may only read, and the results are on the page of the job.

```yaml
# smokejumper.config.yaml
baseURL: http://localhost:3000
ci:
  gate: false # report only: look at the first results, then remove this line
  app:
    start: npm start
```

```yaml
# .github/workflows/smokejumper.yml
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
          fetch-depth: 0 # the diff is taken against the base branch
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - run: npm run build
      - uses: abhijitbansal/smokejumper/action@v0.9.2
```

- A project with an approved spec runs the specs that the pull request affects. One without is crawled. `ci.test` sets `specs`, `crawl` or `both`.
- `fetch-depth: 0` gives the diff its base branch. With a shallow clone git cannot compare, so every spec runs.
- Install your dependencies and build before the Action. It uses the Smokejumper of your project: the nearest `node_modules/.bin/smokejumper` from `working-directory` up to the workspace, else one on the `PATH`; the log names it. Yarn Plug'n'Play makes no `node_modules`: set `nodeLinker: node-modules`. When a `package.json` lists it and it is not installed, the job ends with exit code 2 and says so.
- In a monorepo, set `working-directory` to the folder that holds `smokejumper.config.yaml`; the workflow file itself must be in the repository root's `.github/workflows/`.
- The app runs as the same user as the job. Smokejumper gives it neither the model key nor the token, but code that runs as that user can look further than its own variables. What protects your secrets is that GitHub gives a pull request from a fork none.
- Pin the Action to a release tag of this repository, or to a commit SHA.
- Two jobs of one pull request share the one comment. Give all but one of them `github-token: ''`; their results are on the pages of the jobs.

## A plain HTML site

`npx --yes smokejumper@0.9.2 init --ci` writes both files here too, with the starter files of [`init`](cli.md#init), and adds nothing to install.

A repository with no `package.json` needs no install and no build. The Action installs its own version of Smokejumper outside your files, and Smokejumper serves the folder the way GitHub Pages does:

```yaml
# smokejumper.config.yaml
baseURL: http://localhost:4173
ci:
  gate: false # report only: look at the first results, then remove this line
  app:
    serve: docs # the folder that holds index.html
```

```yaml
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - uses: abhijitbansal/smokejumper/action@v0.9.2
```

The same works for a site that a build writes into a folder: build it in a step before, and name the folder in `ci.app.serve`.

## AI, with any provider

AI is off in CI until the config turns it on. The key is a repository secret, and the config names the provider:

```yaml
# smokejumper.config.yaml
baseURL: http://localhost:3000
model:
  baseURL: https://openrouter.ai/api/v1 # any OpenAI-compatible endpoint; Anthropic's without this line
  name: your-model-id # as the provider writes it
budget:
  maxUsdPerRun: 0.25
ci:
  ai: on
```

```yaml
      - uses: abhijitbansal/smokejumper/action@v0.9.2
        with:
          api-key: ${{ secrets.SMOKEJUMPER_API_KEY }}
```

- One secret serves any provider: it is used as the model key also when `model.apiKeyEnv` names another variable. A variable of that name that the job sets wins. The key goes to `model.baseURL` only, and not into the app that the job starts.
- To use a provider's own name for the secret, pass it as `api-key: ${{ secrets.OPENAI_API_KEY }}`.
- The run stops asking the model when `budget.maxUsdPerRun` is used up. The comment shows the calls and their cost. A model whose price is not known counts as $3 and $15 per million input and output tokens; set `model.pricing` for the real ones ([ai.md](ai.md#budget-and-pricing)).
- A crawl calls no model: AI runs flows that no rule can take, and the advisory judge of a spec.
- With `ci.ai: on` and no key, the run says so and does not fail for the flows that need a model. A pull request from a fork gets no secret, and still gets the code checks and a result.

## Updating a workflow from 0.8 or earlier

Your workflow keeps working: its inputs win over the config. Update the package in the project to 0.9.0 or later in the same change, then check these:

- A project with no approved spec is crawled now, and the crawl can fail the job. `ci.gate: false` only reports.
- `start-command` runs in the folder of the config. Nothing else may answer at the address before it starts, and a command that ends with an error ends the job at once.
- The app that is started gets no `GITHUB_TOKEN`, no `GH_TOKEN`, no `SMOKEJUMPER_API_KEY` and not the variable that `model.apiKeyEnv` names. If the app needs the same key itself, give it a second variable with another name.
- `wait-timeout` takes 1 to 3600 seconds.

## Testing a preview deploy

Pass the preview's URL as `base-url`, and leave `ci.app` out of the config. The URL is asked until it answers 2xx or 3xx, for at most `ci.app.waitSeconds` (300, or the input `wait-timeout`), so the job can start before the deploy finishes. Chromium is installed before that, so the install overlaps the deploy.

```yaml
      - uses: abhijitbansal/smokejumper/action@v0.9.2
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
      - uses: abhijitbansal/smokejumper/action@v0.9.2
        with:
          base-url: ${{ github.event.deployment_status.target_url }}
          mode: all
```

Pass the URL through `with:` as shown: the action hands it to its scripts as an environment variable, and it must never be written into a `run:` script.

A `deployment_status` event carries no pull request base ref and no pull request number. So `github.base_ref` is empty: use `mode: all` as above (or `ci.scope: all`), else the run warns that it has no base and runs every spec. The comment step runs only on `pull_request` events, so it is skipped here; the run directory is still uploaded and the exit code still fails the job. To get a comment and changed-only runs, run on `pull_request` and pass the preview URL your host gives a pull request (the Netlify pattern below).

The example above uses Netlify's deploy-preview URL pattern; use the pattern your host gives a pull request's preview.

- The runner must be able to reach the URL. A preview behind deployment protection (Vercel Authentication, a Netlify password) answers 401, which the wait never accepts, or redirects to a login page, which then is what gets tested. Send the bypass header (see [Protected previews](#protected-previews)), allow the runner through, or test a server started in the job.
- `base-url` overrides the config's `baseURL` for the run, so the config needs no preview URL for the action. To record a baseline against a preview, pass the same URL to `npx smokejumper baseline --base-url <preview URL>` (add `--dev-server` for a development server).
- A URL that never answers 2xx or 3xx in that time fails the job with exit 2 and names the last status, also with `ci.gate: false`.

## Protected previews

A preview behind Vercel's Deployment Protection answers 401 until a request carries the project's Protection Bypass for Automation secret in the `x-vercel-protection-bypass` header. Create the secret in the Vercel project's settings, store it as the repository secret `VERCEL_AUTOMATION_BYPASS_SECRET`, and pass it in the `headers` input:

```yaml
      - uses: abhijitbansal/smokejumper/action@v0.9.2
        with:
          base-url: ${{ github.event.deployment_status.target_url }}
          mode: all
          headers: |
            x-vercel-protection-bypass: ${{ secrets.VERCEL_AUTOMATION_BYPASS_SECRET }}
```

`headers` takes one `Name: value` per line (blank lines are ignored, and so are Windows line endings). The run step hands them to the CLI in the `SMOKEJUMPER_HEADERS` variable, which adds them to the config's `http.headers` (the variable wins on the same name). The CLI sends them while it waits for the app and on every request it makes to the app's own origin (every page, same-origin redirect hop, script, image and fetch, the link probes and the reachability check) and to no other origin, so a third-party script never sees the secret. Any other header-based gate works the same way (for example a Cloudflare Access service token: `CF-Access-Client-Id` and `CF-Access-Client-Secret`, one line each). HTTP basic auth goes in the config's `http.credentials`; see [config.md](config.md#http).

- One exception: when the app itself answers any request (a page, an image, a fetch) with a redirect to another origin (an OAuth hop to an identity provider, say), Playwright does not route the redirected request and puts the headers back on it, so that origin receives them, and so does every origin the chain is redirected on to after it. The config's `http.credentials` (basic auth) are not affected: they are offered only to the app after it challenges. Pinned tests show it. Do not use a protection secret that matters to that provider's operator, and rotate it if it should not leave your hands.
- The values are secrets. They are written to no report, request log, junit file, summary or log line, and a bad line fails the step naming its line number only. A Playwright trace records the requests as sent, so a trace holds them: leave `upload-traces` at `'false'` (the default).
- An API on another host (`https://api.example.com` for a front end on a preview) is not given the headers. If it needs access of its own, that is a matter for the API (CORS, a token the page already sends); Smokejumper only watches it: list the origin in the config's [`apiOrigins`](config.md#apiorigins) so a failing fetch or XHR there gates like a same-origin one.

## Results

- The run this job wrote (`report.json`, `report.html`, screenshots, request logs) is uploaded as the artifact `smokejumper-<run-id>` (`<id>`, or `<name>/<id>` for a named run, with `/` written as `-`; the `artifact-name` output has it), even when the run fails, and kept for `retention-days` (default 7). With `ci.test: both` the one artifact holds both runs. Earlier runs are never uploaded. A run that used a sign-in of the config (`auth`) shows the account on its screenshots, so it is uploaded only from a private repository or with `upload-signed-in: 'true'`; the page of the job and the comment are written all the same. On a runner the run id carries the runner's name (`20261219-221500-runner-7-a1b2`; `runIdHost: false` in the config leaves it out). Traces hold cookies and authorization headers, so they are left out unless you set `upload-traces: 'true'`.
- To post the comment from a workflow of your own, run `npx smokejumper comment --report <report.json>`, and give `--report` a second time for the crawl of the same job ([cli.md](cli.md#comment)).
- The page of the job shows the same summary as the comment, on every event. With `both`, each has a part for the specs and one for the crawl.
- On `pull_request` events the comment step creates or updates one comment, found by the marker `<!-- smokejumper:report -->` at the start of a comment the job's own token wrote (a comment that quotes the marker is ignored). On a pull request from a fork the token is read-only: the comment step fails without failing the job, and the summary on the page of the job is the readable result.
- The job's result is the exit code of `smokejumper ci`: 0 passes; 1, 2 and 3 fail with an annotation that says which. With `ci.gate: false` a job with findings passes, every report says that it does not count, and the output `verdict` holds what the job would have ended with. A broken setup (exit 2) and a run that checked no page fail the job all the same, so that a job that tests nothing is never green.
