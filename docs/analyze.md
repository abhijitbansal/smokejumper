# analyze: network and performance statistics for a run

`smokejumper analyze` reads what a run already recorded (the request log and the vitals of each page pass), computes statistics from it, compares them with an earlier run, and flags what stands out. It reads files only: no browser, no network, no model call, no new dependency. The numbers come from code, so a person or an agent can recompute them from the files. The command never changes a run's verdict: `summary.exitCode`, `junit.xml` and every key of `report.json` stay as they were (`--ingest` adds the key `analysis`, `--print` writes the key `analysisStats` again, and neither changes another). Every flag is a place to look, not a defect.

The statistics and flags also run by themselves: see "The scan of every run" below.

## The scan of every run

`run`, `crawl` and `baseline` end with the same computation, with no model and nothing sent anywhere (D406 in [DECISIONS.md](DECISIONS.md)). It writes `analysis/stats.json`, puts `analysisStats` in `report.json` (the count, the first 100 flagged items and the run compared with), lists those items in the Anomalies tab of `report.html`, and prints one `anomalies:` line when something was flagged (not with `--quiet`). A warning about an entry of a request log that could not be read is printed too, ten at most. It never changes the verdict or the exit code, and a scan that fails is a `warning:` line. It compares with the run that `analyze` would pick by default. One difference: in the earlier run it opens only the request logs of pages this run also has; the earlier pages this run lacks are named in `compare.onlyInCompare` from that run's report. `analyze --print` computes it all again, and `--compare` or `--no-compare` change what it compares with. A run with no page pass that has a request log has nothing to scan, and the tab says so.

The tab has one row for a page and a kind, with every screen size it was flagged at, so the number in its headline, on the Overview and in the `anomalies:` line can be lower than `flags`. When the report lists only the first 100 flags, that number starts with "at least". Each item in `report.json` is a plain sentence; `stats.json`, the pack and the table of `analyze --print` keep the shorter analyst wording. Only a value above the other pages is flagged: a page that is lighter or faster costs a visitor nothing. (A `report.json` of 0.7.0 or earlier can hold the kind `outlier-transfer-low`; the page still shows it.)

The scan is code. An AI that explains the flags does not run by itself: that is `analyze` below, and your coding agent asks first.

