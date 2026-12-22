# smokejumper — Claude Code Handoff Plan

Dec 3, 2026 · AJ

## Name

**smokejumper**: an open source QA agent that drops into a web app, finds what's burning, and gates the PR. It walks each page against a checked-in spec of what the page is for, runs code checks first, and calls a cheap model only when needed. Its CI runs test only what the diff touched.

- Why the name: a smoke test plus the firefighter who parachutes into a fire. It drops into a preview URL and reports what's broken. CLI verb: `smokejumper run`. Free on npm (checked 2026-12-03).
- Alternates, also free on npm: `shakeout`, `flawhound`, `mantisqa`, `bugsnare`. Taken: shakedown, gauntlet, redline, bughound, tripline.
- Before you commit: grab the npm name and `@smokejumper` scope, the GitHub org, and a domain, and run a trademark search ("Smokejumper" is a common term in firefighting).

## Goals, non-goals, principles

v1 goal: point smokejumper at a URL or a repo plus a preview URL, and get a reliable pass/fail with evidence in under 3 minutes on a typical PR, for under $0.50 in model cost.

**Goals**

1. Zero-config crawl of a URL with code checks: overflow, duplicate requests, console errors, failed requests, accessibility.
2. Persistent page specs in git: purpose, flows, invariants. A model drafts them once, humans edit them after that.
3. Diff-aware runs: map changed files to routes to specs, and run only those.
4. Cached actions, so repeat CI runs make zero model calls.
5. Ships as a CLI, a GitHub Action and a Claude Code skill. (0.1.0 ships the CLI and the skill; the Action is planned and not in 0.1.0, D196.)

**Non-goals for v1**

- Visual regression with pixel diffs (use Lost Pixel or Playwright snapshots).
- Load or performance testing beyond basic Core Web Vitals capture.
- Native mobile, desktop apps, or browsers other than Chromium.
- A hosted dashboard or a SaaS.

**Principles**

- Code first, model second. Code checks decide pass/fail. A model verdict is advisory until it earns gating, per check, through a measured false-positive rate.
- Fail open on impact. If the impact map can't tell what a change touches, run everything, never nothing.
- Local-first models. Any OpenAI-compatible endpoint works, including local MLX or Ollama. Default to a Haiku-class model.
- Evidence for every finding: screenshot, trace, request log, the selector involved and the spec line.
- License Apache-2.0. The competitors (Expect, Explorbot, Passmark) are source-available, so a permissive license is a real differentiator.
- Every check can be suppressed per route with a reason, in the spec file, under review.

## Architecture

One run is a single pass: the impact map picks specs, the runner opens each page, code checks gate, and a model is used only for cache misses and advisory judgments.

```mermaid
flowchart TD
    diff["Git diff<br/>base...head of the PR"] --> impact
    specs["Page specs<br/>smokejumper/specs/*.md"] --> impact
    url["Target URL<br/>preview deploy or localhost"] --> runner
    impact["Impact map<br/>diff → import graph → routes → affected specs<br/>unsure or global change → run all specs"] --> runner
    runner["Runner (Playwright)<br/>each spec at each viewport<br/>auth state from config"] --> checks
    runner --> flows
    flows["Flows: cached replay<br/>plain-English steps run as cached Playwright actions"] -- cache miss --> resolver
    resolver["Resolver (model)<br/>runs only on a cache miss<br/>writes the new action"] -- new action --> flows
    flows --> judge
    checks["Code checks (GATE)<br/>overflow, duplicate calls, console, 4xx/5xx; a11y reports"] --> report
    judge["Judge (model)<br/>checks purpose + invariants<br/>advisory unless promoted"] --> report
    report["Report + exit code<br/>JSON, HTML, JUnit, one upserted PR comment"]

    classDef gate stroke-width:3px
    classDef model stroke-dasharray: 5 4
    class checks gate
    class resolver,judge model
```

Runs from the CLI, the GitHub Action (planned; not in 0.1.0, D196), or the Claude Code skill. Dashed boxes use a model and are optional; the bold box decides pass/fail.

Package boundaries follow the boxes: `impact`, `core` (runner), `checks`, `ai` (resolver, judge, planner), `report`. The planner sits outside this per-run loop. It drafts specs once, offline.

