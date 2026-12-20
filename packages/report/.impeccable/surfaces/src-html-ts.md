---
version: 1
slug: "src-html-ts"
primary_target: "src/html/"
related_targets: []
---

Scope: report.html generated per run by packages/report/src/html/ (renderHtml). Mode: Operate. Audience and job: PRODUCT.md (dev triaging a red PR run and lead scanning health, equal weight). Typical run: spec run or crawl, 1-10 problems across 2 to 3 widths. Must not feel like: generic SaaS dashboard, raw test-runner dump, alarm everywhere, too clever to scan.
Constraints: one file, no network, inline CSS plus one inline vanilla script under a hash-pinned CSP (`img-src 'self' file: data:`), stacked sections without JS, all page data escaped, thumbnails lazy-loaded from the run's screenshots/ folder by relative path (`isRunPath` decides which), the tab icon an inline `data:` SVG (D319). Tabs: Overview, Findings, Routes, Performance, Network, and two AI tabs. Search plus filters by route, width, level, category, check. Best-effort a11y. Every colour, font name and layout choice comes from `src/html/theme.ts`; tests assert the markup contract, not the look.
Open decisions: limits come only from real sources (spec budgets, perf thresholds in config, Core Web Vitals good thresholds); a metric with no source gets no limit. Pick of 2026-12-20 (D320, recorded on the lead's word that the owner chose it; not confirmed against the measured fold): the dispatch direction. Its 12 fold cells were measured on the mock: 9 pass; 3 miss at 390x844 (first fix 858 on shop and catch-all, callout 915 on pass, against 844), and the page scrolls sideways there (the issues-by-kind table). The phone rule of D320 (8) fixes both on a CSS probe of the mock (Overview tab only, not a built page); its costs (no line of meaning in the phone legend, a callout that lists one entry) wait for the owner in `docs/decisions-pending.md`; the fold test of the build is the check on the built page.

## Direction contract

THESIS: The run reads like a field report: one plain sentence first ("4 problems must be fixed; 2 URLs could not be checked"), then what to fix in order, then the evidence. A problem is told by a word, a shape and a colour together, never by colour alone. It refuses the category default of equal-weight number tiles and charts for their own sake.

OWN-WORLD: Warm paper ground #f8f3ea (dark #16130f), near-black ink #1d1914, surface #efe8da for cards and callouts, line #d3c8b3. Serif words (Iowan Old Style, Palatino, Georgia), sans figures, tabs, chips and tables. Four levels: Must fix (octagon, #ad2809), Should fix (triangle, #7a5000), Worth a look (diamond, #17566a), Ignored (ring, #625a4e); verdict Passed #2a6a2c, Failed #a3260a, Incomplete #69488a; AI #3a47b0 on its own scale. No radius, no shadow, no animation, no decorative gradient. Centred masthead over a 3px double rule, panel headings in italic serif over a 1px ink rule.

STORY: The reader sees the headline sentence and the verdict stamp, the speed line and the AI line, and the legend of the four levels. The fix list says what to fix first, where, why and what to do. Issues by kind and by route, the secret callout (also on a Passed run), what limited the run, the AI status and the run details follow. Findings, Routes, Performance, Network and the two AI tabs hold the evidence, reached in one click, with a hint on every panel.

FIRST VIEWPORT: Masthead with the wordmark and the italic run line, the tabs, the legend of all four levels, the headline sentence with the verdict icon and word, the counts line, one speed line and one AI line, then the first of 4 fixes. At 390x844 the run line is hidden, the legend is the four level chips in two columns with the AI item on its own row and no line of meaning, a secret callout lists one entry, and the issues-by-kind table scrolls in its own box. The verdict and the first fix are above the fold at 1280x800 and at 390x844 (a test of the build; on a Passed run with a leaked secret the callout is lifted above the fix list and is the part that must fit with the verdict). Measured on the M3 mock: it holds at 1280x800; at 390x844 it holds only with this phone rule (first fix 819, callout 828, against 844; D320 (8)), and no page scrolls sideways.

FORM: Mockup direction M3 "dispatch" (`.scratch/mocks/m3-dispatch/`), picked on 2026-12-20 over M1 baseline and M2 triage (cold read M1 30/30, M2 23/30, M3 30/30; fold cells passed M1 11, M2 9, M3 9 of 12; D320). Layout names: overview `stack`, findings `cards`, performance `table`, legend `all`, 4 fixes shown, thumbnails 180px. Favicon: the parachute, a white canopy on a navy plate with an in-SVG dark rule (D319).

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
