# Decisions pending (owner)

Owner-level questions this build could not settle alone. Each has the default this build ran with, so nothing is blocked. Reasoning for every other call is in `docs/DECISIONS.md`.

| # | Question | Options | Default applied in v0.1 |
| --- | --- | --- | --- |
| P1 | Name and registrations (PLAN.md "Before you commit") | register `smokejumper` on npm plus the `@smokejumper` scope, the GitHub org and a domain, and run a trademark search; or rename (`shakeout`, `flawhound`, `mantisqa`, `bugsnare`) | Name kept; nothing registered or searched (publishing outside the repo needs you). 2026-12-05: npm `smokejumper` is still free (E404), but the GitHub user `smokejumper` is an unrelated account (created 2015), so the org cannot be registered; see the launch plan, Phase 0 |
| P2 | npm release of 0.1.0 | publish now; or after tuning on your apps | Not published. A changeset and package metadata are ready |
| P3 | GitHub Action reference in `init`'s workflow template | `smokejumper/action@v1` (needs the org, P1); or `abhijitbansal/smokejumper/action@<tag>` | `smokejumper/action@v1`, per PLAN.md, with a comment naming the in-repo path as the fallback. 2026-12-05: that reference cannot resolve (`repos/smokejumper/action` is 404 under a third-party account) and must change before launch; owner decided 2026-12-05: `abhijitbansal/smokejumper/action@v0.1.0` (launch plan Task 5.4). Applied in the template and the docs; the repository still needs a git tag `v0.1.0` (docs/releasing.md) |
| P4 | Cache storage (PLAN.md open decision) | commit `.smokejumper/cache`; or CI cache only | Commit (PLAN.md default). The Action also restores it from the CI cache |
| P5 | Spec location (PLAN.md open decision) | central `smokejumper/specs/`; or next to routes | Central folder only |
| P6 | Judge gating (PLAN.md open decision) | allow gating in v1; or only from v0.2 once measured | Never gates in v0.1 (`model.judge: off \| advisory`) |
| P7 | Package scope (PLAN.md open decision) | unscoped `smokejumper`; or `@smokejumper/*` | CLI unscoped `smokejumper`; libraries private `@smokejumper/*`, bundled into the CLI |
| P8 | Default model ids | any current Haiku-class and Sonnet-class ids | `claude-haiku-4-5` (resolver, judge), `claude-sonnet-4-5` (planner); both overridable in config |
| P9 | M7 tuning on 2 or 3 of your real apps | name the apps and preview URLs | Tuned on public test-practice sites instead (D-log entry records which and the rates) |
| P10 | A real PR comment and a Claude Code run of the skill (M6 "done when") | run on a real PR in a repo you choose | Covered by tests against a fake GitHub API and by following the skill's steps by hand; the real run is on the manual-test checklist |
| P11 | Site-wide findings: one template defect (for example a footer link's contrast) is reported once per route | group identical (check, selector, rule) findings across routes into one finding that lists its routes; or keep one per route and rely on `baseline` | One per route plus `baseline` (PLAN.md's answer for existing apps). Tuning showed 650 findings on 60 pages of books.toscrape, mostly template repeats |
| P12 | WCAG 2.2 `target-size` gates by default (axe impact serious) | keep gating; or report wcag22aa rules without gating until measured | Gating, per PLAN.md (serious and critical gate). It accounts for 190 of the 650 books.toscrape findings |
