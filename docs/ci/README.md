# How long our own CI takes

Figures of smokejumper's own tests, read from the logs of GitHub Actions. Every slow test with the reason it is there: [slow-tests.md](slow-tests.md). How the jobs fit together is in [CONTRIBUTING.md](../../CONTRIBUTING.md#continuous-integration).

Measure a run again with `node scripts/ci-times.ts <run id>`; with `--write` it also updates `test/browser-times.json`, the table that balances the browser shards. Vitest prints a single test only when it takes longer than about 300 ms, so the times of single tests cover the slow ones, and the times of files cover all.

## Before: 2026-12-24, one job after the other

Read from all 73 `ci` runs that existed (136 jobs, 134 of them with a log, 2026-12-10 to 2026-12-24).

| What | Figure |
| --- | --- |
| `verify`, the 14 green jobs since 2026-12-23 | 19.4 to 34.3 minutes, median 24.9 |
| `verify-node22`, the same runs | 20.8 to 32.9 minutes, median 28.1 |
| Test files | 680, with 20,954 tests |
| Time of the 126 browser test files, added up (median of 17 full jobs) | about 73 minutes, 93 percent of all |
| Time of the 554 unit test files, added up | about 5 minutes |
| A whole run, the 12 since 2026-12-23 with both jobs green | 20.8 to 32.9 minutes, median 28.2 |
| `eval` | about 4 minutes |
| `pnpm install` | 2 to 8 seconds: a cache would gain nothing |
| Browser and fonts (`playwright install --with-deps`) | usually 13 to 50 seconds, but 149 to 531 seconds in 5 of 134 jobs, when the package mirror of Ubuntu was slow |

23 of 73 runs failed. These tests failed in one job and passed in another of the same commit, or were later shown to depend on chance:

| Test | Failed in | Cause | State |
| --- | --- | --- | --- |
| `auth-login`, a window closed without a sign-in | 1 job | Playwright 1.64.1 sometimes never answers a close right after a navigation | fixed here |
| `origin-guard`, `window.open` to another origin | 2 jobs | it waited for a browser event that a popup without a page does not always send | fixed here |
| `flow-executor`, a page that drifts off the app between two steps | 1 job, on this branch | the page left 150 ms after the click, and a busy computer looked later than that | fixed here |
| `flow-executor-guard`, a stop that lands while the model is asked | 1 of the 18 runs since its time limit went from 10 s to 3 s, on this branch; none in the logs read before | **not known,** nor whether the shorter limit has a part in it. The times suggest that the guard did not hear of the sign-out tab within 8 s, and that the flow then ran a second time. Not proven | open: the test now also counts the sign-out requests that reach the server, so its next failure says whether one got past the guard (seen failing with a sign-out let through on purpose). Noted for part B |
| `run-start-url` and `run-start-url-origin`, a start URL on `localhost` | 1 job before this work, 1 on this branch | a test server listened on 127.0.0.1 only; the browser server of Playwright listens on `[::1]`, and once in a while got the same port number, so `localhost` reached it (proven by forcing the same port) | fixed here for all tests: a test server takes its port on both addresses |
| `golden` (`impact`), one case | once, on a Mac | `git commit` starts a repack in the background that races the next git command | fixed here for all tests |
| `duplicate-requests`, clean polling | 5 jobs | timing | fixed in 0.3.0; no failure since 2026-12-21 |
| `plan-ingest`, more than 200 flows | 5 jobs | slower than its time limit on Linux | fixed in 0.3.0 |
| `auth-from-chrome`, a tab after the read limit | 2 jobs | Chrome closed the tab first | fixed in 0.4.0 |
| `plain-output`, a line in pieces | 1 job | two commands of one second drew one log name: a fault of the product | fixed in 0.5.0 |
| `provenance-git-config`, a submodule | 1 job | depended on the speed of the computer | fixed in 0.5.0 |
| `chrome-attach-flood`, the control | 3 jobs | slower than its limit on Linux | not seen since 2026-12-18 |
| `run-start-url`, a start URL that moves twice | 1 job | not known: the first probe was answered by something that is not the test's page | open; one failure in 134 jobs, not reproduced |
| `git-start` (`impact`), a submodule | 1 job | not known; it fits the background repack above | not seen since 2026-12-21 |

No test failed again and again on Node 22 only. A test that failed a single time, and there, cannot be told from chance, so these figures do not prove that Node 22 has no faults of its own. That is why the unit tests still run on it for each change of code, and everything on `main`.

## After: the same day, parallel jobs planned from the change

| What | Before | After |
| --- | --- | --- |
| A pull request that changes everything | 20.8 to 32.9 minutes, median 28.2 | 4.8 to 6.2 minutes, ten green runs in a row of one commit (run 51684241461, attempts 1 to 10; from the start of the run to its end). Ten runs before the last fix took 5.0 to 6.0 (run 51672175499) |
| A pull request that changes only texts | the same | 1.5 to 2.0 minutes, the longest 1 minute 57 seconds: ten green runs in a row (run 51655642424, attempts 1 to 10) |
| The longest job | `verify-node22`, median 28.1 minutes | `eval`, 4.3 to 4.6 minutes; the browser parts take 2.9 to 4.2 |

### Does it still catch a fault?

Pull request [#12](https://github.com/abhijitbansal/smokejumper/pull/12) planted three faults in the package `checks` and was closed after its run (51655638445). Each kind of job found its fault, and `verify` failed.

| Planted | Found by |
| --- | --- |
| The time limits of the polling rule set to 0 | `unit`, on Node 24 and on Node 22.18 |
| A constant with a wrong type | `types` |
| Broken links with a status up to 599 taken for good | `browser` (three of six parts) and `eval` |

The rule that picks the tests was also replayed on the past: 72 pushes with 79 failed tests (one run can hold several, and a cancelled run can hold some too). For the changes of the whole pull request, which is what CI reads, it picks every one of them. That is weak proof, because 71 of the 74 plans were "everything". Measured on each push alone, which is harder than what CI does, it misses 4: two tests that had already failed on an earlier commit of the same branch, and two that failed by chance. What decides is the rule itself: a path it does not know runs everything.

