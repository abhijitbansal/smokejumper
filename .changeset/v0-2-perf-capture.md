---
'smokejumper': minor
---

- A new `perf` check runs on every page pass and reports advisory performance findings (never gating): oversized or non-lazy images, uncompressed text, missing cache headers, large or unused JavaScript, a heavy page, slow API calls and render-blocking resources. Thresholds are the `perf` config keys; `checks.perf.ignore` silences a rule.
- A spec's `budgets` (`lcpMs`, `cls`, `transferKb`, `requests`) raise a finding when a page goes over. They gate only with `perf.gateBudgets: true`, an approved spec and no `--dev-server`.
- Each page pass saves a full-page screenshot, `screenshots/<key>-full.png` (`capture.fullPage`, on by default). The request log has sizes, three response headers, timing and Resource Timing fields.
- `run --lighthouse` and `crawl --lighthouse` (or `lighthouse.enabled`) run Lighthouse on each route on the same browser and add `pages[].lighthouse` and `lighthouse/<key>.json`. It is advisory, never gates, and needs the optional `lighthouse` package (`npm i -D lighthouse@13.8.0`, Node 22.19 or later). The peer range is `>=13.8.0 <14`, so a project that already has Lighthouse 13.9 installs without a peer conflict; 13.8.0 is the tested version.
