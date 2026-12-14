---
version: 1
slug: "src-html-ts"
primary_target: "src/html.ts"
related_targets: []
---

Scope: report.html generated per run by packages/report/src/html.ts. Mode: Operate. Audience and job: PRODUCT.md (dev triaging a red PR run and lead scanning health, equal weight). Typical run: spec run on changed routes, 1-10 gating findings across 3 widths. Must not feel like: generic SaaS dashboard, raw test-runner dump, alarm everywhere, too clever to scan.
Constraints: one file, no network, inline CSS plus small inline vanilla JS, stacked sections without JS, all page data escaped, thumbnails lazy-loaded from the run's screenshots/ folder by relative path. Tabs: Overview, Findings, Routes, Performance, Network, Anomalies, Review. Search plus filters by route, width, severity, check. Best-effort a11y.
Open decisions: reference ranges come only from real sources (spec budgets, perf thresholds in config, Core Web Vitals good thresholds for LCP/CLS); a metric with no source gets no band.

## Direction contract

THESIS: The run reads like a lab result sheet: every value is set against its reference range and only out-of-range results are flagged. It refuses the category default of equal-weight number tiles and charts for their own sake.

OWN-WORLD: White ground, deep blue ink #1f3350 for type and rules, pale teal reference bands #e3f1ee with a #8fbfb4 edge, one critical red #b3261e used only for gating flags and a failing verdict. Square flag boxes: C filled red for gating, H and L outlined ink for out-of-range values, B outlined ink for advisory borderline. Uppercase tracked panel headings over a one-pixel ink rule, hairline table rules, humanist sans system stack, tabular figures, no radius, no shadow, no gradient.

STORY: The reader sees the verdict box and the specimen facts, reads the gating results panel to know why the run is red, scans the page metrics bands for out-of-range routes, then opens Findings or Routes, filters by route, width or check, and reaches the screenshot or request evidence in one click.

FIRST VIEWPORT: Header with wordmark, title "Run result report", a four-column specimen grid (run reference, collected, base URL, duration and command) and the verdict box at right (FAIL outlined red, PASS outlined ink). Standard tabs with counts, search box and width select at right. Two columns: gating results panel 600 px wide with the borderline advisory line under it, page metrics panel with reference bands beside it.

FORM: IMPECCABLE'S PICK card "Lab results sheet", position 1 of my grounded list; seed:9afb70975924fdd0.

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
