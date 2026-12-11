<!-- written by make-explainer build --md; rebuilt on every build, so edit the spec, not this file -->
# feat/v0.1: manual test checklist

What automated tests and the headless browser could not cover

## Confirm smokejumper v0.1 end to end

This branch builds smokejumper v0.1: a CLI (init, crawl, plan, impact, run, baseline, report, comment), seven code checks, page specs with suppressions, baseline mode, JSON, HTML, JUnit and PR Markdown reports, flows with a committed action cache, rules first and model healing, an advisory judge, the planner, draft specs for new routes, the diff-to-spec impact map, a GitHub Action (unreleased, not part of 0.1.0, D196), a Claude Code skill and plugin, docs and architecture diagrams.

Already verified by automation: typecheck; 1,081 unit and browser tests; `pnpm eval` on the buggy-shop fixture (recall 100% and 0 false positives in run and crawl modes); mutation score 78.9%; a crawl of three public practice sites. Also verified once by hand: a real model run on local Ollama (gemma4 and qwen3.6), where the judge caught the planted total bug; a non-interactive Claude Code run of the shipped skill; and make-diagram's own page check.

Not verified, and listed below: a hosted model provider, a real GitHub PR comment (deferred to the CI branch, D196), interactive Claude Code use, a fresh project from `init`, your own apps, and installing the packed tarball.

### Start here

- [ ] Install the workspace
  1. cd ~/projects/smokejumper, then npx -y pnpm@12.23.0 install --frozen-lockfile
  - You should see: Install finishes without errors (corepack cannot run pnpm 12, so npx is used).
- [ ] Build and run the full gate
  1. npx -y pnpm@12.23.0 typecheck && npx -y pnpm@12.23.0 test && npx -y pnpm@12.23.0 build
  - You should see: Typecheck is clean, every test passes (1,064 at hand-off), and packages/cli/dist/cli.js exists.
- [ ] Run the fixture eval
  1. npx -y pnpm@12.23.0 eval
  - You should see: Both modes show recall 100% and 0 false positives; run mode finds 7 of 7 bugs, crawl mode 6 of 6.

### End to end on the fixture

Uses the buggy-shop app with planted bugs and traps. Keep the server running for this group.

- [ ] Start the fixture app
  1. npx -y pnpm@12.23.0 fixture:build && npx -y pnpm@12.23.0 fixture:start
  2. Open http://localhost:3100 in a browser
  - You should see: Buggy Shop loads, and the header links every page.
- [ ] Run every spec against it
  1. cd fixtures/buggy-shop && node ../../packages/cli/dist/cli.js run
  - You should see: FAIL with exit 1: 7 findings, 6 gating, 1 suppressed (the expected 401 on /orders).
