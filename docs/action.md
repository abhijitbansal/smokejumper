# GitHub Action

> [!NOTE]
> This page is about `abhijitbansal/smokejumper/action@v0.9.0` and later. A project that has Smokejumper in its dependencies needs 0.9.0 or newer there too. [An app with a login](#an-app-with-a-login) needs 0.10.0 of both: an older Action uploads a signed-in run of a public repository as well. What has and has not been shown on a GitHub runner is listed at the top of [action/README.md](../action/README.md).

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
      - uses: abhijitbansal/smokejumper/action@v0.10.0
```

- A project with an approved spec runs the specs that the pull request affects. One without is crawled. `ci.test` sets `specs`, `crawl` or `both`.
- `fetch-depth: 0` gives the diff its base branch. With a shallow clone git cannot compare, so every spec runs.
- Install your dependencies and build before the Action. It uses the Smokejumper of your project: the nearest `node_modules/.bin/smokejumper` from `working-directory` up to the workspace, else one on the `PATH`; the log names it. Yarn Plug'n'Play makes no `node_modules`: set `nodeLinker: node-modules`. When a `package.json` lists it and it is not installed, the job ends with exit code 2 and says so.
- In a monorepo, set `working-directory` to the folder that holds `smokejumper.config.yaml`; the workflow file itself must be in the repository root's `.github/workflows/`.
- The app runs as the same user as the job. Smokejumper gives it neither the model key nor the token, but code that runs as that user can look further than its own variables. What protects your secrets is that GitHub gives a pull request from a fork none.
- Pin the Action to a release tag of this repository, or to a commit SHA.
- Two jobs of one pull request share the one comment. Give all but one of them `github-token: ''`; their results are on the pages of the jobs.

## A plain HTML site

`npx --yes smokejumper@0.10.0 init --ci` writes both files here too, with the starter files of [`init`](cli.md#init), and adds nothing to install.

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
      - uses: abhijitbansal/smokejumper/action@v0.10.0
```

The same works for a site that a build writes into a folder: build it in a step before, and name the folder in `ci.app.serve`.

## An app with a login

Smokejumper signs in with a script of yours, then checks the pages behind the login. The email and the password are GitHub secrets. Use a test account with invented data: the report and the comment quote texts of its pages, and the screenshots show them.

```yaml
# smokejumper.config.yaml
baseURL: http://localhost:3000
auth:
  user:
    storageState: .auth/user.json # written by the job, never committed
    setup: smokejumper/auth.setup.mjs
    env: [SMOKEJUMPER_USER_EMAIL, SMOKEJUMPER_USER_PASSWORD] # names, never values
crawl:
  auth: user # a crawl opens every page signed in
ci:
  gate: false # report only: look at the first results, then remove this line
  app:
    start: npm start
```

```js
// smokejumper/auth.setup.mjs
export default async function setup({ page, baseURL }) {
  await page.goto(`${baseURL}/login`);
  await page.getByLabel('Email').fill(process.env.SMOKEJUMPER_USER_EMAIL);
  await page.getByLabel('Password').fill(process.env.SMOKEJUMPER_USER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}
```

```yaml
      - uses: abhijitbansal/smokejumper/action@v0.10.0
        env:
          SMOKEJUMPER_USER_EMAIL: ${{ secrets.SMOKEJUMPER_USER_EMAIL }}
          SMOKEJUMPER_USER_PASSWORD: ${{ secrets.SMOKEJUMPER_USER_PASSWORD }}
```

Create the two secrets in your own terminal. Each command asks for its value:

```sh
gh secret set SMOKEJUMPER_USER_EMAIL
gh secret set SMOKEJUMPER_USER_PASSWORD
```

To set it up:

1. `npx smokejumper init --ci` writes the script `smokejumper/auth.setup.ts` (or `.mts`) and, in a new config, the `auth` entry that names it. A new workflow gets the `env:` lines. For a config that you have already, copy the entry above and give it the name of your script; for a workflow that you have already, `init --ci` prints the lines to add once the config uses the sign-in. Change the script to match your sign-in page.
2. Set `crawl.auth: user`, write `auth: user` in each spec of a page behind the login, or do both. A spec does not take its sign-in from `crawl.auth`. A signed-in crawl sees what a signed-in person sees: when your app sends a member away from its public pages, check those with specs that have no `auth`, and set `ci.test: both`.
3. Try it on your computer: set the two variables in your terminal, delete `.auth/user.json` if it is there, and run `npx smokejumper ci`. Look in the report for a page behind the login: a saved sign-in that the app no longer knows, or a script that ends before the app has signed in, can leave you with the public pages only.
4. In the workflow, remove the `# ` in front of the `env:` lines. `init --ci` writes them switched on when the config uses the sign-in already.

The account has to exist in the app that the job tests. An app that the job starts gets the same variables, so its start or seed script can create the account from them.

- **Pass a secret, never the value itself** and never a variable of `vars`. GitHub prints the `env:` of the step in the log and masks only what is a secret. It also gives the `env:` to every step inside the Action, such as the install of Chromium; on the step and not on the job, your own install and build do not see it.
- **Smokejumper masks the values** in the report, the saved page text, the logs and the comment, when they have 8 characters or more. Give the test account a longer password. An email is also masked in lower case and in capitals. Screenshots are not masked.
- **The email is masked too,** so a step of a flow that holds it is not kept in the action cache and needs a model in each run. Let the flow use another name of the button, or write an address that is no secret into the script and leave it out of `env` ([config.md](config.md#auth-sign-in-states)).
- **Several users:** one entry of `auth` for each, with its own state file, script and variables. Each spec names its own, such as `auth: admin`; the crawl uses the one of `crawl.auth`.
- **A variable that is not set,** or a secret that does not exist, ends the job with exit 2, also with `ci.gate: false`. The message names the sign-in and the variable. That is before the browser starts. Only a crawl without `crawl.auth` signs in only when it reaches a page whose spec has `auth`, and stops there. GitHub takes no secret with a name that starts with `GITHUB_`. So does a script that fails: `sign-in "user" failed in smokejumper/auth.setup.mjs: ...`.
- **Single sign-on, multi-factor sign-in and one-time codes** do not work in CI. Use a test account with a password, or a sign-in route of your app that exists only in test. A saved session in a secret is no way out: it expires, and whoever gets it is signed in.

### Forks and Dependabot

GitHub gives the pull request of a fork no secrets, and one by Dependabot none of the secrets of Actions. Then the job leaves the sign-in out and checks the rest:

- A crawl goes on signed out and checks the pages that anyone can open. When the start page leads to the login page, that page is checked and is no finding.
- Specs with that `auth` do not run, and a crawl does not visit their pages.
- The report, the page of the job and the comment (where there is one) say so: `signed-in pages were not checked, because GitHub gives this pull request no secrets` for a crawl, and how many specs did not run for the specs.
- When nothing is left to check, the job ends with exit 2. With `ci.scope: changed` it passes when every spec that the change affects needs the sign-in, and says that nothing was tested.

To check the pull requests of Dependabot signed in, give it secrets of its own: `gh secret set SMOKEJUMPER_USER_PASSWORD --app dependabot`, one command for each variable. All this needs the `env` line in the config; without it Smokejumper does not know what the script lacks, and the job fails.

### The uploaded run

The screenshots and the page text of a signed-in run show the account, and in a public repository other GitHub users can download an artifact. So a run that used a sign-in of `auth` is not uploaded, unless the repository is private or you set the input `upload-signed-in: 'true'`. The log says so; the page of the job and the comment are written all the same. In a public repository everyone can read those two, and a finding in them can quote a page behind the login, such as the name of the account or an order.

- In an internal repository, which counts as private, everyone in the enterprise can download the run.
- The Action reads whether the repository is private from the event of the job. That of a scheduled job may not say it: then the run is held back.
- A runner that keeps its files may hold an old `.auth/user.json`. When it holds nothing for the address of the app, the job ends with exit 2 and asks you to delete it.
- Artifacts that are there when you make a private repository public can be downloaded too. Delete them first.
- A login that a flow does by itself, with no `auth` in the config, is not known as a sign-in, and its run is uploaded. So is a run that only sends `http.headers` or basic auth: that opens a preview, not an account.
- With `ci.test: both` each of the two runs is decided by itself.
- A `cache.dir` that holds the runs or a saved sign-in ends the job with exit 2: pull requests from forks can read the cache of the default branch.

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
      - uses: abhijitbansal/smokejumper/action@v0.10.0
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
      - uses: abhijitbansal/smokejumper/action@v0.10.0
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
      - uses: abhijitbansal/smokejumper/action@v0.10.0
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
      - uses: abhijitbansal/smokejumper/action@v0.10.0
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

## Runners

| Runner | State |
| --- | --- |
| `ubuntu-latest` | Tested: CI of this repository runs the Action on it. |
| Other Ubuntu runners of GitHub, ARM too | Should work, not tested. |
| Self-hosted Linux, jobs with `container:`, slim images | Not tested. They need the system libraries of Chromium first: `npx playwright@1.64.1 install-deps chromium` as root (Debian and Ubuntu), or an image that has them, such as the Docker image of Playwright. |
| macOS and Windows | Not tested and not recommended: they cost more, and the browser cache of the Action is for Linux. |

Without the libraries, the job ends with exit 2 and names that command. Smokejumper does not install system packages itself. A self-hosted runner keeps its folders between two jobs: a run folder or a saved sign-in of an earlier job can still be there, so let the checkout clean them (`actions/checkout` does, unless you set `clean: false`).

## Results

- The run this job wrote (`report.json`, `report.html`, screenshots, request logs) is uploaded as the artifact `smokejumper-<run-id>` (`<id>`, or `<name>/<id>` for a named run, with `/` written as `-`; the `artifact-name` output has it), even when the run fails, and kept for `retention-days` (default 7). With `ci.test: both` the one artifact holds both runs. Earlier runs are never uploaded. A run that used a sign-in of the config (`auth`) shows the account on its screenshots, so it is uploaded only from a private repository or with `upload-signed-in: 'true'`; the page of the job and the comment are written all the same ([the uploaded run](#the-uploaded-run)). On a runner the run id carries the runner's name (`20261219-221500-runner-7-a1b2`; `runIdHost: false` in the config leaves it out). Traces hold cookies and authorization headers, so they are left out unless you set `upload-traces: 'true'`.
- To post the comment from a workflow of your own, run `npx smokejumper comment --report <report.json>`, and give `--report` a second time for the crawl of the same job ([cli.md](cli.md#comment)).
- The page of the job shows the same summary as the comment, on every event. With `both`, each has a part for the specs and one for the crawl.
- On `pull_request` events the comment step creates or updates one comment, found by the marker `<!-- smokejumper:report -->` at the start of a comment the job's own token wrote (a comment that quotes the marker is ignored). On a pull request from a fork the token is read-only: the comment step fails without failing the job, and the summary on the page of the job is the readable result.
- The job's result is the exit code of `smokejumper ci`: 0 passes; 1, 2 and 3 fail with an annotation that says which. With `ci.gate: false` a job with findings passes, every report says that it does not count, and the output `verdict` holds what the job would have ended with. A broken setup (exit 2) and a run that checked no page fail the job all the same, so that a job that tests nothing is never green.
