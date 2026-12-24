# The slow tests, and why each one is there

Every test that took 5 seconds or more in the CI run 51653210464 of 2026-12-24 (159 tests, 22.7 of about 73 minutes), sorted into four groups. Three reviewers read the tests; every removal and every changed test was then checked with a planted fault. A file is named without its folder: `cli/flows` is `packages/cli/test/flows.browser.test.ts` (or `.test.ts`). The seconds are the ones before the change.

In other tests, 17 weak assertions, such as "does not throw", were the whole proof. All stay. 16 now name the value they expect; the other one (`report/html-script`, "the script parses") is right as it is.

## Removed (5, the owner's yes of 2026-12-24)

| File | Test | Seconds | The test that catches the same fault | The planted fault that failed both |
| --- | --- | --- | --- | --- |
| checks/perf-second-load | measures a page over the warn limit twice, and warns when both are over it | 5.1 | checks/perf-slow-once, "over the warn limit both times" and "says both times for a page over the warn limit both times" | The second load is made on a dev server only (`perf.ts`) |
| cli/compare-rule-reports | the same pages and requests with other ids in the paths change nothing | 17.2 (two seeds) | the first property of the same file, and cli/compare-built, "GET /api/orders/<uuid> took 6 s then, and 11 s now with another uuid" | An id of a path is no longer folded (`findings.ts`) |
| core/run-crash | gives the same warnings whichever pass finishes first | 7.0 | core/pass-warnings, "gives the same lines whatever order the passes finished in" | The warnings are not sorted (`pass-warnings.ts`) |
| cli/baseline | an accepted accessibility finding stays accepted: recorded with the gate on, read with the default | 5.7 | the same file, "recorded with the default, read with the gate on" | The fingerprint depends on the gate (`report-builder.ts`) |
| cli/flows | a gating finding beats the budget skip (exit 1, not 3) | 8.2 | core/report-builder-summary, "gating beats budget" | A spent budget wins over a gating finding (`report-builder.ts`) |

A sixth, `cli/cli` "crawl.auth in the config signs in with no flag", stays: it is about sign-in.

## Made cheaper (done)

The rows share a run with a neighbour, wait for a shorter limit, or are a unit test now. Seven tests went into another one with the owner's yes: three of `checks/perf`, `cli/protected-preview` (`httpAccess`), two of `cli/robots`, and `cli/plan` (more than 200 drafts, now in `cli/plan-left-out-advice`). The files of `ai` and `core` went from 656 to about 440 seconds, the changed rows of `checks` and `cli` from 176 to 58 (measured on one Mac, each file added up).