- [ ] Read the HTML report
  1. node ../../packages/cli/dist/cli.js report latest
  2. Open a finding's screenshot link
  3. Run npx playwright show-trace on one traces/*.zip from that run
  - You should see: The report opens in the browser, readable at phone and desktop width; screenshots show the defect; the trace viewer opens.
- [ ] Baseline, then a new bug fails
  1. node ../../packages/cli/dist/cli.js baseline
  2. node ../../packages/cli/dist/cli.js run (exit 0)
  3. Add <img src="/nope.png" alt="x"> to app/about/page.tsx, rebuild and restart the fixture, run again
  4. Revert the edit
  - You should see: After the baseline, run exits 0. With the new image, run exits 1 and only that finding is new.
- [ ] Changed-only run picks the right specs
  1. Edit one page, for example app/compare/page.tsx (a comment is enough), without committing
  2. node ../../packages/cli/dist/cli.js impact --base HEAD --json
  3. node ../../packages/cli/dist/cli.js run --changed --base HEAD
  4. Revert the edit
  - You should see: Impact lists only the compare spec, with the file as its reason; run tests only that route.
- [ ] Summary and JUnit files match the report
  1. Open summary.md and junit.xml in the latest run directory
  - You should see: summary.md starts with the smokejumper marker and says FAIL; junit.xml has a failure for each gating finding.

### Hosted model provider

The local Ollama path is verified (D136). These check a hosted OpenAI-compatible provider. They need SMOKEJUMPER_API_KEY and cost a few cents per run.

- [ ] Judge flags the shipping-total bug
  1. export SMOKEJUMPER_API_KEY=<key>
  2. cd fixtures/buggy-shop && node ../../packages/cli/dist/cli.js run --spec checkout
  - You should see: The report's Judgments section marks the invariant 'Order total equals sum of line items plus shipping' as fail with a sensible reason, and the exit code is unchanged (advisory).
- [ ] The model log keeps secrets out
  1. Open llm.jsonl in that run directory and search it for your key
  - You should see: The key does not appear anywhere; images are logged as ref, sha256 and bytes, never base64.
- [ ] Resolver heals a flow in one call
  1. Rename the 'Place order' button in app/checkout to 'Complete purchase', then rebuild and restart
  2. Run the checkout spec twice
  3. git checkout fixtures/buggy-shop (restores the page and the cache)
  - You should see: The first run heals the step with 1 model call and marks it healed; the second run makes 0 calls.
- [ ] Planner drafts a sensible spec
  1. Point plan at a page with no spec, for example a new route you add, then run node ../../packages/cli/dist/cli.js plan /that-route
  - You should see: A draft spec is written with status draft, a purpose that matches the page, and plausible flows and invariants; existing specs are untouched.
- [ ] Budget stops spending
  1. Set budget.maxUsdPerRun to 0.001 in the fixture config and delete the checkout cache file
  2. Run the checkout spec, then restore both with git
  - You should see: Steps end skipped-budget, nothing gates on them, and the exit code is 3 when no other finding gates.

### Deferred to the CI branch (D196): GitHub Action and PR comment

Not part of 0.1.0: the release ships without the Action and `init` writes no workflow, so skip this group before publishing. The items stay for the CI branch. They need a repository with pull requests and a reachable preview URL, and a tag that carries the tested Action (the v0.1.0 tag holds the untested folder: use action@<release-tag> of the new tag).

- [ ] The Action runs on a PR
  1. Add the workflow from action/README.md to a test repository (actions/checkout with fetch-depth: 0)
  2. Open a PR that changes one page
  - You should see: The job installs Chromium, waits for base-url, runs the changed specs, and uploads the run directory as an artifact.
- [ ] One comment, updated in place
  1. Push a second commit to the same PR
  - You should see: The PR still has exactly one smokejumper comment, and its content is updated.
- [ ] Page text in the comment is inert `regression`
  1. Make a page log console.error('see https://example.com #12 @someone'), push, and read the comment
  - You should see: No clickable link, issue reference or mention is created from the page text.
- [ ] A fork PR does not fail on the comment
  1. Open a PR from a fork
  - You should see: The comment step may fail for lack of permission, but the job result follows the smokejumper exit code.
- [ ] A new route gets a draft in the comment
  1. In the PR, add a page with no spec
  - You should see: The comment lists the route with a collapsed draft spec and an 'Adopt it' line; the build result does not change.
- [ ] Vercel preview workflow `optional`
  1. Use the deployment_status example in docs/action.md on a Vercel project
  - You should see: After a successful deployment, the job runs every spec against the preview URL and uploads the run directory; no PR comment is posted.

### Claude Code skill

A non-interactive run passed (D138). These check everyday interactive use.

- [ ] The skill loads in Claude Code
  1. Install this repository as a local plugin (.claude-plugin/plugin.json), or copy skills/smokejumper into a project's .claude/skills
  2. Ask: QA my change
  - You should see: The smokejumper skill is chosen and its steps run.
- [ ] The skill's loop works end to end
  1. In a project with smokejumper.config.ts or .mts and a running dev server, edit a page, then ask the agent to check the change
  - You should see: It runs impact, then run --changed --dev-server, reads report.json, fixes or explains each gating finding, and re-runs.
- [ ] The skill respects approved specs
  1. Ask it to make a failing check pass on an approved spec
  - You should see: It tells you before editing an approved spec or a suppression, and treats judge output as advisory.

### New project from init

- [ ] init in a fresh Next.js app
  1. npx create-next-app@latest sj-try (defaults)
  2. node <smokejumper>/packages/cli/dist/cli.js init --cwd sj-try, where <smokejumper> is this repo
  - You should see: It writes the config (.mts when package.json has no type: module), smokejumper/specs, an auth setup script and .gitignore lines, and no GitHub workflow (D196); framework nextjs-app.
- [ ] A second init changes nothing
  1. Run the same init again
  - You should see: Every file is listed as skipped, and the existing ones are unchanged.
- [ ] Crawl the new app
  1. Start the app's dev server, then run crawl http://localhost:3000 --dev-server
  - You should see: The crawl finishes, the report opens, and no MODULE_TYPELESS_PACKAGE_JSON warning is printed.

### Your own apps

Feeds decisions-pending P9, P11 and P12. Noise is the main product risk.

- [ ] Crawl two or three of your real apps
  1. node packages/cli/dist/cli.js crawl <preview URL> --max-pages 20
  - You should see: Each finding is a real defect. Note every false positive with its report link.
- [ ] Judge the site-wide repeats
  1. Look for one template issue, for example footer contrast, reported once per route
  - You should see: Decide P11: group repeats across routes, or keep one per route and rely on baseline.
- [ ] Judge target-size gating
  1. Count the target-size findings
  - You should see: Decide P12: keep WCAG 2.2 target-size gating, or make it report-only.

### Packaging before a release

- [ ] The tarball holds only what it should
  1. cd packages/cli && npm pack --dry-run
  - You should see: The list is dist files, skills/smokejumper/SKILL.md, README.md, LICENSE and package.json, with nothing from src or test.
- [ ] The packed CLI works in a clean project
  1. cd packages/cli && npx -y pnpm@12.23.0 pack
  2. In a temp project: npm i -D <path to the .tgz>
  3. npx smokejumper --version, then open a smokejumper.config.ts in an editor
  - You should see: The version prints, and defineConfig gives types and autocompletion with no @smokejumper import errors.
- [ ] Registrations before publishing
  1. Read docs/releasing.md and docs/decisions-pending.md P1 and P2
  - You should see: Decide on the npm name and @smokejumper scope, the GitHub org and the trademark search before the first publish.

### Review-cycle fixes

- [ ] Spec URLs keep the baseURL path `regression`
  1. Serve an app under /app and set baseURL to http://host/app with a spec url: /checkout
  - You should see: The page pass loads http://host/app/checkout.
- [ ] Crawl follows links exactly as written `regression`
  1. Crawl https://the-internet.herokuapp.com/ --max-pages 20
  - You should see: No 404 finding for /add_remove_elements; the linked /add_remove_elements/ is visited.
- [ ] 401 links are not broken links `regression`
  1. In the same crawl, look for /basic_auth and /digest_auth
  - You should see: No broken-links finding for links that answer 401.
- [ ] A failing CDN script is reported `regression`
  1. Add a <script src> pointing at a missing file on another origin to a fixture page, then run
  - You should see: failed-requests reports it (medium, gating); third-party fetch and image failures stay quiet.

### If something fails

- Leave the box unticked and write down the step, what you saw and what you expected.
- Attach the run directory path (report.json, screenshots, traces) or the PR link.
- After the fix, re-run the failed item and every **Regression** item in its group.
