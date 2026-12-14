# analyze: network and performance statistics for a run

`smokejumper analyze` reads what a run already recorded (the request log and the vitals of each page pass), computes statistics from it, compares them with an earlier run, and flags what stands out. It reads files only: no browser, no network, no model call, no new dependency. The numbers come from code, so a person or an agent can recompute them from the files. The command never changes a run's verdict: `summary.exitCode`, `junit.xml` and every key of `report.json` stay as they were. Every flag is a place to look, not a defect.

The command line is in [cli.md](cli.md#analyze); the decisions behind the rules are in [DECISIONS.md D269](DECISIONS.md).

## The flow

```sh
npx smokejumper run
npx smokejumper analyze --print
npx smokejumper analyze
```

1. `run` (or `crawl`) records the request log of each page pass. A run from 0.1.0 has no sizes; see "Missing data" below.
2. `analyze --print` writes `analysis/stats.json` and prints the flagged items as a table, so you see what stands out without a pack.
3. `analyze` writes the pack too: `pack.md` is the brief for a coding agent, which opens the request logs the pack names and writes its findings to `analysis/answer.json`. The pack tells the agent where to look; the request logs stay the evidence.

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
| `flags` | Every outlier and every compare flag, under the ids `F1`, `F2`, ... |

A page entry (`pages[]`) has: `key` (the request log's file name without `.json`), `route`, `url`, `path`, `viewport`, `specId`, the files of the pass (`requestLog`, `screenshot`, `screenshotFull`), `requests`, `transferBytes` (the sum over the calls that have a size; `null` when none has one), `unsizedRequests`, `thirdParty` (requests, bytes, `share` from 0 to 1, and the top 5 hosts), `statusMix` (`2xx`, `3xx`, `4xx`, `5xx`, `failed`, `other`), `failedCount` and the `failed`, `slowest` and `largest` calls (at most 10 each), `duplicates` (the same method, path and query more than once), `nearDuplicates` (the same method and path with 2 or more different queries), `endpoints` (the `fetch` and `xhr` calls by method and path without the query, with the number of calls and the slowest one), `vitals` (`lcpMs`, `cls`, `inpMs`, `ttfbMs`), `perfAudits` (the number of perf findings by rule) and, when Lighthouse ran, `lighthouse`.

`compare` holds the compare run (`run`: `id`, `ref`, `command`, `baseURL`, `startedAt`), how it was chosen (`how`: `flag`, `group` or `command-and-base-url`), a delta per page that both runs have (`pages[]`), and the pages only one run has (`onlyInCurrent`, `onlyInCompare`, as `<path>@<width>`). A page is the same page when route, path and width are equal.

## Thresholds

Every "more than" is a strict `>`. 1 KB is 1,024 bytes.

| Rule | Threshold |
| --- | --- |
| Outlier | A value more than 3 MADs from the median of its pool, in a pool of at least 5 samples, and also more than the floor of its metric. The MAD is the raw one: the median of `|x - median|`, not scaled. |
| Floors | 102,400 bytes of transfer, 10 requests, 300 ms of LCP, 200 ms of endpoint latency. |
| Pools | `transfer`, `requests` and `lcp`: the pages of one width, never several widths together. `latency`: one endpoint, all pages and widths. |
| Sides | `transfer` and `requests` flag both sides; `lcp` and `latency` flag the high side only. |
| Transfer growth | More than 25 percent and more than 102,400 bytes (100 KB). |
| LCP growth | More than 30 percent and more than 300 ms. |
| Endpoints | An endpoint (`METHOD path`) that is new or gone on a page. |
| Status mix | A different count of `4xx`, `5xx` or `failed` calls on a page. |
| Lists | The 10 slowest, largest and failed calls, the 10 duplicates and near-duplicates, the top 10 of `endpointSpread`, the top 5 third-party hosts. |

The same numbers are in `thresholds` of `stats.json`.

## What each flag means

| Kind | Meaning |
| --- | --- |
| `outlier-transfer` | The page moves far more (or far less) data than the other pages at its width. |
| `outlier-requests` | The page makes far more (or far fewer) calls than the other pages at its width. |
| `outlier-lcp` | The page's LCP is far above the other pages at its width. |
| `outlier-latency` | One call of an endpoint took far longer than the same endpoint on other pages. |
| `regression-transfer` | The page moves more data than in the compare run, by the growth rule above. |
| `regression-lcp` | The page's LCP is above the compare run's, by the growth rule above. |
| `endpoint-new` | The page calls an endpoint the compare run's page did not. One flag per endpoint. |
| `endpoint-gone` | The compare run's page called an endpoint this one does not. One flag per endpoint. |
| `status-mix` | The count of `4xx`, `5xx` or failed calls differs from the compare run's. |

A run with fewer than 5 pages at a width has no outlier for that width, and pages so alike that the MAD is 0 flag a page only when it also differs by more than the floor, so a one-request difference is not flagged.

## Missing data

Missing data is `null`, never 0. A run from 0.1.0 has no sizes and no `run.command`; a page may have no LCP. A `null` on either side of a comparison gives no delta and no flag, so nothing is flagged for growth from nothing. The command still exits 0.

## Data rules

- A run directory is input, not output (a downloaded artifact, a hand-edited file). Request log entries are copied key by key, so a cookie header or any key the format does not define never gets through, and every URL is redacted again: user info and the value of a sensitive query parameter (`?token=abc` is `?token=REDACTED`). Only three response headers are ever kept: `content-type`, `content-encoding` and `cache-control`.
- A file the report names is read only when its path is relative and stays inside the run directory, and so does its real path (a symbolic link out of the run is not followed). A request log over 20 MB is not read.
- The statistics and the pack hold files and numbers only: a path, a URL without its secrets, a call's status and size. Text that comes from the site, a spec or a model is data: `pack.md` writes it as inline code on one line, and stderr as plain text.
- `stats.json` and `pack.json` are redacted again before they are written, and a second run on the same input writes the same bytes.
