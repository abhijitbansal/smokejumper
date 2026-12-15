---
name: smokejumper report.html
description: A lab-result sheet for a QA run. White ground, deep blue ink, pale teal reference bands, and one critical red that means a gating result.
colors:
  ground: "#ffffff"
  ink: "#1f3350"
  muted: "#5b6675"
  hair: "#dfe6ec"
  track: "#f3f5f7"
  band: "#e3f1ee"
  band-edge: "#8fbfb4"
  critical: "#b3261e"
  on-critical: "#ffffff"
  ground-dark: "#0e1826"
  ink-dark: "#dfe8f2"
  muted-dark: "#a3b2c4"
  hair-dark: "#2a3a4f"
  track-dark: "#18263a"
  band-dark: "#17403a"
  band-edge-dark: "#5fa797"
  critical-dark: "#ff9388"
  on-critical-dark: "#0e1826"
typography:
  body:
    fontFamily: "\"Gill Sans\", \"Segoe UI\", \"Helvetica Neue\", Candara, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.4
    fontFeature: "\"tnum\""
  display:
    fontFamily: "\"Gill Sans\", \"Segoe UI\", \"Helvetica Neue\", Candara, sans-serif"
    fontSize: "44px"
    fontWeight: 300
    lineHeight: 1.1
    letterSpacing: "-0.01em"
  wordmark:
    fontFamily: "\"Gill Sans\", \"Segoe UI\", \"Helvetica Neue\", Candara, sans-serif"
    fontSize: "22px"
    fontWeight: 700
    letterSpacing: "0.02em"
  tab-title:
    fontFamily: "\"Gill Sans\", \"Segoe UI\", \"Helvetica Neue\", Candara, sans-serif"
    fontSize: "22px"
    fontWeight: 300
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  tab:
    fontFamily: "\"Gill Sans\", \"Segoe UI\", \"Helvetica Neue\", Candara, sans-serif"
    fontSize: "17px"
    fontWeight: 400
  panel-heading:
    fontFamily: "\"Gill Sans\", \"Segoe UI\", \"Helvetica Neue\", Candara, sans-serif"
    fontSize: "13px"
    fontWeight: 700
    letterSpacing: "0.14em"
  table-head:
    fontFamily: "\"Gill Sans\", \"Segoe UI\", \"Helvetica Neue\", Candara, sans-serif"
    fontSize: "12px"
    fontWeight: 600
    letterSpacing: "0.1em"
  cell:
    fontFamily: "\"Gill Sans\", \"Segoe UI\", \"Helvetica Neue\", Candara, sans-serif"
    fontSize: "0.9rem"
    fontWeight: 400
  figure:
    fontFamily: "\"Segoe UI\", \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 600
  verdict-word:
    fontFamily: "\"Gill Sans\", \"Segoe UI\", \"Helvetica Neue\", Candara, sans-serif"
    fontSize: "46px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0.04em"
  code:
    fontFamily: "\"SF Mono\", ui-monospace, Menlo, monospace"
    fontSize: "0.9em"
    fontWeight: 400
rounded:
  none: "0px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "36px"
  xl: "48px"
  page: "56px"
components:
  flag-critical:
    backgroundColor: "{colors.critical}"
    textColor: "{colors.on-critical}"
    rounded: "{rounded.none}"
    size: "30px"
    typography: "{typography.figure}"
  flag-range:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    size: "30px"
    typography: "{typography.figure}"
  verdict-fail:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.critical}"
    rounded: "{rounded.none}"
    padding: "10px 20px"
    typography: "{typography.verdict-word}"
  verdict-pass:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "10px 20px"
    typography: "{typography.verdict-word}"
  tab:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.muted}"
    padding: "12px 20px 9px"
    typography: "{typography.tab}"
  tab-selected:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    padding: "12px 20px 9px"
    typography: "{typography.tab}"
  band-track:
    backgroundColor: "{colors.track}"
    height: "12px"
    width: "76px"
  band-range:
    backgroundColor: "{colors.band}"
    height: "12px"
  band-marker:
    backgroundColor: "{colors.ink}"
    height: "20px"
    width: "4px"
  table-head-cell:
    textColor: "{colors.muted}"
    padding: "8px 6px"
    typography: "{typography.table-head}"
  control:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "6px 8px"