## Page spec format and config

One Markdown file per route in `smokejumper/specs/`: YAML frontmatter for the machine, prose for the model and the reviewer. The spec is the tool's memory, so its schema is the first thing to lock down. Validate it with zod.

```markdown
---
route: /checkout
url: /checkout?cart=fixture-3-items
purpose: Let a signed-in user review the cart, enter shipping, and place an order.
auth: user            # named auth state from config
viewports: [375, 768, 1440]
sources:              # optional manual hints for the impact map
  - src/app/checkout/**
  - src/components/cart/**
flows:
  - id: place-order
    steps:
      - Fill shipping address with fixture data
      - Select standard shipping
      - Click Place order
    expect: Order confirmation page shows an order number
invariants:
  - Order total equals sum of line items plus shipping
  - Place order button is disabled until the form is valid
checks:
  overflow: { ignore: [".order-summary-table"] }
  duplicate-requests: { allow: ["GET /api/cart/poll"] }
  console: { ignore: ["/ResizeObserver loop/"] }
status: approved      # draft | approved; only approved specs gate CI
---

Notes for the model: the coupon field is intentionally hidden for guests.
```

Rules:

- `status: draft` specs run but never fail CI. A human sets `approved` in a PR.
- `flows[].steps` are plain English. The action cache maps each step to concrete Playwright actions.
- `invariants` are judged by the model (advisory) unless they map to a built-in check.
- `checks` holds per-route suppressions only. Every suppression needs a selector or pattern, never a blanket off switch.

Repo config, `smokejumper.config.ts` in this first plan. Since 0.4.0 it is a YAML file, `smokejumper.config.yaml`, with the same settings (D428, [config.md](config.md)):

```ts
export default defineConfig({
  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3000',
  framework: 'nextjs-app',          // impact-map adapter: nextjs-app | astro | vite | generic (own adapters); nextjs-pages | remix | react-router (run generic, with a warning)
  auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
  model: { baseURL: 'https://api.anthropic.com/v1', name: 'claude-haiku', judge: 'advisory' },
  cache: { dir: '.smokejumper/cache' },  // committed to git or restored from CI cache
  budget: { maxUsdPerRun: 0.50, maxMinutes: 10 },
  crawl: { maxPages: 50, sameOrigin: true },
});
```

## Code checks

These run on every page at every viewport, with no model, and they decide pass/fail. Each is a plugin with one interface: `{ id, setup(page), collect(page), evaluate(): Finding[] }`. False-positive handling is part of the design, not cleanup later.

| Check | Detects | Built-in false-positive rules | Default severity |
| --- | --- | --- | --- |
| overflow | Element content clipped, or the document scrolls sideways (`scrollWidth > clientWidth` on html/body) | Skip elements with `overflow-x: auto/scroll`, carousels (`[role=region][aria-roledescription=carousel]`), `pre`/`code`, elements inside a scroll container; flag only clipped text or page-level sideways scroll | high |
| duplicate-requests | Same method + URL + body hash fired 2+ times within 1000 ms during one load or action | Production build only; ignore polling (fixed intervals seen 3+ times), prefetch (`Purpose: prefetch`, `<link rel=prefetch>`), retries after a 5xx, allowlist patterns | medium |
| console | `console.error`, uncaught exceptions, unhandled rejections | Ignore browser-extension noise, `ResizeObserver loop` by default, per-route regex allowlist | high (exceptions), medium (errors) |
| failed-requests | 4xx/5xx on same-origin XHR/fetch, failed scripts/styles, CORS failures | 401/404 allowed if the spec marks them expected; third-party analytics ignored by default | high |
| a11y | axe-core violations | Reported as Should fix; `serious` and `critical` gate only with `checks.a11y.gate` (D408) | high |
| broken-links | Same-origin links returning 4xx/5xx | HEAD first, then GET; dedupe per run | medium |
| vitals | LCP, CLS, INP captured per page | Report only in v1; gate on thresholds from config later | info |

Shared rules:

- Wait for `networkidle` plus a 500 ms settle before you evaluate layout. Re-check a layout finding once after another 1000 ms to drop transient states.
- Every finding carries: check id, route, viewport, selector or request, screenshot crop, trace link, and a stable fingerprint for suppressions and dedupe across runs.
- Baseline mode: `smokejumper baseline` records existing findings, so on an existing app CI fails only on *new* findings.