| File | Test | Seconds | Why |
| --- | --- | --- | --- |
| ai/flow-executor-guard | B2: a step whose click started the stopped logout is not remembered when the stop lands during the next step | 11.6 | The same 10 s: `actionMs` was waited out for the stopped tab |
| ai/flow-executor-guard | B3: a stop that lands between the actions of one step keeps the later action from running | 11.6 | 10 s is `LONG_ACTION_MS`, which `watchTabs` gets as `loadMs` and waits out for the stopped tab (`flow-tabs.ts:144` or `:157`) |
| ai/flow-executor-guard | B3: a stop that lands while the model is asked fails the step before the model's action runs | 11.6 | 10 s is `LONG_ACTION_MS`, which `watchTabs` gets as `loadMs` and waits out for the stopped tab (`flow-tabs.ts:144` or `:157`) |
| ai/flow-executor-guard | F5: a cached action of the first step does not run either, and the cache entry of the earlier run is kept | 6.7 | The page is loaded four times and its image holds each load for 1.5 s; the anonymous run, which only fills the cache, does not need that |
| ai/flow-executor-guard | F5: the rule action of the next step does not run when the stop landed while its element was being looked for | 11.6 | 10 s is `LONG_ACTION_MS`, which `watchTabs` gets as `loadMs` and waits out for the stopped tab (`flow-tabs.ts:144` or `:157`) |
| ai/flow-executor-guard | F7: the step that the late stop fails is not in the cache file, and the same step passes into it when nothing stops it (control) | 12.6 | Its first half is the "during the settle" test again |
| ai/flow-executor-tabs | fails nothing on its account when a later one is for another origin, which still gets no request | 9.7 | Waits past `TAB_CLAIM_MS` (5000), which could not be set before, and then waits out `resolveMs` 9000 |
| ai/flow-executor-tabs | is not followed when it opens later than that, and the expectation that fails says so | 9.7 | Waits past `TAB_CLAIM_MS` (5000), which could not be set before |
| ai/flow-executor-tabs | is not the tab of a click that only downloaded, on another origin | 8.7 | Waits past `TAB_CLAIM_MS` (5000), which could not be set before |
| ai/flow-executor-tabs | is not the tab of a click that only downloaded, on the app | 8.8 | Waits past `TAB_CLAIM_MS` (5000), which could not be set before |
| ai/flow-executor-tabs | is where every clause of the expectation is read, one that held on the first page too | 5.8 | A failing expectation waits out all of `resolveMs`, 4000 here |
| checks/overflow-groups | makes one group of the notes of three routes and keeps the table apart; records the tag and both edges of every element it names | 5.9, 6.1 | both scan the same three pages at 375 |
| checks/perf | a load of 2.5 s with a 1.5 s warn limit gives slow-load warn and does not gate | 5.9 | "the page keeps the lower of the two load times ..." loads the same URL with the same limits |
| checks/perf | a page whose load takes 5.5 s with a 4 s limit gives slow-load fail and gates; the slow image of that page is a second finding, with the measured time in the details | 11.9, 11.9 | same two findings, from a real slow asset, as a 5.1 s test |
| checks/perf | a request the config lists in perf.longRequests is not a finding, and the load still is | 11.9 | the delay is long only because the limit is 4 s |
| checks/perf | no slow finding gates on a dev server, and both are still reported | 6.2 | same |
| checks/stall | marks the checks that needed to read the page incomplete, ...; marks nothing incomplete when only the advisory checks run on a stalled page, ... | 18.9, 18.7 | both wait the real 5 s limit of the request-log read |
| cli/plan | names the flows it cannot keep when more than 200 drafts have one, and how to get them back | 35.9 | cap and wording are unit tested (`plan-left-out-advice`, `plan-ingest-fit`, `plan-ingest`); only `left: FLOWS_NOT_KEPT` in `plan.ts:248` is left |
| cli/protected-preview | report.run.httpAccess is true when the config sends a header, and absent when it sends none (positive control) | 6.2 | makes the same two runs as the test before it |
| cli/robots | has no rules when robots.txt is missing | 5.0 | a status decides it; the wiring stays covered by row "is sent with another status" |
| cli/robots | requests them with crawl.robots: ignore, and does not read the file | 5.9 | it differs from the `--ignore-robots` test only in one condition of `obeysRobots` (`packages/cli/src/commands/crawl.ts:36`) |
| cli/run-id | a second run with the same name keeps the first one; the report of a second run of the group says what changed since the first, ... (D337) | 6.0, 5.8 | identical two crawls |
| core/flow-pass-judge | a reload that answers 500 adds no finding and does not change the flows page evidence, and the input is still saved | 5.7 | Three runs one after the other; the server decides by a cookie, which each context has for itself |
| core/flow-pass-judge | has no entry when capture is off, when a judge exists, or when the spec has no invariants | 5.1 | Four runs one after the other, each with its own folder, on a server that keeps no state |
| core/flow-pass-judge | is the page before the journey emptied the cart, at the widest and the narrowest width, and changes no finding | 7.4 | Two runs, already on two servers |
| core/http-access | gives nothing to a spec page whose own URL is on another origin than baseURL | 11.1 | It proves that secrets stay home, but 10 s of it is an accident: the page is an SVG with no `body`, so `aria.ts` (`locator('body').ariaSnapshot`) waits out `SNAPSHOT_TIMEOUT_MS` (10,000) |
| core/page-pass-stall | does not evaluate a check whose collect did not finish | 13.9 | Same pass as the first test of the file |
| core/page-pass-stall | does not mark a check incomplete that needs no page, when the page stalled before it ran, and keeps what it reports | 13.9 | Same pass as the first test of the file |
| core/page-pass-stall | does not mark a check incomplete that needs no page, whose own read stalled, and still asks it for what it holds | 14.0 | Its own read must be the one that stalls, so it needs its own pass |
| core/page-pass-stall | does not take a page for a stalled one when the probe fails with an error that is no timeout | 5.7 | Sleeps 2.5 x `READ_MS` |
| core/page-pass-stall | does not take a page that navigates while a check runs for a stalled one | 5.7 | Sleeps 2.5 x `READ_MS` |
| core/page-pass-stall | ends a check that never finishes on a page that answers, as one that did not complete | 6.7 | `phaseMs` is 3 x `READ_MS` = 6 s |
| core/page-pass-stall | ends the pass with a warning when a check reads the page in collect, and keeps what a check that reads nothing found | 18.9 | The main test: a stalled page must never read as a clean one |
| core/page-pass-stall | ends the pass with a warning when a check reads the page in evaluate | 13.9 | Another phase, so it needs its own pass |
| core/page-pass-stall | ends the pass with a warning when the only read of the page is the list of links | 11.9 | Three waits of 3 s of Playwright's trace on a page that never answers, and one read limit |
| core/page-pass-stall | gives all the checks of one pass one bound to wait on a page that answers | 8.7 | `passMs` 6 s, then one more 2 s round for the second check |
| core/page-pass-stall | gives the same incomplete checks whether the check gives up before the stall is found or the stall is found first | 26.2 | Two passes; the "late" one is the shared pass again |
| core/page-pass-stall | marks a check incomplete that does not say it needs no page, whatever its id | 14.0 | Same pass as the first test of the file |
| core/page-pass-stall | marks a check that reads the page after the stall as incomplete too, and not one that reads nothing | 13.9 | Same pass as the first test of the file |
| core/page-pass-stall | puts the metrics of a check that did not finish on no page, and keeps those of one that did | 13.9 | Same pass as the first test of the file |
| core/page-pass-stall | waits for a check that takes longer than the bound while the page answers | 5.8 | Sleeps 2.5 x `READ_MS` |
| core/robots-read | has no rules when the body is slower than 5 s in all | 5.0 | Waits out `ROBOTS_TIMEOUT_MS` (`robots.ts:17`) |
| core/run-crawl | crawl: tests every viewport but reads links from the widest, and applies a matching spec route and config | 6.3 | It crawls 5 pages at 2 widths and asserts only on `/a` |
| core/saved-scrub | does not change a finding, its evidence or what a check read, only the files | 5.9 | It is about secrets, but 4 s of it is an accident: the finding names `#a`, which is not on the page, so `finding-pictures.ts` waits out `LOCATE_TIMEOUT_MS` (2000) in each of the two passes |