---

# Design System: smokejumper report.html

Scope: this system covers one surface, the generated `report.html` (renderer in `packages/report/src/html/`). smokejumper has no other UI. Everything below is read from the shipped stylesheet (`css.ts`), the shared parts (`parts.ts`) and the seven tab modules, not from the plan.

## Overview

**Creative North Star: "The Lab Result Sheet"**

The run reads like a lab result: every value is set against its reference range and only out-of-range results are flagged. A white sheet, deep blue ink, hairline rules, a pale teal band for "in range", and one critical red that is spent only on a gating result and a failing verdict. The system refuses the category default of equal-weight number tiles and charts for their own sake; a value is a number, a band and, when it is out of range, a square flag.

The page is flat. It has no radius, no shadow, no gradient and no motion. Hierarchy comes from ink weight, uppercase tracked panel headings over a one-pixel ink rule, and white space. It must not feel like a SaaS dashboard, a raw test-runner dump, an alarm everywhere, or something too clever to scan.

It is one offline file: inline CSS, a small inline script that runs under a hash-pinned Content Security Policy, no network, no fonts or images fetched. Without the script every section stacks and the tab bar is an index.

**Key Characteristics:**
- White ground (#ffffff), deep blue ink (#1f3350) for type and rules, one red.
- Reference bands drawn only where a real limit exists; missing data is written as missing.
- Square flag boxes, letters C, H, L, B; only C is filled.
- Tabular figures, a humanist sans for words and a second sans for figures and check ids.
- Light and dark by swapping custom properties on `:root`, nothing else.

## Colors

A near-monochrome ink-on-white palette with a teal reference band and a single red. The tokens are CSS custom properties on `:root`; the dark scheme (`prefers-color-scheme: dark`) replaces their values and changes no rule.

### Primary
- **Deep Ink Blue** (#1f3350, `--ink`): type, rules, table borders on panel headings, the filled marker of a value on a band, outlined flags, the selected tab and its underline, focus outlines. Dark scheme: **Pale Ink** (#dfe8f2).

### Secondary
- **Reference Teal** (#e3f1ee, `--band`) with **Band Edge** (#8fbfb4, `--band-edge`): the in-range stretch of a band. The edge is a 1px right border of the range. Dark scheme: #17403a with #5fa797.

### Tertiary
- **Critical Red** (#b3261e, `--crit`) with **On Critical** (#ffffff, `--on-crit`): a gating flag (C, filled), and the FAIL verdict (border and word). Dark scheme: **Soft Critical** (#ff9388) with #0e1826 on it.

### Neutral
- **Sheet White** (#ffffff, `--ground`): the page and every control. Dark scheme: **Night Ground** (#0e1826).
- **Quiet Slate** (#5b6675, `--muted`): secondary text, table heads, inactive tabs, notes under a value. Dark: #a3b2c4.
- **Hairline** (#dfe6ec, `--hair`): table row rules, the tab-strip rule, thumbnail borders. Dark: #2a3a4f.
- **Track** (#f3f5f7, `--track`): the full-width strip behind a band, and the box a lazy thumbnail holds. Dark: #18263a.

### Named Rules
**The One Red Rule.** Red appears only on a gating result: the C flag and the FAIL verdict. An INCOMPLETE verdict (exit 2 or 3) is outlined ink, not red, because a crashed or unfinished run has not found a gating result. An H, L or B flag is never red.

**The Real Limit Rule.** A band exists only where a real source gives a limit: a spec budget, a configured threshold, or a Core Web Vitals good limit (LCP 2500 ms, CLS 0.1). A metric with no source gets no band and no flag.

**The Missing Is Missing Rule.** A value that was not collected reads `not measured` or `not recorded`, never 0 and never blank.

## Typography

**Word face:** "Gill Sans", "Segoe UI", "Helvetica Neue", Candara, sans-serif, for words, headings, labels and table heads. A humanist system stack: nothing can be fetched offline.
**Figure face:** "Segoe UI", "Helvetica Neue", Arial, sans-serif, for figures and check ids (`.fig`, advisory values, metric numbers, specimen values, tab counts, the verdict's exit text, the Findings width cell, the Routes pass codes). Gill Sans draws a 1 like an I or an l, so anything where a digit must read as a digit uses this face.
**Code face:** "SF Mono", ui-monospace, Menlo, monospace at 0.9em, for routes, selectors, URLs and the run reference.

Tabular figures are on for the whole page (`font-variant-numeric: tabular-nums`). Body is 15px / 1.4.

### Hierarchy
- **Display** (300, 44px, 1.1, -0.01em): the page title "Run result report" (28px on a phone).
- **Wordmark** (700, 22px, 0.02em): `smokejumper`, lowercase always (18px on a phone).
- **Verdict word** (700, 46px, 0.04em): PASS, FAIL or INCOMPLETE (28px on a phone), beside a 15px / 600 exit and gating count.
- **Tab title** (300, 22px, 1.2): the section name; hidden on screen once the script runs, shown in print and without script.
- **Tab** (17px, 600 when selected): the tab label, with a 14px / 600 count in the figure face.
- **Panel heading** (700, 13px, 0.14em, uppercase): every `h2`, over a one-pixel ink rule; an optional note in 14px / 500, normal case, muted.
- **Table head** (600, 12px, 0.1em, uppercase, muted); a row head is 15px / 600, ink, normal case.
- **Cell** (0.9rem): table body; notes under a value are 14px muted.
- **Specimen label** (400, 12px, 0.12em, uppercase, muted) over a 16px value.

## Layout

One column of content, max width 1600px, side padding 56px (16px below 900px). The header is a flex row: identity and the four-column specimen grid (run reference, collected, base URL, duration and command) at left, the verdict box at right, a 3px ink rule beneath.

Under the header, the tab strip (seven tabs: Overview, Findings, Routes, Performance, Network, Anomalies, Review), then the active section. From 900px the Overview is two columns, a 600px gating-results panel and a flexible page-metrics panel, with a 48px gap; the search box and width select sit at the right of the tab row. Below 900px everything is one column and the tools stack under the tab strip.

Spacing observed: 4px (tab gap, text stacks), 8px (cell padding, control gaps), 16px (column and block gaps, phone page padding), 26px (above a panel heading), 36px (specimen column gap), 48px (Overview column gap), 56px (page padding).

Tables sit in a `.scroll` box that scrolls sideways inside itself, so the page never scrolls sideways. Table minimum widths: 38rem metrics, 44rem default, 60rem Routes, 62rem Network. A word in a table cell is never split, and a route is never split except in the Overview metrics table; only the Findings message and the free-text cells (a long selector or URL) break anywhere.

**Phone (max-width 899px):** tab strip scrolls sideways with a sticky `›` cue at its right edge while more tabs lie beyond (the cue is a 28 px box that takes no width in the strip and no pointer events, so a tap on the last tab reaches the tab; it is transparent when nothing lies beyond; while more lies beyond, a tap on the drawn `›` reaches the tab under it and does not scroll). The gating table's head is kept for screen readers and not drawn. In the Overview the metric bands shrink to nothing and draw nothing, columns keep their grid, and a flag-less column takes no width.

**Print:** all seven sections show stacked with their titles, the search and width tools are hidden, bands stay.

**Dark:** `prefers-color-scheme: dark` swaps the nine custom properties on `:root`; no other rule changes.

## Elevation & Depth

None. No `box-shadow`, no gradient, no blur, no transition or animation. Depth is rules: a 3px ink rule under the header, a 1px ink rule under each panel heading and above the advisory line, 1px hairlines between rows. `border-radius: 0` and `box-shadow: none` appear only to reset native controls. Focus is a 2px solid ink outline with a 2px offset.

**The Flat Sheet Rule.** If a surface needs separating, add a rule or space; never a shadow, a tint card or a corner.

## Shapes

Square. Every box has a 0 radius: flags, verdict, controls, thumbnails, bands. Borders are the form language: 3px ink (verdict, header rule, selected tab underline), 2px (flags), 1px (controls, thumbnails, hairlines). The band marker is a 4px by 20px ink bar over a 12px strip; a marker beyond its range is 6px wide with a 2px ground-colour outline so it stays legible on the band.

## Components

### Flags
Square boxes carrying one letter, meaning read aloud by a visually hidden span (the letter is `aria-hidden`).
- **C, critical:** filled critical red, white letter (dark: soft red, dark letter). Gating only. 30px (24px in metric tables, 22px in route pass lines, 26px beside the advisory line).
- **H, above range:** outlined 2px ink on the ground. A value over its reference limit that does not gate.
- **L, below range:** same outline. Defined; nothing yet has a lower limit, so nothing draws it.
- **B, borderline:** same outline. An advisory result that does not fail the run.
Only C is filled and only C is red.

### Verdict box
3px ink border, 10px 20px padding, the verdict word at 46px beside a small exit and gating-count line. FAIL turns border and word critical red; PASS and INCOMPLETE stay ink.

### Tab strip
A hairline-ruled row of links. Inactive tabs are muted 17px; the selected tab is ink, 600, with a 3px ink underline. Each carries a count in the figure face where one is meaningful (Findings counts gating groups; Routes counts distinct routes). Tabs are real `<a href="#id">` links, so the strip is an index with no script.

### Panel
A titled section: uppercase tracked heading over a 1px ink rule, optional right-hand note, then its body. The Overview's panels are Gating results, Page metrics and Run totals; the other tabs use the same panel.

### Tables
Collapsed borders, hairline row rules, muted uppercase heads, vertical-align top. The gating table is wider-padded (14px rows) with a C flag column. The metrics table (`.m`) carries, per metric, a band cell, a value cell and a flag cell. Findings headers sort through a button the script adds; the sorted head shows a text arrow.

### Reference band
A 76px cell holding a 12px track, a teal range from the left edge to the limit, and an ink marker at the value. The track is `max(value, limit) * 1.2`, so a value just over the limit still has room. A cell with no range draws nothing. The legend under the gating panel names range, value, H, C and B in plain ink text, never as live flags.

### Advisory line
A single line under the gating results: B flag, the count of borderline results (advisory, they do not fail the run), the first advisory item in report order (the label says `Largest:`, and the item is the first group by severity, then route, not the largest) in code and a Show-them link into Findings.

### Controls
Search input and selects: 1px ink border, ground fill, 6px 8px padding, square, inheriting the page font. Shown by the script only; hidden without it.

### Routes thumbnails and evidence
Screenshots are 120 by 80px, cropped from the top, 1px hairline border, on a track-coloured box that holds its size before the lazy image loads. Findings hold a closed `<details>` with a 240px image. Evidence links are plain underlined ink links.

## Do's and Don'ts

### Do:
- **Do** spend critical red (#b3261e, dark #ff9388) only on the C flag and the FAIL verdict.
- **Do** draw a band only when a spec budget, a configured threshold or a Core Web Vitals good limit supplies the range.
- **Do** write missing data as `not measured` or `not recorded`.
- **Do** set figures and check ids in the figure face (Segoe UI stack) and words in the Gill Sans stack.
- **Do** keep flags square with the letter hidden from assistive tech and its meaning in a visually hidden span.
- **Do** keep the page one offline file: inline CSS, one inline script allowed by its sha256 in the CSP, `img-src 'self' file:`, no network.
- **Do** change dark mode by swapping the `:root` custom properties and nothing else.
- **Do** keep every section readable with no script, and every section visible in print.
- **Do** escape all tested-page text and link evidence only when its path stays inside the run folder.

### Don't:
- **Don't** use radius, shadow, gradient, blur, transition or animation.
- **Don't** colour H, L or B red, or colour an INCOMPLETE verdict red.
- **Don't** invent a reference range, or show a band for a metric with no source.
- **Don't** show a missing value as 0 or as empty.
- **Don't** use equal-weight number tiles or decorative charts.
- **Don't** fetch fonts, scripts or images, or add a second inline script. The one inline `style` attribute use is the band geometry (`width` and `left` in percent on a band, allowed by `style-src 'unsafe-inline'`); do not add another.
- **Don't** split a word in a table cell; let the table scroll in its box instead.
- **Don't** let a table or `.vh` text widen the page; the scroll box is positioned and owns its overflow.