## Diff to impact map

The impact map turns `git diff base...head` into a set of affected specs, and falls back to all specs whenever it's unsure. v1 ships one adapter (Next.js App Router), with a generic fallback.

1. **Changed files**: `git diff --name-only <base>...HEAD`, filtered by ignore globs (docs, tests, `*.md`).
2. **Reverse import graph**: build a module graph with the TypeScript compiler API (or `dependency-cruiser`), resolving tsconfig paths and aliases. For each changed file, walk importers upward to entry modules.
3. **Entry → route**: the framework adapter maps entry modules to routes (Next.js: `app/**/page.tsx` → path; layouts cover every route below them).
4. **Route → spec**: match on the spec's `route` field, then add specs whose `sources` globs match a changed file.
5. **Global escalation**: changes to global CSS, root layout, `package.json` or the lockfile, `tailwind.config`, `next.config`, middleware, or env/config files → run all specs.
6. **Unmapped files**: a changed source file that reaches no route → run all specs and print a warning naming the file. This is the fail-open rule.
7. **Output**: `smokejumper impact --base main --json` prints `{ affected: [...], reason: {spec: [files]}, escalated: bool }`. Make it a separate command so you can test and trust it on its own.

New routes with no spec get a `draft` spec auto-generated by the planner and reported in the PR comment, never silently skipped.

The generic adapter (any framework) uses the spec `sources` globs plus global escalation only, which is coarser but still correct.

## AI layer

Three model roles, each optional, each behind one provider interface. The code checks work with no API key at all.

| Role | When it runs | Input | Output | Default model |
| --- | --- | --- | --- | --- |
| Planner | `smokejumper plan <url>` or a new route found | Accessibility snapshot + screenshot + links | Draft spec file (`status: draft`) | Sonnet-class (one-time cost) |
| Resolver | A flow step with no cache entry, or a cached action that failed | Step text + current accessibility snapshot | Concrete action (role + name locator, action, value) written to the cache | Haiku-class |
| Judge | After flows run, per invariant | Spec purpose + invariants + final snapshot + screenshot | pass/fail/unsure + reason + evidence; advisory by default | Haiku-class |

**Action cache**

- Key: `hash(route, flow id, step index, step text)`. Value: a locator by role + name (fallback: test id, then CSS), the action, the value, and a DOM fingerprint of the target.
- Replay with no model. On a locator miss, call the resolver once, update the cache and mark the step `healed` in the report. A healed step never silently changes an assertion.
- Store as JSON in `.smokejumper/cache/`. Commit it, so CI replays are deterministic and reviewable in PRs.

**Provider**

