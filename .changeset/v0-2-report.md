---
'smokejumper': minor
---

- `report.html` is a tabbed report with seven tabs: Overview, Findings, Routes, Performance, Network, Anomalies and Review. It stays one file you can open from disk.
- The verdict and the gating results come first. Advisory items are never red: red marks only a gating finding and a failing verdict.
- Reference ranges come from a spec's `budgets`, `perf.heavyPageKb` and the Core Web Vitals "good" limits (LCP 2500 ms, CLS 0.1). A metric with no source gets no range.
- Search, filters and sort on the Findings tab, a width select for the Findings, Routes, vitals and Network rows, and an address hash such as `#findings?route=/checkout` that reopens a filtered view. A route with no finding shows 0 rows.
- Routes show lazy thumbnails of the run's own screenshots, and a click opens the full image.
- The Network tab shows requests, transfer, the first failed call, the slowest call and the third-party share per page, read from the run's `requests/*.json`.
- `review --ingest` and `analyze --ingest` write the page again with the reference ranges, purposes and gate line of the project's config and specs. Like every command that takes a run reference, they import `smokejumper.config.*`, and importing a config runs it: use them only where the repository's code is trusted.
- The page has no network at view time, carries a content security policy, and every section shows stacked when script is off.
- `report.json` is unchanged: `schemaVersion` stays 1.
