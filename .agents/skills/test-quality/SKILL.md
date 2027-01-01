---
name: test-quality
description: Use when writing, reviewing or changing any test in smokejumper (unit, property, browser, CLI, golden, eval), before saying a test proves something, and when a test is flaky or slow. Produces tests that catch real bugs and survive refactoring - behaviour over structure, strong oracles, edge cases, a failing run seen first, deterministic and parallel-safe.
---

# Test quality

A test earns its place only if it fails for a real bug and passes through a refactor. Coverage is a by-product, never the goal. A test that cannot fail costs reading time, run time and false confidence.

## The bar

Every test here is judged on these properties. Give one up only for a property worth more.

- **Behavioural and structure-insensitive**: it fails when behaviour changes and survives a refactor that keeps behaviour. Khorikov calls resistance to refactoring the single most important property, and Beck's Test Desiderata pairs "behavioral" with "structure-insensitive".
- **Strong oracle**: it asserts the exact outcome the spec pins (`severity: 'high'`, `gating: true`, `target: 'clip:...'`), not "something came back". Studies of LLM-written tests find a happy-path bias and weak oracles: null, negative and empty inputs are checked in only 24-39% of cases, and 15.6% of failures were wrong-oracle (BlindSpotEval, 2026).
- **Specific**: one behaviour per test. The name states the behaviour and the condition. A failure points at one cause.
- **Deterministic and isolated**: it gives the same result in any order, alone or in parallel, any day. No wall clock, random values, real network or shared mutable state.
- **Fast**: unit files take milliseconds; browser files share one browser process (but see `launchOwnBrowser` below); nothing sleeps for a fixed time.
- **Predictive**: when the suite is green, the code is shippable. That means boundaries and failure paths are covered, not just the happy path.

## Workflow for every behaviour

1. **Start from the spec, not the code.** Read the requirement in `docs/PLAN.md`, the design doc or `docs/DECISIONS.md`, then write the test with the spec's exact values. A test derived from the implementation only restates it (Google, "Change-Detector Tests Considered Harmful").
2. **Name it** `<unit> <does what> when <condition>`, for example `findDuplicateRequests ignores a group polled at a fixed interval`.
3. **See it fail for the right reason.** Run the one file and read the failure: it must be the assertion, not an import error or a typo. Record the command and the failing line.
4. **Implement the minimum**, then run it and see it pass.
5. **Prove it can fail.** Required for a test written after the code and for every guardrail (agent-engineering-practices). Make one literal mutation that removes exactly the behaviour (a single-match replace), run only that test with a timeout, confirm the named test fails, restore the file, and confirm `git diff --quiet <file>`. Report it as a row: mutation | test | assertion | outcome.
6. **Run the edge-case pass** (below), then the file shuffled: `npx -y pnpm@12.23.0 vitest run <file> --sequence.shuffle`.

## Choosing the kind of test

| What you are testing | Test kind | Where |
| --- | --- | --- |
| Pure logic: patterns, normalisers, evaluators, report builder, impact classification, rule parsers, budget | Example tests plus property tests for "always/never" rules | `packages/<pkg>/test/*.test.ts` |
| A check's behaviour in a real page | A trigger page plus at least one must-not page per rule | `packages/checks/test/fixtures/pages/<check>/`, `*.browser.test.ts` |
| Code at a seam (model provider, GitHub API, git) | A real loopback server, a temp git repo, or a stateful fake that implements the API's semantics | the owning package's `test/` |
| The CLI contract | Run the built `dist/cli.js` in a child process; assert exit codes, stdout JSON and the files written | `packages/cli/test/` |
| End-to-end recall and noise | Planted bugs and traps on the Next.js fixture, scored against `manifest.json` | `npx -y pnpm@12.23.0 eval` |
| Mapping tables (impact cases, rule phrasings) | Table-driven `it.each` with literal rows; each row names its behaviour | the owning package's `test/` |

Prefer the highest-fidelity test that stays fast: real code over a fake, a fake over a stub, a stub over a mock (Google, "Increase Test Fidelity By Avoiding Mocks", 2024).

## Oracles: assert like you mean it

- Assert exact, spec-given values. `toBeTruthy()`, `toBeDefined()`, `length > 0` and a bare `not.toThrow()` are almost never the behaviour.
- Use narrow assertions: check the fields that define the behaviour (Google, "Prefer Narrow Assertions in Unit Tests", 2024). Keep at most one whole-object equality test, for the overall shape.
- On error paths, assert the error type and the message parts a user relies on: the offending key, the accepted values, `file:line`.
- Never compute the expected value with the algorithm under test. Hard-code it, or derive it from an independent, simpler method.
- **Every "must not" test has a positive control.** Zero findings proves nothing if the check never ran. Pair each must-not page with a trigger page in the same file, or assert something the check observed (a metric, the request log). Also assert that the pass produced no warnings: a check that throws becomes a warning, not a crash (D62), so an empty finding list can hide a crash.
- Spell out the expected list itself (`expect(findings.map(f => f.target)).toEqual([...])`), not just its length.