## Could be cheaper (open)

About 175 seconds of test time by the reviewers' estimate. They stay as they are, because they would not make a pull request faster: the longest job is the `eval`. Do one when you touch its file.

| File | Test | Seconds | Why |
| --- | --- | --- | --- |
| checks/duplicate-requests | flags the same fetch on both sides of the navigation of trigger-across-no-content | 11.3 | the sibling `trigger-across-download` takes about 1.2 s; this one always about 11.15 s, a constant 10 s tail outside the check. Unit `duplicate-documents.test.ts` has the logic, but only a browser gives Chromium's real events for a 204 |
| cli/baseline | --crawl <url> records what a crawl finds, without a config | 12.3 | The third run only shows that this finding gates without a baseline |
| cli/baseline | --dev-server applies to --crawl too, and --base-url does not (the crawl URL is the base) | 5.2 | The second command repeats a unit test word for word |
| cli/baseline | --dev-server marks the run as a dev server run, and a run without it is not | 5.7 | The control half is a plain `baseline` run that a neighbour makes anyway |
| cli/baseline | --spec replaces the entries of the selected routes and keeps those of every other route | 7.8 | The first run only makes the file to merge into |
| cli/baseline | lists no model key variable in the report of a baseline or a crawl, which call no model | 6.1 | Runs the same two commands on the same page as "a crawl also reads the baseline file". It cannot go: run-setup-calls-model.test.ts passes `model: false` by hand, so only this test sees `recordBaseline` stop setting it (cli/src/commands/shared.ts:883) |
| cli/cli | --project sends the project's saved cookie to the foreign origin (positive control) | 5.7 | Same command as the second half of "a crawl of the baseURL origin runs the project auth, and --project opts a foreign origin back in" |
| cli/cli | a crawl of a foreign origin never sends the project's saved cookie to it | 5.6 | Same project, command and page as "crawl of a foreign origin runs no auth setup and writes no state file" |
| cli/cli | a crawl that fits the limit says nothing on stderr and reports moreFound 0 (positive control) | 7.6 | The count is in core run-crawl.browser.test.ts "a crawl that ends exactly at the limit found no more". Only the missing stderr line (cli/src/commands/shared.ts:741) is its own |
| cli/cli | a run prints one progress line per pass on stderr | 5.7 | "--quiet prints only the verdict and the report path" makes the very same loud run as its control |
| cli/cli | crawl --max-pages takes 1 to 1000, like crawl.maxPages in the config (Lane G item 12) | 5.1 | Four processes for one `if` (cli/src/commands/crawl.ts:84); no browser needed |
| cli/cli | exits 2 for a missing url, a bad url and bad viewports | 11.5 | Seven processes; six repeat unit tests or fit one |
| cli/cli | run writes a full-page screenshot by default and none with capture.fullPage: false | 6.2 | The default half repeats the run of "loads smokejumper.config.yaml with nothing installed in the project and runs the specs" |
| cli/crawl-slash | keeps both when one is a page of a spec that was sent away and the other answers | 5.4 | Tests `samePage` (core/src/run-probes.ts:133) and `admitPage`, which need no browser |
| cli/crawl-slash | reads both with the headers the crawl sends | 5.1 | Tests `samePage` (core/src/run-probes.ts:133) and `admitPage`, which need no browser |
| cli/crawl-slash | tells two pages apart when the lengths differ by less than 2 percent | 5.3 | Tests `samePage` (core/src/run-probes.ts:133) and `admitPage`, which need no browser |
| cli/crawl-slash | tells two pages apart when the lengths differ by more than 2 percent | 5.5 | Tests `samePage` (core/src/run-probes.ts:133) and `admitPage`, which need no browser |
| cli/crawl-slash | tells two pages apart when the titles differ | 5.7 | Tests `samePage` (core/src/run-probes.ts:133) and `admitPage`, which need no browser |
| cli/crawl-slash | tells two queries apart | 5.6 | Tests `samePage` (core/src/run-probes.ts:133) and `admitPage`, which need no browser |
| cli/exclude | baseline --crawl --prune keeps the entries of a link that now redirects into a left-out page | 9.0 | The first `baseline` run only supplies the shape of an entry |
| cli/exclude | baseline --prune keeps the entries of a left-out route that the cut list of the report does not name | 7.0 | The first `baseline` run only supplies the shape of an entry |
| cli/exclude | baseline --prune keeps the entries of the excluded route | 7.7 | The first `baseline` run only supplies the shape of an entry |
| cli/excludes | a signed-in page whose script navigates to a sign-out path stays on the page, requests nothing and reads clean | 12.4 | Most likely sits out the 10 s network-idle limit (`NETWORK_IDLE_MS`, core/src/timeouts.ts:5), because the stopped navigation leaves the page busy (inferred from the time, not measured). Sign-in safety: move, never drop |
| cli/flows | --no-model never contacts the provider; without the flag it does (positive control) | 17.2 | The second run repeats the run of "judge output lands in judgments ...", same spec and config, which asserts exactly 2 calls to the same fake |
| cli/ignore | keeps an ignored finding out of the baseline | 8.8 | The run without the rule only proves that the page has the finding |
| cli/lighthouse | run --lighthouse writes lighthouse/<key>.json and the four scores, on the browser the run used | 10.8 | The first run, without `--lighthouse`, only supplies an exit code |
| cli/lighthouse | the same crawl without --auth is measured: the skip is for the sign-in alone (positive control) | 8.6 | One real Lighthouse run can serve this and the token test |
| cli/perf | the same run with --dev-server exits 0 and still reports both findings; run exits 1 when a page takes longer than perf.slowFailMs to load (2 rows of the TSV: 7.1 and 11.6) | 18.7 | Fixed wait: the image takes 4.5 s, and without `--dev-server` the page appears to be loaded twice |
| core/page-slices | takes the slices all the same when a frame does not answer within the wait | 5.4 | `FRAME_TIMEOUT_MS` (3000) is waited out here and again in "waits for a frame a script adds on the page" of the same file |