The command line is in [cli.md](cli.md#analyze); the decisions behind the rules are in [DECISIONS.md D269](DECISIONS.md).

## The flow

```sh
npx smokejumper run
npx smokejumper analyze --print
npx smokejumper analyze
```

1. `run` (or `crawl`) records the request log of each page pass. A run from 0.1.0 has no sizes; see "Missing data" below.
2. `analyze --print` computes the statistics of the finished run again, writes `analysis/stats.json` and prints the flagged items as a table, so you see what stands out without a pack. It also touches the run's report: it writes `analysisStats` (`computedAt`, `passes`, `flags`, `items`, `comparedWith` or `compareNote`) in `report.json` and renders `report.html` again ([D318](DECISIONS.md)). `junit.xml`, `summary.md` and the exit code are not touched.
3. `analyze` writes the pack too: `pack.md` is the brief for a coding agent, which opens the request logs the pack names and writes its findings to `analysis/answer.json`. The pack tells the agent where to look; the request logs stay the evidence. An agent reads a file of a limited size, so `pack.md` is at most 40,000 characters. It lists what the code checks already said about the console, the requests and the loading, one line for each kind, so that the answer does not say it again (D655). It gives the run folder and the pattern of the file names once (`requests/<key>.json`, `screenshots/<key>.png`, `screenshots/<key>-full.png`), and for each route the key and the widths that have each file. A route with no flag takes one line. A route with flags has its numbers at every width and the slowest, largest and repeated calls of its widest page. Flags of one kind about one page that differ only in the width share one line. When their numbers differ, it gives the worst one with its width, and the range; the worst of a number under the median is the lowest. A kind with no one number, such as a changed status mix, keeps each message with its widths. Two pages of one dynamic route have a line each, with the page named. A call that several of those routes repeated is listed once. A slow-page flag has the server's answer time beside it, now and in the compare run. The pack names the folder of the compare run's request logs. A route is written whole once, in the list of the routes an answer may name, and cut where another line shows it. An answer's `route` holds 500 characters, so a longer route cannot be named: the pack says how many there are, and marks each where it shows it. A run too large even for that loses detail in this order: fewer calls and shorter messages, then no call lists, then the last flag lines (their ids are listed) and route lines; the pack has a line for each thing that was lost, and `stats.json` has it all. If a run still does not fit, the text is cut at 40,000 characters and says so; the command that attaches the answer stays in the pack.
4. `analyze <run dir> --ingest <run dir>/analysis/answer.json` checks the answer and attaches it to the run's report as an advisory "Anomalies" section (see "The answer format" below). Name the run directory, as `pack.md` does: a bare `--ingest` reads `latest`, which a run that started meanwhile may have replaced, and a relative answer path is read from the working directory or `--cwd`, not from the run folder. For a run in `.smokejumper/runs`, from the project root: `npx smokejumper analyze .smokejumper/runs/<run id> --ingest .smokejumper/runs/<run id>/analysis/answer.json`.

## With a coding agent

The Smokejumper skill has a reference for this flow, `skills/smokejumper/references/analyze.md` (installed with `npx smokejumper skills install`). It has the agent run `analyze <run> --print` first, so a user who only wants the numbers pays for no model, and read the pack only after the user's yes for a site that is not public: the pack names request paths, page purposes and what the code checks said about the console and the requests, and the screenshots of the site, which go to the agent's model. It then has the agent open the request logs the pack names, write `analysis/answer.json` with a cite on every anomaly, run the ingest command of `pack.md`, and tell the user the anomalies by severity with their evidence and that they are advisory.

## stats.json

`<run dir>/analysis/stats.json` (`schemaVersion: 1`) holds, field by field:

| Field | What it holds |
| --- | --- |
| `run` | `id`, `name` (the group, or `null`), `ref` (`<name>/<id>` or the id; `null` for a directory outside the runs directory), `command`, `baseURL`, `startedAt`. |
| `thresholds` | The numbers below, as the run used them. |
| `pages` | One entry per page pass that has a request log (below). Sorted by route, path and width. |
| `notAnalyzed` | The page passes that were left out, each with `route`, `viewport` and a `reason`. |
| `outliers` | The pages whose value lies far from the run's median (below). |
| `endpointSpread` | Endpoints that are much slower on one route than on another. |
| `compare` | The comparison with the earlier run (below), or `null`. |
| `compareNote` | Why there is no comparison; absent when there is one. |
| `flags` | Every outlier, every compare flag and everything a page load shows by itself, under the ids `F1`, `F2`, ... |

A page entry (`pages[]`) has: `key` (the request log's file name without `.json`), `route`, `url`, `path`, `viewport`, `specId`, the files of the pass (`requestLog`, `screenshot`, `screenshotFull`), `didNotLoad` (only on a page that did not load: it is no outlier and is compared with nothing), `requests`, `transferBytes` (the sum over the calls that have a size; `null` when none has one), `unsizedRequests`, `thirdParty` (`requests`, `transferBytes`, `share` from 0 to 1, and the top 5 hosts; both are `null` when the page total is `null`, and `transferBytes` is 0, not `null`, when the page has sizes and no third-party call has one), `statusMix` (`2xx`, `3xx`, `4xx`, `5xx`, `failed`, `cancelled`, `other`), `failedCount` and `cancelledCount` with the `failed` and `cancelled` calls, the `slowest` and `largest` calls (at most 10 in each list), `duplicates` (the same method, path and query more than once), `nearDuplicates` (the same method and path with 2 or more different queries), `endpoints` (the `fetch` and `xhr` calls by method and path without the query, with the number of calls and the slowest one that the browser did not cancel, without the DNS lookup and the connection), `vitals` (`lcpMs`, `cls`, `inpMs`, `ttfbMs`), `perfAudits` (the number of perf findings by rule), `patterns` (what the load shows by itself, one object with a `kind` for each, absent when there is nothing) and, when Lighthouse ran, `lighthouse`.

`compare` holds the compare run (`run`: `id`, `ref`, `command`, `baseURL`, `startedAt`), how it was chosen (`how`: `flag`, `group` or `command-and-base-url`), a delta per page that both runs have (`pages[]`, with `endpointsNew` and `endpointsGone` for the site's own endpoints and `otherSiteNew` and `otherSiteGone` for other sites'), and the pages only one run has (`onlyInCurrent`, `onlyInCompare`, as `<path>@<width>`). A page that did not load in one of the two runs is not compared; `notLoaded` lists it. A page is the same page when route, path and width are equal. The Performance tab of `report.html` shows a short form of this comparison, "Since the previous run": it picks the earlier run the same way and uses the same growth limits, and lists only the pages that got slower or heavier; the full comparison, with endpoints and status mixes, is `analyze`'s ([cli.md](cli.md#reporthtml), D337).

## Comparing runs

The report, the `compare:` line after a `run`, `crawl` or `baseline`, `analyze` and the commands [`compare`](cli.md#compare) and [`history`](cli.md#history) all use one bounded scan and one rule for the default pick. The scan opens up to 60 run folders older than this run, keeps up to 20 runs of the same group (else of the same command and base URL; a crawl of another site only matches its own earlier runs), and reads at most 60 MB of `report.json`. A run folder is input: a file that is a link, is not a regular file or is over 20 MB is skipped with `warning: <run>: report.json could not be read`. The pick is the newest kept run.

To compare with another run, use `smokejumper compare --with <run>`. In Claude Code, `/smokejumper-compare` has the agent run `compare` and `history` and tell you what changed. `compare --help` and [cli.md](cli.md#compare) have the rest: the lines it prints and what it writes in the run folder.

A comparison matches two runs by `groupKey`, not report entry by report entry: findings with the same `groupKey` are counted once, on any route. The page, the terminal and the comment call what they count this way **findings** (`63 new findings`), because "problem" is what `Must fix` and `Should fix` count, one card of the Findings tab each, and one card can hold several group keys. In this section, "a problem" means one group key. A slow page or request is one problem whatever its band (`slow-api` is the lowest band of the same request, below the warning); the method (in any case: `patch` is not `PATCH`) and the host are part of the request, so `GET /x` and `POST /x` are two problems. The path and the query are folded as a fingerprint folds them: a UUID or an id of 8 or more hexadecimal characters, a build hash and a query value do not make another request, but a short number does (`/api/orders/123` and `/api/orders/456` are two) and so does the name of a query parameter (`/api/data?users=1` and `/api/data?orders=1` are two). A problem is:

- **new** when every finding of it is new and the earlier run looked where it is (otherwise it is "not seen before", or "not compared" when a check was cut by its own limit or a limit that can hide it differs, see below);
- **fixed** only when this run looked for every earlier finding of it and found none: the check ran (a check that did not run, an unfinished run and a check cut by its own limit never fix anything), on the same screen sizes, on a page that loaded, with the same sign-in: when the `auth` of a spec was taken out or names another state, nothing on its route is fixed or new, whatever check found it, and when `auth` was added, only a redirect (to sign in or elsewhere) that is gone is fixed. A page that did not load or went to another site is judged without `auth`. A spec or a flow that was only renamed is the same one. For a route and a screen size, every flow that the earlier run started must have got at least as far in this run (it passed or healed, or it failed at the same step or a later one), and the check must have finished on the flows pass too. A flow is a spec and a flow id: two specs of one route may use one flow id, and each is held to its own earlier run, whatever the order of the report. A finding of a flow is held to the flows of its flow id on the route and screen size: all of them must have finished, because a finding names the file of its spec and not its id. Loading one address of the route that the finding was seen at is enough; the finding names the addresses it was seen at, and the rule asks for "an address" of them, not for all;
- **still there** when an unsuppressed finding of it is in both runs, on whatever route: a problem that moved to another route is still there, never fixed on one route and new on the other. A slow page or request that crossed from the warning limit to the failing one is still there, and a request is one problem on any route: `GET /api/s` that took 6 s on `/a` and takes 11 s on `/b` is still there, not fixed on one route and new on the other. It is listed as failing the run now when it fails the run in this run and did not then. For a finding about a thing (a request, an element, a link, a header) that means it failed nowhere in the earlier run. For a finding about a page as a whole (a slow load, a heavy page, a budget) it is judged per route: `/` that now takes 14 s to load is listed though `/checkout` took 12 s then, as long as the earlier run looked at `/` and it did not fail there. It is listed too when the problem has no finding at all in the earlier run and is "not seen before" only because the earlier run did not load another page that fails now: the problem is counted once, as not seen before, and the page that the earlier run did load is listed as failing now. **Ignored now** is a problem that is in both runs and is suppressed in this one; it is counted apart from "still there";
- **not checked** when this run did not look for an earlier finding (a page, a screen size, a flow that did not get as far, or a check that the earlier run had and this one did not), and **not compared** when a check was cut by its own limit in one of the runs, or when a setting that can hide the finding differs between the runs (the `perf.*` limits of its rule, `perf.slowApiMs` included for a slow request, and `apiOrigins` for a finding about another origin than the run's own, or one whose origin is not known: a failed or duplicate request, a console exception, an uncompressed text, a file that is not cached, a slow request, a credential in the address of a request, and the cookies, the CORS headers and the server header of a listed origin; a finding that names the page's own origin is judged the same whatever the list holds, and one that names no origin (a cookie, a server header) is taken to be about another; only settings that both runs recorded count; for a budget rule the two runs must both be a crawl or both not). For a redirect (to sign in, or elsewhere on the same site), only a path of `loginPaths` that one run had and the other has not counts: a path taken out stands in the way of "fixed", a path added in the way of "new". Such a problem, and a duplicate request to another origin, is also not compared when it is gone and only one of the two runs stored its settings or its specs. These are listed apart and are never called fixed. A problem that is not looked for where it failed, and fails nothing now, is shown there as not checked or not compared, and is not also counted as still there, though it may show on another route. A budget taken out of a spec leaves no trace in a report, so a budget finding that is gone because of that cannot be told from a fixed one.

What a count does not say. A problem that fails the run now where the earlier run did not look (a page or a screen size that run did not load, a check it did not run), or that could not be compared, is only counted as "not seen before" or "not compared": nothing says that it did not fail there then, so it is in no list of problems that fail the run only now. A page where the earlier run did look, at every screen size of the finding, is listed even then, for a problem about a page as a whole. A problem about a thing (a request, an element, a link) is the same defect on any page, so it is judged for the whole problem: it is listed when it failed nowhere in the earlier run, also when it fails now on a page that run did not load. A changed limit can make a page fail only now: a page that takes 7 s in both runs fails the run now when `perf.slowFailMs` was lowered from 10 s to 6 s between them, and it is listed as failing only now, though nothing in the app changed. The same holds when `apiOrigins` gains an origin: an exception thrown by a script of that origin gates from then on, so the problem fails the run now. The list of problems that fail the run only now does not ask whether a setting differs. A cut list can make a problem "not compared" though it is in both runs: when a list was cut in either run, nothing says that the findings of the two runs are the same ones. A count is of group keys, not of things: all the slow page loads of a site are one, so "1 finding" can stand on many pages, and a page that newly fails among them is listed by itself (see "still there"). Two requests of one path that differ in their query and take turns in being the slowest of the path from one run to the next can read as one fixed and one new: a slow request (a warning or a failure) is told by its path without the query, a slow API call by its path with the names of its query. A slow request that stops failing on one query while another query of the same path starts to fail in the same pair of runs is one problem that is still there, because the two have one group key: the new failure is not listed.

The part "Not checked in this run" names what the earlier run had that this one did not: pages, screen sizes (a size that this run did not use on some page that it did load), checks, user journeys that did not run as far, the rules that are off in this run and were on in the earlier one, and the routes on which a list was cut by its own limit in either run. It says that this run looked at everything the earlier one did only when none of these is so and no note says that the two runs differ. Known limit: a user journey that was shortened between two runs (from 3 steps to 1) and passed in both leaves the problem of the removed step "fixed", because a report records whether a journey ran to its end and not how many steps its spec had.

When the two runs used other [screen sizes](config.md#viewports), a note names the sizes that are new and the sizes that are gone. A width is the identity of a size, so a problem at a width that this run did not load is "not checked", never "fixed". When both runs recorded their screens (0.4) and a width has another height now, the note says that too: such a problem can come or go with no change to the app.

A trend needs 3 earlier samples of the page: it compares with their median, with the same growth limits as the flags below, in both directions (slower and faster).

## Thresholds

Every "more than" is a strict `>`. 1 KB is 1,024 bytes.

| Rule | Threshold |
| --- | --- |
| Outlier | A value more than 3 MADs above the median of its pool, in a pool of at least 5 samples, and also more than the floor of its metric. The MAD is the raw one: the median of `|x - median|`, not scaled. |
| Floors | 102,400 bytes of transfer, 10 requests, 300 ms of LCP, 200 ms of endpoint latency. |
| Pools | `transfer`, `requests` and `lcp`: the pages of one width, never several widths together. `latency`: one endpoint, all pages and widths. |
| Sides | `transfer` flags both sides; `requests`, `lcp` and `latency` flag the high side only. A cancelled call, such as a prefetch the browser dropped, has no latency. |
| Transfer growth | More than 25 percent and more than 102,400 bytes (100 KB). |
| LCP growth | More than 30 percent and more than 300 ms. |
| Endpoints | An endpoint (`METHOD path`) that is new or gone on a page. For this comparison only, a part of a path that is made anew for each view is read as `*`: a UUID, a run of 8 or more hexadecimal characters with a digit in it (so also a number of 8 or more digits), and a part of 12 or more letters and digits that has digits in three places or more. A part is what lies between `/`, `-`, `_`, `.` and `~`. Words and shorter numbers stay, so `/product/1` and `/product/2` are two endpoints. A shorter token stays too and is then reported. An endpoint is of **another site** when its host is not the page's host and not under the same last two labels (under a suffix such as `co.uk`, every host of it counts as the site's own). |
| Status mix | A different count of `4xx`, `5xx` or `failed` calls on a page. A cancelled call does not count. |
| Redirect | The page's own request is redirected to the address it asked for, or goes through 2 redirects or more. One redirect to https or to a slash is what sites do. An address with a redacted value is not judged as "its own". |
| Repeated data | One page load makes the same `GET` `fetch` or `xhr` of the site, with the same query, 2 times or more, each answered 2xx and not from the cache. A request log has no send time, so a poll that fires twice during the load counts. |
| Slow body | A `fetch` or `xhr` of the site whose body arrived more than 300 ms after its headers and is at most 102,400 bytes: a person notices such a wait, and a small body needs no time to move. Streams are left out. |
| Uncached files | 5 or more scripts, styles, images or fonts of the site that have a hash in their name and no `Cache-Control` header. One or two cost little. |
| Failed images | An image request, of any site, that was answered 400 or more or that the browser could not finish or blocked (not one that was cancelled, and not one blocked on this side, such as by an extension or by Smokejumper). |
| Slow server | The DNS lookup, connection and first byte of the page's document took more than 1,800 ms, or more than 800 ms and at least half of its LCP; or the median first byte of the load's requests (at least 5) took more than 1,800 ms. 800 and 1,800 ms are the web vitals' limits of a good and of a poor first byte. |
| Failed and cancelled | A call is **failed** when its status is 400 or more, or the browser reports an error. It is **cancelled** when the browser stopped it (`net::ERR_ABORTED`) and there is no status of 400 or more: the page moved on, its own code cancelled the call, or a download started. A cancelled call is not a failure. It is counted apart, in the run compared with too, because both are read from their request logs by the same code. |
| Lists | The 10 slowest, largest, failed and cancelled calls, the 10 duplicates and near-duplicates, the top 10 of `endpointSpread`, the top 5 third-party hosts. |

The same numbers are in `thresholds` of `stats.json`.

## What each flag means

| Kind | Meaning |
| --- | --- |
| `outlier-transfer` | The page moves far more data than the other pages at its width. |
| `outlier-requests` | The page makes far more calls than the other pages at its width. |
| `outlier-lcp` | The page's LCP is far above the other pages at its width. |
| `outlier-latency` | One call of an endpoint took far longer than the same endpoint on other pages. The time to open the connection (DNS lookup and handshake) is left out, for only the first call to a host pays it. |
| `regression-transfer` | The page moves more data than in the compare run, by the growth rule above. |
| `regression-lcp` | The page's LCP is above the compare run's, by the growth rule above. |
| `endpoint-new` | The page calls an endpoint of the site that the compare run's page did not. One flag per endpoint. What other sites are newly asked for is one flag for the whole run (`thirdParty: true`), with the number of addresses and pages and the hosts. |
| `endpoint-gone` | The compare run's page called an endpoint of the site that this one does not. One flag per endpoint, and one for the whole run for other sites. |
| `status-mix` | The count of `4xx`, `5xx` or failed calls differs from the compare run's. Cancelled calls are left out. |
| `slow-server` | The page waited for the server or the network. It is one flag: the `outlier-lcp`, `outlier-latency` and `regression-lcp` flags of that page are left out, because the same wait explains them. |
| `redirect` | Every visit waits for one more round trip, or more. |
| `repeated-data` | The same data is downloaded again. |
| `slow-body` | What the answer fills shows later than it could. |
| `uncached-files` | A returning visitor may ask for each file again. |
| `failed-images` | A visitor may see a gap where a picture should be. |

The last six need only one load of one page, so a run of one page with no earlier run can have them. A page has at most one flag of each.

A run with fewer than 5 pages at a width has no outlier for that width, and pages so alike that the MAD is 0 flag a page only when it also differs by more than the floor, so a one-request difference is not flagged.

## The answer format

The agent that reads `pack.md` writes one JSON file, `<run dir>/analysis/answer.json`, and `smokejumper analyze --ingest <file>` attaches it to the run's `report.json` as `analysis`, to `report.html` as the section "Anomalies (advisory)" in its Anomalies tab and to `summary.md` as a block between `<!-- smokejumper:anomalies -->` and `<!-- /smokejumper:anomalies -->`. The anomalies are advisory: they never change `summary`, `junit.xml` or the exit code of the run. `anomalies.schema.json` in the same folder is the JSON Schema of the file.

```json
{
  "reviewer": { "model": "claude-haiku-5-5", "harness": "claude-code" },
  "anomalies": [
    {
      "route": "/products",
      "viewport": 1728,
      "kind": "n-plus-one",
      "severity": "medium",
      "confidence": "high",
      "title": "One price call per product",
      "evidence": "GET /api/price is called 24 times with 24 different ids (see the near-duplicates of /products at 1728 px).",
      "cause": "The list holds no prices, so each row asks for its own after the list arrives.",
      "suggestion": "Return the prices with the product list, or add one endpoint that takes the ids of the page.",
      "cites": ["F3", "requests/products@1728.json"]
    }
  ]
}
```

Every object is closed: a key the schema does not name is an error, so a misspelt key is found at once. `anomalies: []` is a valid answer and says nothing was found.

| Field | Required | Limit |
| --- | --- | --- |
| `reviewer` | yes (`{}` is valid) | `model` up to 200 characters, `harness` up to 100, both optional. |
| `anomalies` | yes | At most 100. |
| `route` | yes | 1 to 500 characters; a route of a page pass of the run. |
| `viewport` | no | A whole number of 1 or more; a width of the run. |
| `kind` | yes | One of the seven kinds below. |
| `severity` | yes | `high`, `medium` or `low`. |
| `confidence` | yes | `high`, `medium` or `low`. |
| `title` | yes | 1 to 120 characters. |
| `evidence` | yes | What happens: the requests and the numbers. 1 to 1000 characters, not blank. |
| `cause` | yes | Why it happens. 1 to 500 characters, not blank. An answer for a run that was analyzed by 0.5.0 or before (its `analysis/anomalies.schema.json` names no `cause`) may leave it out; the `attached` line then says how many did. |
| `suggestion` | yes | What to do about it. 1 to 500 characters, not blank. |
| `cites` | yes | 1 to 10 entries of 1 to 500 characters each. |

The limits apply to the text after it was redacted (user info in a URL and the value of a sensitive query parameter are replaced before the answer is checked and stored).

The seven kinds:

| Kind | An anomaly of this kind is |
| --- | --- |
| `regression` | A page that got heavier or slower than in the compare run, or a call that is new, gone or fails now. |
| `n-plus-one` | One path called once per item of a list. |
| `waterfall` | Calls that wait for each other and could run together. |
| `over-fetch` | A response far larger than the page shows. |
| `purpose-mismatch` | A page whose traffic does not fit its purpose: calls it has no use for, or a purpose its traffic cannot serve. |
| `cache-miss` | The same call made again with nothing to say the first answer could be kept. |
| `other` | Anything that stands out and fits none of the above. |

**The cite rule.** Every anomaly names what it stands on. A cite is a flag id of the pack (`F1`, `F2`, ...) or a file the pack lists (`analysis/stats.json`, the request log or a screenshot of a page, or the request log of a route's journeys, written relative to the run directory, such as `requests/products@1728.json` or `requests/products@1728-flows.json`). The requests of a journey are not part of the statistics. The ingest compares each cite, as text, with the `citable` list of `analysis/pack.json`: the list the agent was shown, frozen when the pack was written. A path is never opened or resolved, so `../../etc/passwd` is refused like any other cite that is not in the list. Run `analyze` again and the flag ids may change; ingest an answer only against the pack it was written for.

**The error lines.** An answer that is not accepted exits 2, writes nothing, and lists every problem, one line each, so all can be fixed in one pass (at most 50 lines, then `  and <n> more`):

```text
error: <run dir>/analysis/answer.json is not a valid analysis answer:
  routes of this run: /a, /b
  cites: use a flag id of pack.md (F1 to F2) or a file path it names, relative to the run directory
  anomalies[0].route: "/nope" is not a route of this run
  anomalies[1].cites[0]: "requests/zzz.json" is not a flag id or a file of this pack
  anomalies[2].bogus: unknown key
```

A wrong value of a field, such as a `kind` that is not one of the seven, is `anomalies[<i>].kind: <what is wrong>`. An anomaly with no `evidence`, `cause` or `suggestion`, or a blank one, says which of the three is missing: `anomalies[0].cause: missing: say why it happens`.

**What is stored.** `report.json` keeps every anomaly of an accepted answer, with the `cause` behind the `evidence` (`... Why: <cause>`), so every reader of the report has both. An anomaly that seems to say again what a code check of the run says is stored like any other, and the ingest names the check (not with `--quiet`): `anomalies[1] "<title>" (<route>): also reported by check duplicate-requests: <its message>`. The match is narrow: a new finding (not suppressed, not of the baseline) of the same route (and width, when the anomaly names one), a title that says one fault (a repeated request, a failed request, a slow call, no cache header, no compression), and a text that names the request of the finding and no other. A `regression`, `n-plus-one`, `waterfall` or `purpose-mismatch` says more than a check does and is never named so, and nor is a title of two clauses. The flags of the pack are not code findings: an anomaly may, and should, explain them.

Other refusals, each one line on stderr and exit 2:

- `error: cannot read <file>: <cause>`: the answer file cannot be read (a relative path is read from `--cwd`).
- `error: <file> is not valid JSON`, with ` (line <l>, column <c>)` when the parser gives a position: the text of the file is never echoed.
- `error: run "smokejumper analyze" for this run first: <run dir>/analysis has no pack.json`: the pack of this run is missing.
- `error: <run dir>/analysis/pack.json is not an analysis pack; run "smokejumper analyze" for this run again`.
- `error: --ingest cannot be combined with <flag>: it attaches an answer, it does not compute statistics`: for `--print`, `--compare` and `--no-compare`.

An accepted answer replaces an earlier one. The anomalies are stored by severity (`high`, `medium`, `low`), then in the order of the answer. An earlier `review` section of the report is kept, and `review --ingest` after `analyze --ingest` keeps the anomalies. A run with no `summary.md` gets the anomalies in `report.json` and `report.html` only, with `warning: no summary.md in <run dir>: ...`. The block is added after the run wrote its 60,000-character cap, so a `summary.md` that already had a long body can pass GitHub's comment limit: post it with `smokejumper comment`, which builds its own capped body from `report.json`.

## Missing data

Missing data is `null`, never 0. A run from 0.1.0 has no sizes and no `run.command`; a page may have no LCP. A `null` on either side of a comparison gives no delta and no flag, so nothing is flagged for growth from nothing. The command still exits 0.

## Data rules

- A run directory is input, not output (a downloaded artifact, a hand-edited file). Request log entries are copied key by key, so a cookie header or any key the format does not define never gets through, and every URL is redacted again: user info and the value of a sensitive query parameter (`?token=abc` is `?token=REDACTED`). Only three response headers are ever kept: `content-type`, `content-encoding` and `cache-control`.
- A file the report names is read only when its path is relative and stays inside the run directory, and so does its real path (a symbolic link out of the run is not followed). A request log over 20 MB is not read.
- `pack.md` names a file of the run only when its name is one the tool writes: a folder (`screenshots/`, `snapshots/`, `requests/`), then lowercase letters, digits and `-`, then `@<width>` or, for what the judge saw, `-judge`, then the file type (the judge files of a `.md` spec carry its file name). `report.json` is a file of the run, so a name of any other shape could put a sentence in the pack: it is left out, and the pack says that a file name was not usable (`unusableName: true` on the page in `stats.json` and `pack.json`, where `requestLog` is then `""` or absent). The log of such a page is still read for its statistics. The same holds for `review`. A method or a failure of a call that is no HTTP method word or browser error code is written as inline code.
- The statistics and the pack hold files and numbers only: a path, a URL without its secrets, a call's status and size. Text that comes from the site, a spec or a model is data: `pack.md` writes it as inline code on one line, and stderr as plain text.
- `stats.json` and `pack.json` are redacted again before they are written, and a second run on the same input writes the same bytes.
- No file that Smokejumper writes or reads inside the run folder goes through a symbolic link ([D270](DECISIONS.md)); a request log or a screenshot may be a link whose real path stays inside the run (the rule of the line above). Each file is written to a temporary file and renamed over its name, so a file of the run that is a link (`analysis/stats.json -> ~/.zshrc`) is replaced by a regular file and its target is never written. An `analysis` that is a link or a plain file, or a file name that is a folder, is refused (`error: <path> is a symbolic link; ...`, `... is not a folder; ...`, `... is a folder; ...`), exit 2, and nothing is written. `report.json`, `summary.md` and `analysis/pack.json` are read only when they are regular files of at most 20 MB inside the run (a link, a pipe, a folder or a larger file is `error: cannot read <path>: it is ...`, exit 2; the same files of the runs that `runs` lists and that `analyze` scans for an earlier run to compare with are skipped with `warning: <run>: report.json could not be read`, so the default comparison takes an older valid run, exit 0, and `--compare <run>` with such a run is exit 2). The pack tells the agent to write `analysis/answer.json`: an entry already at that name that is a symbolic link, a pipe or a file with a second hard link is removed (`warning: <path> was a symbolic link, a pipe or a hard link, ...`; a socket, a device or another special file is removed the same way), so the agent's write makes a new file of the run and never follows a planted link; a plain file there stays, and a folder is refused. A file that you hard-linked on purpose, to keep an earlier answer, is removed too. `review` does the same for `review/answer.json` ([D272](DECISIONS.md)). A screenshot that is a link to a file outside the run, or to a file that is not there, is left out of the pack with a warning. `review` does the same for `review/`, `review/pack.json`, screenshots and page texts. Limits: a run folder that you name through a link is followed, because you chose it; a file that is swapped for a link while the command runs, or after it ends and before the agent writes its answer, is not caught. The `--ingest` answer file is read as typed: nothing checks that it is a regular file or limits its size (a pipe there hangs the read), so name only a file of the run or a file you wrote.