## Edge-case pass (run it on every unit)

Empty, one, many. Both sides of every boundary: 1000 ms duplicate window, 5000-element overflow cap, 767 and 768 px viewports, 399 and 400 statuses, `maxPages` reached exactly. Missing key, null, wrong type, unknown key (the message lists accepted keys). Non-ASCII and spaces in names and paths, CRLF line endings, a BOM. Huge input (caps hold, with a warning). Duplicates and ordering (sorted output, stable across runs). Concurrency (two callers at once share one in-flight promise or reservation). Time (before, at and after a deadline, with an injected clock). Dependency failure (network error, 5xx, timeout, git failure means fail-open). Idempotency (save twice and the second write changes nothing). Security inputs (`goto` to another origin, `../` in an id, `<script>` in text that gets rendered).

## Property-based tests

Use a property when the rule is "always" or "never" (fast-check's own guidance), next to the example tests, never instead of them. Good properties here:

- Round trips: `parseSpec(serializeSpec(x))` gives back `x`; saving the action cache then loading it changes nothing.
- Idempotence and stability: `normalizeTarget(normalizeTarget(t)) === normalizeTarget(t)`; a fingerprint never depends on viewport.
- Invariants: `routeMatches(route, concretePath(route))` is always true; spent plus reserved never exceeds the budget under any sequence of calls; polling generated with at most 20% jitter is never flagged as a duplicate.
- Comparison with a simpler model: the impact result for a single changed page equals the specs whose route is that page.

Tooling: `fast-check` 4 and `@fast-check/vitest` are installed (`import { it, fc } from '@fast-check/vitest'`, then `it.prop([...])`). In fast-check 4, use `fc.asyncProperty` for async predicates and always `await fc.assert(...)`. Existing property tests to mirror live in `packages/spec/test`, `packages/core/test`, `packages/checks/test` and `packages/ai/test`.

Rules: build inputs whose expected outcome you know (no re-implementing the code inside the property); prefer arbitrary options and `map` over `filter`; no `maxLength` the algorithm doesn't need; when a property fails, keep the printed seed and counterexample as a new example test.

## Mutation testing

- `npx -y pnpm@12.23.0 mutate` runs StrykerJS (incremental) on the pure modules listed in `stryker.config.json`, through `vitest.mutation.config.ts` (the unit tests of those packages, D698), so no browser starts. A test that reads source text goes into a file of its own that this config leaves out. The first full run takes more than an hour (72 minutes with `--concurrency 6` beside other test runs, 2026-12-31), so start it in the background; later runs reuse what did not change. A file tested only through a program that the test starts shows as not covered.
- After a change to a mutated module, run it and read the survivors in the files you touched. A survivor is a missing test, or an equivalent mutant (record it with a one-line reason in the decision log). Don't chase 100%: Google mutates changed code only and found that about 70% of real bugs couple to a mutant.
- Browser-only code (check listener sessions, the page pass) shows as no-coverage in the mutation report. Prove it with the manual single-mutation step above instead.

## Test doubles

- A mock only when the interaction is the behaviour, for example "a budget refusal makes no provider call". Never verify call order or arguments that don't matter (change-detector tests).
- Don't mock what you don't own. The openai SDK is tested against a loopback fake OpenAI-compatible server; the GitHub API against a stateful fake that keeps comments; git against a real temp repository.
- A fake used across tests needs its own tests against the real contract.

## Browser tests (checks, runner, CLI)

- One browser process for the whole run (the browser server from vitest's global setup). Only a file that attaches a second client to a browser (Lighthouse, `connectOverCDP`) starts its own, with `launchOwnBrowser` (D697). Each test opens its own context and its own loopback server on port 0, so files can run in parallel.
- Never wait with `waitForTimeout` in a test. Use a deterministic trigger instead, such as a page that changes state when a flag is set or an event fires, or poll for the condition with a bounded timeout. Product code may wait on purpose (settle, re-check); a test must not depend on a margin under one second.
- Keep fixture pages minimal, one concern per page, named `trigger-*` or `clean-*`, and always as pairs.
- Block non-loopback traffic in every test context. On failure, print the actual findings so the failure is specific.

## Flakiness

A flaky test is a bug in the test or the code, and it erodes trust in every other test (Fowler, "Eradicating Non-Determinism in Tests"). The usual causes are lack of isolation, asynchronous behaviour, remote services, time, and leaked resources. Fix the cause; never add retries or longer sleeps. Two causes seen here: a signal that does not always come (wait for the state itself, not for the event), and a program that goes on after its command has ended (`git commit` starts a repack; `vitest.setup.ts` turns it off). If a fix must wait, quarantine the test with a reason, a date and an owner in the skip message, never a silent `.skip`. To reproduce, run the file many times, shuffled, under load (for example alongside the rest of the browser project).

## Speed

- Measure before optimising: `npx -y pnpm@12.23.0 vitest run --project unit --reporter=verbose` and the same for `--project browser`.
- A unit test over 1 s or a browser test over 10 s needs a reason in a comment.
- Share expensive setup per file (`beforeAll`) when isolation allows; never share mutable state.
- While you work, run `npx -y pnpm@12.23.0 test:changed`: every unit test, and the browser tests of the packages you changed and of those that depend on them. CI picks by the same rule and splits the browser files by their measured time, so one very long file makes the whole run longer: keep a file under three minutes, and split it by behaviour when it grows past that.
- A test that waits for a limit of the product gets that limit as an argument (`timeouts` of `runPagePass`), short but at least 1 s away from what it races. One test keeps the real limit.
- Before you remove a test, name the other test that catches the same fault and show it: plant one fault, see both fail. Then ask the owner. A test that is slow, but alone in catching a likely or a severe fault (sign-in, secrets, a wrong pass or fail, user data), stays.
- Run CPU-bound suites in parallel. Fixed waits are what make browser tests slow, so remove them rather than adding workers.

## Anti-patterns to reject in review

| Smell | Why it hurts | Fix |
| --- | --- | --- |
| Tautology or change-detector (restates the code, verifies call sequences) | breaks on refactor, never on a bug | assert observable outcomes |
| Weak oracle (`toBeTruthy`, snapshot of everything) | passes with wrong output | exact, narrow expected values |
| Eager test or assertion roulette (many unrelated asserts) | unclear failure | one behaviour per test |
| Conditional test logic (loops or ifs computing expectations) | the test needs its own test | literal `it.each` rows |
| Mystery guest (hidden fixture state) | the reader can't see the input | name the fixture in the test; keep it next to the test |
| Reaching into internals, or exporting only for tests | couples the test to structure | test through the module's interface (codebase-design: the interface is the test surface) |
| Sleeps and timing margins | flaky in parallel or on CI | deterministic signals, bounded polls |
| Order dependence or shared state | passes alone, fails together | fresh fixture per test |
| Over-mocking | low fidelity, brittle | real code, fake, then stub |
| Auto-updated snapshots or baselines | hides regressions | update only for an intended change named in the commit |
| Weakening a planted trap or an expected value to go green | hides a real false positive | fix the check (AGENTS.md) |
| Assertion-free coverage tests | count as coverage, catch nothing | delete them, or add the oracle |
| Happy path only | misses the bugs users hit | the edge-case pass |

## Review checklist (before you say "tested")

1. Every new behaviour has a test seen failing first, or a mutation-proof row.
2. Names state the behaviour and the condition.
3. Oracles are exact and narrow; error paths assert their messages.
4. The edge-case pass is done, with both sides of every boundary.
5. No sleeps, no margins under 1 s, no network, no shared state; the file passes shuffled.
6. Doubles are the highest-fidelity option; nothing mocks an API we don't own.
7. Must-not tests have a positive control and assert no warnings.
8. Always/never rules have a property test.
9. Nothing slow was added without a reason.
10. The report says how each claim was measured: command, count, outcome.

## Sources

- Kent Beck, Test Desiderata: https://testdesiderata.com/
- Vladimir Khorikov, the four pillars of a good unit test: https://khorikov.org/posts/2020-02-11-false-positives-flaky-tests/
- Google Testing Blog: "Test Behavior, Not Implementation" (2013), "Change-Detector Tests Considered Harmful" (2015), "Effective Testing" (2014), "Increase Test Fidelity By Avoiding Mocks" (2024), "Prefer Narrow Assertions in Unit Tests" (2024): https://testing.googleblog.com/
- Petrović et al., "Practical Mutation Testing at Scale: A View from Google" (IEEE TSE): https://arxiv.org/abs/2102.11378
- Gerard Meszaros, xUnit test smells: http://xunitpatterns.com/TestSmells.html
- Martin Fowler, "Eradicating Non-Determinism in Tests": https://martinfowler.com/articles/nonDeterminism.html
- Playwright best practices: https://playwright.dev/docs/best-practices
- fast-check, properties and its testing skill: https://fast-check.dev/docs/core-blocks/properties/ and https://github.com/dubzzz/fast-check/blob/main/skills/javascript-testing-expert/SKILL.md
- StrykerJS, the vitest runner and incremental mode: https://stryker-mutator.io/docs/stryker-js/vitest-runner/
- "Beyond Coverage and Mutation: A Blind-Spot Analysis of LLM-Generated Unit Tests" (2026): https://arxiv.org/abs/2610.32548