## CI only (none)

Three tests fit the group: no other test covers them, and their fault is unlikely and not severe. They stay in every run, because a rule for three tests of 19 seconds costs more than it saves.

| File | Test | Seconds | Why |
| --- | --- | --- | --- |
| cli/app-version | prefers the config over package.json, and package.json over the page, for a loopback base URL | 6.0 | only the crawl wiring is left to it; a fault gives a wrong version label. Source changed only in the 0.3 and 0.4 releases |
| cli/live-server | whose head never ends is cut off by the server | 5.7 | one constant (`HEADERS_TIMEOUT_MS`) of a loopback-only server; source changed only in the 0.3 and 0.4 releases |
| core/page-pass | a page that goes quiet after 6.5 s is waited for, with the default idle wait | 7.2 | Only this test holds the default `NETWORK_IDLE_MS` at 10 s. `packages/core/src/timeouts.ts` is in one commit (f51ec6b8), the value was the owner's choice (D308), and a shorter wait gives a "still loading" warning, not a wrong pass |

## Kept

| File | Test | Seconds | Why |
| --- | --- | --- | --- |
| ai/flow-executor | a flow without an expectation whose last step is followed by a redirect off the app fails | 6.4 | A wrong pass on another site. The redirect of the page needs over 1 s on both sides; a shorter wait was tried and taken back |
| ai/flow-executor | a page that drifted off the app before the expectation fails the expectation without a model call | 6.3 | A wrong pass on another site. The redirect of the page needs over 1 s on both sides; a shorter wait was tried and taken back |
| ai/flow-executor | a page that drifted off the app between two steps fails the second step and sends nothing to the model (a model client) | 6.4 | A wrong pass on another site. The redirect of the page needs over 1 s on both sides; a shorter wait was tried and taken back |
| ai/flow-executor | a page that drifted off the app between two steps fails the second step and sends nothing to the model (no model client) | 6.3 | A wrong pass on another site. The redirect of the page needs over 1 s on both sides; a shorter wait was tried and taken back |
| ai/flow-executor-guard | during the settle of the step that started it: that step fails, and the next one is not tried | 5.1 | Signed-in safety: a flow must not sign the user out. The time is two `settleMs` of 2.4 s, which must outlast the page's 1.2 s by over 1 s |
| ai/flow-executor-tabs | fails the last step of a flow with no expectation for one on another origin that came after it was last looked for | 9.8 | A wrong pass on another site. The tab must come between two settles; shorter settles leave under 1 s of margin on each side |
| ai/flow-executor-tabs | fails the step when an earlier of two new tabs is opened blank and sent there, although the newest stays on the app | 5.4 | A wrong pass on another site. The time is the 1.5 s settle, which needs its margin over the late tab |
| ai/flow-one-press | to nothing for a button whose two waits pass the one time limit of the step; to nothing for a box whose two waits pass the one time limit of the step | 6.2 each | A late press could place an order. Two attempts of `actionMs` 3000; 2 s < 3 s < 4 s leaves exactly 1 s on each side |
| ai/flow-press-target | once, and the step ends, when the page it asks for holds an image that never comes | 5.7 | Likely on real sites (a tracking pixel). `REST_MS` (5000) is waited out. `packages/ai/test/flow-arrival.test.ts`, "has five more seconds for the rest once its document is there", covers the timer, but not that a real page answers the expectation while its image is pending |
| checks/perf | the page keeps the lower of the two load times as metrics.loadMs, a slow page and a fast one alike (6.7); a load time the page cannot give is a warning and no slow-load finding (5.2) | 6.7, 5.2 | the first also holds the 2.5 s warn test; the second guards a made-up "0 ms", which would be a wrong pass |
| checks/perf-second-load | fails a page that is slow both times, and says both times (5.1); still fails a page whose slow script is added by one that the second load does not send (6.0); fails a request made after the load that is slow both times, and drops the one that was slow once (6.2); gives up a second load that stops answering after it has loaded (6.7); warns for a page over the fail limit once and over the warn limit the second time, and says both times (7.5) | 5.1-7.5 | each is a different wrong pass or fail, and needs real timing, cache or a real hang |
| checks/perf-second-load | keeps the slow request of anything but the page itself | 5.1 | also holds the assertions of two 11.9 s tests |
| cli/analyze | analyze reads the request logs a real crawl wrote; the second run of a group is compared with the first, and a new endpoint is flagged | 5.5, 5.8 | the only test of the seam between the files a crawl writes and `analyze`; the unit tests write those files themselves |
| cli/baseline | a crawl also reads the baseline file | 5.8 | Only test of a plain `crawl` in a configured project reading the project's file |
| cli/baseline | a new bug after the baseline exits 1 and only that finding is new | 7.1 | A false pass here defeats the baseline |
| cli/baseline | a run without --spec also keeps the entries of routes it did not visit, and --prune drops them | 5.9 | User data (the accepted findings); the kept and pruned lines are asserted only here |
| cli/baseline | a stale baseline entry for a page that never loaded does not hide it: the run exits 1 | 5.5 | A false pass for a page that was never tested. The decision (core/src/report-builder.ts:195) is held by report-builder.test.ts "a page finding (%s) that is in the baseline file still gates as new and exits 1". Mutation that should fail both: drop `&& (group[0] as Raw).checkId !== 'page'` |
| cli/baseline | an accepted accessibility finding stays accepted: recorded with the default, read with the gate on | 5.6 | Its sibling was removed; a wrong fail after a config change |
| cli/baseline | records the current findings, exits 0 and tells how many; a later run exits 0 with them marked baseline | 8.2 | The main path of the command |
| cli/changed | a run with one uncommitted file warns once, records the commit and the count, and runs and exits as the same run on a clean tree does (D346) | 5.6 | guards the exit code against an uncommitted file |
| cli/cli | --json stdout parses as JSON while the progress lines go to stderr | 6.8 | Scripts and agents parse this output |
| cli/cli | --quiet prints only the verdict and the report path | 13.4 | The output contract for scripts; shares its loud run |
| cli/cli | a crawl of the baseURL origin runs the project auth, and --project opts a foreign origin back in | 9.4 | Sign-in |
| cli/cli | a crawl prints its rounds and numbers its passes out of those scheduled so far | 5.8 | The only test of what a user sees while a crawl runs |
| cli/cli | a foreign crawl ignores the project baseline; --project reads it | 15.0 | A false pass on another site; each of the three runs is needed |
| cli/cli | crawl of a foreign origin runs no auth setup and writes no state file | 5.5 | Sign-in |
| cli/cli | crawl.auth in the config signs in with no flag | 5.2 | Sign-in. The baseline test and a unit test each cover half of it; the owner chose to keep it |
| cli/cli | crawls the pages behind the login, names the sign-in on stderr and in the report | 5.7 | Sign-in |
| cli/cli | exits 1 with gating findings (also proves in-page code survives the bundle, D77) and prints a summary | 5.1 | Only proof that in-page code works in the built file; several rows lean on it |
| cli/cli | gates on a bug, but never when the spec is a draft; --base-url and PREVIEW_URL are honoured | 7.5 | A wrong pass or fail, and the wrong site tested |
| cli/cli | reports run.crawl in the report and the sentence on stderr, and still exits by its findings | 5.1 | A cut crawl must not read as a full pass; only test of the stderr line |
| cli/compare-rule-reports | a run made from two specs is read as the oracle reads them: ... | 5.0 | a wrong "fixed" or "new"; it also covers the removed property |
| cli/crawl-slash | checks one page, the first seen, when the server answers both with a page | 5.5 | The one full path left for this rule once the six tests move. It links `/x/` before `/x`, an order the unit test does not have |
| cli/crawl-slash | keeps both when /x is not found: it is a broken link, and /x/ a page | 5.2 | A missed broken link is a false pass; needs the real broken-links check |
| cli/exclude | a comparison counts its problems as not checked, never as fixed | 8.5 | Unit-duplicated in part (compare-excluded.test.ts). A false "fixed"; only test that a stored run gives `compare` what it needs |
| cli/exclude-query | requests no link with a listed parameter, in any case, nor the hop of a redirect to one, and says how many | 5.2 | User data: these links act on the site |
| cli/exclude-query | takes the list of the config in place of the default one | 7.4 | User data; the config reaching the crawl |
| cli/flows | --no-judge keeps the flow but skips the judge; model.judge off does the same | 9.0 | Only test of the flag. Its title claims `model.judge off`, which it does not run: shorten the title |
| cli/flows | a failed flow on an approved spec gates (exit 1) with a flow finding; the same flow on a draft spec does not | 15.7 | A wrong pass or fail; both halves decide |
| cli/flows | exits 3 when flows were skipped for the budget and nothing gates | 8.3 | A false pass, and money |
| cli/flows | judge output lands in judgments and never changes the exit code; modelCalls and costUsd add up | 10.1 | A wrong fail, and the cost shown |
| cli/flows | model.judge off skips the judge while the flow still runs through the model | 8.6 | Only test of the config key; it stops paid calls |
| cli/flows | without a key and with a remote endpoint there is no model, and the report says so | 7.4 | The default setup of a new user; a wrong pass, and no call to a remote host |
| cli/ignore | of another site reads neither the rules nor the file | 5.1 | A false pass on another site |
| cli/ignore | that matched nothing is named once after a full run, and not after a narrowed one | 7.5 | The rule is in ignoring.test.ts, but only this shows that `--spec` marks a run as narrowed |
| cli/ignore | turns a failing run into a passing one that shows it as ignored, everywhere the run is read | 10.9 | Turns a fail into a pass; the whole path in one test |
| cli/known-secret-walk | is in no value of report.json, ... (22.0); stays in the route, ... (7.0); is not written to the action cache, ... (5.3) | 5.3-22.0 | secrets |
| cli/lighthouse | an anonymous route is measured, and the Lighthouse tab does request that path (the control of the next test) | 9.9 | Without it the sign-out safety test after it proves nothing |
| cli/lighthouse | the Lighthouse JSON holds no token from a URL | 9.3 | Secret |
| cli/perf | --dev-server skips the build audits | 10.1 | Only test of the flag for the build audits |
| cli/plan-base-path | an approved draft runs the page where it was drafted, never under /app/app/ | 5.8 | the wrong page would be tested |
| cli/plan-pack | redacts the page text before it cuts it at 12,000 characters, ... | 7.1 | secrets |
| cli/protected-preview | a page behind a required header loads when http.headers is set, and gates on the 401 without it | 5.7 | access; also holds the `httpAccess` assertions |
| cli/report-dogfood | smokejumper's own checks find nothing gating on its report, dark at 1440; the same, dark at 375; light at 375; light at 1440 (4 rows of the TSV: 14.5, 14.6, 14.9, 15.9) | 59.9 | Fault likely: `packages/report/src` changed in every release. Each one checks 8 tabs in its own mode and width, so no pair repeats another |
| cli/report-dogfood | the same holds for the report of a real crawl | 16.7 | Fault likely: `packages/report/src` changed in every release. Each one checks 8 tabs in its own mode and width, so no pair repeats another; the only one that checks a report a real run wrote, not a fixture |
| cli/report-live | saves what was chosen, and the next run ignores it | 8.0 | writes a user's file and changes what gates |
| cli/robots | requests them with --ignore-robots, and does not read the file | 5.5 | the one browser proof that ignoring works; the cheaper row leans on it |
| cli/security | a baseline records security findings, and a later run shows them as baseline | 8.5 | Non-gating findings in a baseline |
| cli/security | two runs give the same fingerprints, and one missing header on two routes is one group | 5.7 | Unstable fingerprints break every baseline |
| core/flow-pass-judge | lists the slices of the narrow page and how much of it they show | 5.6 | One run, and the time is the real scroll and the pictures. It guards a fault that shipped (0.5.0 showed three slices only) |
