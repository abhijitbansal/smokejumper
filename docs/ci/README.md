# How long our own CI takes

Figures of smokejumper's own tests, read from the logs of GitHub Actions. How the jobs fit together is in [CONTRIBUTING.md](../../CONTRIBUTING.md#continuous-integration).

Measure a run again with `node scripts/ci-times.ts <run id>`; with `--write` it also updates `test/browser-times.json`, the table that balances the browser shards. Vitest prints a single test only when it takes longer than about 300 ms, so the times of single tests cover the slow ones, and the times of files cover all.

## Before: 2026-12-24, one job after the other

Read from all 73 `ci` runs that existed (136 jobs, 2026-12-10 to 2026-12-24).

| What | Figure |
| --- | --- |
| `verify`, the 14 green jobs since 2026-12-23 | 19.4 to 34.3 minutes, median 24.9 |
| `verify-node22`, the same runs | 20.8 to 32.9 minutes, median 28.1 |
| Test files | 680, with 20,954 tests |
| Time of the 126 browser test files, added up (median of 17 full jobs) | about 73 minutes, 93 percent of all |
| Time of the 554 unit test files, added up | about 5 minutes |
| `eval` | about 4 minutes |
| `pnpm install` | 2 to 8 seconds: a cache would gain nothing |
| Browser and fonts (`playwright install --with-deps`) | usually 13 to 50 seconds, but 149 to 531 seconds in 5 of 134 jobs, when the package mirror of Ubuntu was slow |

23 of 73 runs failed. These tests failed in one job and passed in another of the same commit, or were later shown to depend on chance:

| Test | Failed in | Cause | State |
| --- | --- | --- | --- |
| `auth-login`, a window closed without a sign-in | 1 job | Playwright 1.64.1 sometimes never answers a close right after a navigation | fixed here |
| `origin-guard`, `window.open` to another origin | 2 jobs | it waited for a browser event that a popup without a page does not always send | fixed here |
| `golden` (`impact`), one case | once, on a Mac | `git commit` starts a repack in the background that races the next git command | fixed here for all tests |
| `duplicate-requests`, clean polling | 5 jobs | timing | fixed in 0.3.0; no failure since 2026-12-21 |
| `plan-ingest`, more than 200 flows | 5 jobs | slower than its time limit on Linux | fixed in 0.3.0 |
| `auth-from-chrome`, a tab after the read limit | 2 jobs | Chrome closed the tab first | fixed in 0.4.0 |
| `plain-output`, a line in pieces | 1 job | two commands of one second drew one log name: a fault of the product | fixed in 0.5.0 |
| `provenance-git-config`, a submodule | 1 job | depended on the speed of the computer | fixed in 0.5.0 |
| `chrome-attach-flood`, the control | 3 jobs | slower than its limit on Linux | not seen since 2026-12-18 |
| `run-start-url`, a start URL that moves twice | 1 job | not known: the first probe was answered by something that is not the test's page | open; one failure in 134 jobs, not reproduced |
| `git-start` (`impact`), a submodule | 1 job | not known; it fits the background repack above | not seen since 2026-12-21 |

No failure was one of Node 22 alone: each test that failed only there also failed on Node 24, or failed once.