- Use the OpenAI-compatible chat API as the one interface (works with Anthropic's OpenAI-compatible endpoint, OpenRouter, Ollama and MLX servers). Add native Anthropic only if prompt caching is worth it.
- Feed the model accessibility snapshots, not raw HTML (token cost). Add a screenshot only for the judge and for layout questions.
- Enforce budgets: stop model calls when `maxUsdPerRun` is hit, then report the remaining steps as `skipped-budget`, not failed.
- Log every prompt and response to `.smokejumper/runs/<id>/llm.jsonl` for debugging and evals.

## CLI, CI action, Claude Code skill

**CLI** (`npx smokejumper <cmd>`):

| Command | Does |
| --- | --- |
| `init` | Writes config, `smokejumper/` folder, auth setup stub, GitHub workflow (the workflow is planned; not in 0.1.0, D196: `init` writes none) |
| `crawl <url>` | Same-origin crawl, code checks only, no specs needed (the zero-config mode) |
| `plan <url\|route>` | Planner drafts specs for routes without one |
| `impact --base <ref>` | Prints affected specs and why (JSON or table) |
| `run [--changed --base <ref>] [--spec <glob>]` | Runs code checks + flows + judge for the selected specs |
| `baseline` | Records current findings so only new ones fail |
| `report <run-id>` | Opens the HTML report |

Exit codes: 0 = pass, 1 = gating findings, 2 = config or infra error, 3 = budget exceeded before completion.

**Outputs**: `report.json` (stable schema, versioned), `report.html`, `junit.xml`, and a Markdown summary for PR comments.

**GitHub Action** (planned; not in 0.1.0, D196; the design below is kept for the CI branch) (`smokejumper/action@v1`): inputs `base-url`, `base-ref`, `mode` (changed | all), `api-key`. It restores `.smokejumper/cache`, runs `smokejumper run --changed`, uploads the report artifact and upserts one PR comment (findings table plus links). It waits for a Vercel/Netlify preview URL when one is configured.

**Claude Code skill** (`skills/smokejumper/SKILL.md`, shipped in the npm package and as a plugin):

- Triggers: "test this page", "QA my change", "check the preview", or after the agent edits UI files.
- Steps: run `smokejumper impact`, then `run --changed` against the local dev server. Read `report.json`, fix gating findings, re-run. Propose spec updates when a purpose or flow changed.
- Rules: never edit `status: approved` specs or remove suppressions without telling the user. Never treat advisory judge output as a blocker.

## Tech stack and repo layout

Stack: TypeScript (strict), Node 20+, pnpm workspaces, Playwright (library, Chromium), axe-core, zod, commander, the TypeScript compiler API for the import graph, `openai` SDK pointed at any compatible base URL, vitest for unit tests, tsup for builds. Use changesets for releases. License: Apache-2.0.

```text
smokejumper/
├─ packages/
│  ├─ core/            # runner, page session, findings, report schema
│  ├─ checks/          # overflow, duplicate-requests, console, failed-requests, a11y, links, vitals
│  ├─ spec/            # spec parser + zod schema, config loader
│  ├─ impact/          # git diff, import graph, adapters/{nextjs-app,generic}
│  ├─ ai/              # provider, planner, resolver, judge, action cache, budget
│  ├─ report/          # json, html, junit, markdown summary
│  └─ cli/             # commander entry, init templates
├─ action/             # GitHub Action (composite or node20)
├─ skills/smokejumper/ # SKILL.md for Claude Code
├─ fixtures/
│  └─ buggy-shop/      # Next.js app with planted bugs (see Testing the tool)
├─ docs/
├─ CLAUDE.md           # conventions for Claude Code working in this repo
└─ LICENSE             # Apache-2.0
```

CLAUDE.md for the repo should state: package boundaries (checks never import ai), the report schema is versioned and changes need a migration note, every check ships with a fixture page that triggers it and one that must not, no network calls in unit tests.

## Milestones

v0.1 is 52–79 hours across 8 milestones. That's above the earlier 45–70 estimate because it now includes scaffolding and baseline mode. Each milestone ends in a usable release, so you can stop after M2 and still have a useful tool.

| # | Milestone | Hours | Done when |
| --- | --- | --- | --- |
| M0 | Scaffold: monorepo, CLAUDE.md, spec zod schema, config loader, fixture app skeleton | 4–6 | `pnpm test` green; a sample spec validates; fixture app runs |
| M1 | Crawl + code checks + JSON/HTML report | 10–14 | `smokejumper crawl` finds every planted layout/network/console bug in the fixture and raises 0 findings on its clean pages |
| M2 | Baseline, suppressions, junit + PR Markdown summary | 3–5 | Re-run after baseline exits 0; a new planted bug exits 1 |
| M3 | Planner: draft specs from a URL | 6–10 | `smokejumper plan` writes valid draft specs for all fixture routes; a human edit survives a re-plan |
| M4 | Flows: resolver + action cache + advisory judge | 8–12 | Second run of fixture flows makes 0 model calls; a renamed button heals in 1 call and is marked healed |
| M5 | Impact map: Next.js App Router + generic adapter | 8–12 | Golden tests: 15+ diffs on the fixture map to the expected specs; unmapped files escalate to all |
| M6 | GitHub Action, `init`, Claude Code skill | 3–5 | Fixture repo PR shows one upserted comment; the skill runs end to end from Claude Code locally (the Action and the PR comment are planned, not in 0.1.0, D196) |
| M7 | Tune on 2–3 real apps, docs, v0.1 npm release | 10–15 | False-positive rate under 1 per 20 pages on the real apps; README quickstart works from zero in under 10 minutes |

Order matters: M1 before any AI work. If the code checks are noisy, nothing built on them will be trusted.

## Testing the tool itself

The tool's own test suite is a fixture app with planted bugs and planted traps, scored on recall and false positives. That turns "is it noisy?" from a feeling into a number, and gives Claude Code a tight loop to iterate against.

`fixtures/buggy-shop` (Next.js App Router, about 10 routes). Each planted item has a manifest entry `{ id, route, check, expected: finding | no-finding | clean }` (plus `modes`, `viewports`, `match`, `needs`, `pending`; a `clean` entry is a control route that must stay finding-free, and a bug counts as found only as a new gating finding at exactly its viewports; see CONTRIBUTING.md):

- **Planted bugs (must be found):** a long product name that overflows its card at 375 px; a fixed-width table that makes the page scroll sideways; a `useEffect` without deps that fires `GET /api/cart` twice; a broken image (404); an uncaught promise rejection on button click; a missing form label; a dead internal link; an order total that ignores shipping (judge invariant).
- **Planted traps (must NOT be flagged):** an intentional horizontal carousel; a `pre` block with scroll; cart polling every 5 s; a prefetch link; a 401 on a route marked expected; a `ResizeObserver` warning.
- **Diff golden tests:** scripted commits on a temp branch (edit a shared component, edit one page, edit global CSS, add an unmapped util) with the expected impact sets.

Scoring: `pnpm eval` runs smokejumper against the fixture and prints recall (bugs found / planted) and false positives (trap findings). CI on the smokejumper repo gates on recall = 100% and false positives = 0 for code checks. Judge results are tracked over time but don't gate.

## Risks and open decisions

The biggest risk is noise. A tool that cries wolf gets switched off within a week, which is why M1 and M7 hold almost half the hours.

| Risk | Mitigation |
| --- | --- |
| False positives from the code checks | Planted-trap fixture, baseline mode, per-route suppressions with reasons, a re-check before reporting layout findings |
| Impact map misses a dependency (CSS-in-JS, dynamic imports, server actions, data-layer changes) | Fail open to all specs; `sources` globs as a manual override; log every escalation so gaps are visible |
| Auth and test data on preview environments | Named Playwright `storageState` setups; fixture data params in spec URLs; document seeding as the user's job in v1 |
| Flaky flows on preview deploys (cold starts) | Wait for the preview to be healthy, retry a flow once, report retries separately from failures |
| Model cost creep | Hard budget per run, cache-first replay, accessibility snapshots instead of HTML, judge off by default in CI |
| Overlap with Playwright Test Agents | Stay complementary: emit standard Playwright traces and consider exporting flows to `.spec.ts` later |

Open decisions:

- [ ] Cache storage: commit `.smokejumper/cache` to git (reviewable, deterministic) vs the CI cache only (cleaner repo). Default in this plan: commit.
- [ ] Whether specs can live next to routes (`app/checkout/smokejumper.md`) instead of a central folder.
- [ ] Whether the judge may ever gate in v1, or only from v0.2 once measured.
- [ ] Package scope: unscoped `smokejumper` vs `@smokejumper/*`. Grab both names on npm early.

## Kickoff prompt for Claude Code

This plan lives at `docs/PLAN.md` in the repo. Paste this prompt into Claude Code at the repo root:

```text
Read docs/PLAN.md fully. It is the source of truth for smokejumper.

Work milestone by milestone, starting at M0. For each milestone:
1. Use plan mode first. Propose the file list and interfaces, then wait for my OK.
2. Write a CLAUDE.md at repo root in M0 with the conventions in "Tech stack and repo layout".
3. Build the fixture pages for a check BEFORE the check itself, including at least one planted bug and one planted trap.
4. A milestone is done only when its "Done when" criteria pass via a command I can run. Show me the command and its output.
5. Commit per milestone with a conventional commit message. Don't start the next milestone until I confirm.

Hard rules:
- Code checks never depend on the ai package.
- No model calls in unit tests; mock the provider.
- Fail open in the impact map: unsure means run all specs.
- Never weaken a planted-trap expectation to make a test pass. Fix the check.
- Ask me before adding any dependency not listed in the plan.

Start with M0.
```

Suggested working pattern: one Claude Code session per milestone, `/clear` between them, and the fixture eval (`pnpm eval`) as the loop the agent runs after every change from M1 on.
