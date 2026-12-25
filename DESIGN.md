---
name: smokejumper report.html
description: A field report on paper. Warm paper ground, near-black ink, a serif for words and a sans for figures, and four problem levels that each have a word, a shape and a colour.
colors:
  ground: "#f8f3ea"
  surface: "#efe8da"
  ink: "#1d1914"
  muted: "#574e42"
  line: "#d3c8b3"
  must: "#ad2809"
  should: "#7a5000"
  look: "#17566a"
  ignored: "#625a4e"
  pass: "#2a6a2c"
  fail: "#a3260a"
  incomplete: "#69488a"
  ai: "#3a47b0"
  focus: "#1d1914"
  ground-dark: "#16130f"
  surface-dark: "#221d17"
  ink-dark: "#f0e8da"
  muted-dark: "#b5aa98"
  line-dark: "#3a3226"
  must-dark: "#ff9a7a"
  should-dark: "#e8b85c"
  look-dark: "#7fc3d4"
  ignored-dark: "#b0a591"
  pass-dark: "#8bd08a"
  fail-dark: "#ff9a7a"
  incomplete-dark: "#c8abe6"
  ai-dark: "#a9b4ff"
  focus-dark: "#f0e8da"
typography:
  body:
    fontFamily: "\"Iowan Old Style\", \"Palatino Linotype\", Palatino, \"Book Antiqua\", Georgia, serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
    fontFeature: "\"tnum\""
  brand:
    fontFamily: "\"Iowan Old Style\", \"Palatino Linotype\", Palatino, \"Book Antiqua\", Georgia, serif"
    fontSize: "2.1rem"
    fontWeight: 700
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "\"Iowan Old Style\", \"Palatino Linotype\", Palatino, \"Book Antiqua\", Georgia, serif"
    fontSize: "2.35rem"
    fontWeight: 700
    lineHeight: 1.12
    letterSpacing: "-0.015em"
  verdict-word:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, \"Segoe UI\", Roboto, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "0.95rem"
    fontWeight: 700
    letterSpacing: "0.2em"
  panel-heading:
    fontFamily: "\"Iowan Old Style\", \"Palatino Linotype\", Palatino, \"Book Antiqua\", Georgia, serif"
    fontSize: "1.25rem"
    fontWeight: 700
  fix-title:
    fontFamily: "\"Iowan Old Style\", \"Palatino Linotype\", Palatino, \"Book Antiqua\", Georgia, serif"
    fontSize: "1.25rem"
    fontWeight: 700
  rank:
    fontFamily: "\"Iowan Old Style\", \"Palatino Linotype\", Palatino, \"Book Antiqua\", Georgia, serif"
    fontSize: "2.3rem"
    fontWeight: 400
  tab:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, \"Segoe UI\", Roboto, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "0.92rem"
    fontWeight: 600
  chip:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, \"Segoe UI\", Roboto, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "0.84rem"
    fontWeight: 700
  figure:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, \"Segoe UI\", Roboto, \"Helvetica Neue\", Arial, sans-serif"
    fontSize: "0.95rem"
    fontWeight: 400
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.86em"
    fontWeight: 400
rounded:
  none: "0px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "32px"
  page: "40px"
  page-phone: "16px"
components:
  level-chip:
    textColor: "{colors.must}"
    rounded: "{rounded.none}"
    typography: "{typography.chip}"
  verdict-fail:
    textColor: "{colors.fail}"
    typography: "{typography.verdict-word}"
  verdict-pass:
    textColor: "{colors.pass}"
    typography: "{typography.verdict-word}"
  verdict-incomplete:
    textColor: "{colors.incomplete}"
    typography: "{typography.verdict-word}"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "16px 18px"
  callout:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "18px 19px"
  tab:
    textColor: "{colors.muted}"
    padding: "10px 16px"
    typography: "{typography.tab}"
  tab-selected:
    textColor: "{colors.ink}"
    padding: "10px 16px"
    typography: "{typography.tab}"
  ai-badge:
    textColor: "{colors.ai}"
    rounded: "{rounded.none}"
    padding: "0 6px"
---

# Design System: smokejumper report.html

Scope: this system covers one surface, the generated `report.html` (renderer in `packages/report/src/html/`). smokejumper has no other UI. It records the direction picked on 2026-12-20 (D320: recorded as the owner's pick, not yet confirmed against the measured fold), which the 0.3 rebuild builds in `theme.ts`, `css.ts` and the tab modules. Where this file and an older build disagree, this file is the target.

## Overview

**Creative North Star: "The Field Report"**

The run reads like a dispatch written by the person who went and looked: one plain sentence first, then what to fix in order, then the evidence. Paper-warm ground, near-black ink, a serif for words and a sans for figures. The headline of the Overview is a sentence ("4 problems must be fixed; 2 URLs could not be checked"), and the verdict word and its icon sit beside it as a small stamp. The system refuses the category default of equal-weight number tiles and charts for their own sake, and a mark that only a colour explains.

The page has no radius, no shadow and no motion. Hierarchy comes from type size and weight, a double rule under the masthead, a one-pixel ink rule over each panel heading, tinted surface blocks (cards and callouts) and white space. It must not feel like a SaaS dashboard, a raw test-runner dump, an alarm everywhere, or something too clever to scan.

It is one offline file: inline CSS, one inline script under a hash-pinned Content Security Policy, no network, no fonts or images fetched, and an icon that is a `data:` URL. Without the script every section stacks and the tab bar is an index. Day and Night are two sets of the same custom properties; the page is Day (D380).

**Key Characteristics:**
- Paper ground (`#f8f3ea`), near-black ink (`#1d1914`), a serif for words, a sans for figures, tabs, chips and tables.
- Four problem levels, each a word, a shape and a colour together; never a colour alone.
- Every tab starts with the legend of all four levels; every panel carries a hint.
- Missing data is written as missing.
- Day (the default) and Night by swapping custom properties, nothing else; a small switch in the masthead picks, and print is Day.
- The address that was scanned is the large line of the masthead, with the run in one line of numbers under it.
- One source for the look: `packages/report/src/html/theme.ts`. `css.ts` writes no colour literal.

## Colors

The tokens are CSS custom properties `--sj-<name>` on `:root`, written from `theme.ts`. The values named plainly in this section are **Day**, the default palette (`THEME.light`); the `-dark` values are **Night** (`THEME.dark`), and `:root[data-mode="night"]`, on screen only, replaces the values and changes no rule. The page element is written `data-mode="day"`; the one script, in the head, sets `night` before the body exists when the reader stored it (`localStorage` key `sj-report-mode`, values `day` and `night`, read and written inside `try`, since a `file:` page or a private window may refuse storage), so there is no flash of Day. Nothing follows the computer's `prefers-color-scheme`: Day is the default whatever the computer says (owner, 2026-12-20, D380). A test fails on a colour literal outside the theme.

**Day measured.** Every text colour and every state colour is at least 4.5:1 against both the ground and the surface (lowest 5.39, `pass` on the surface), `bg` on `ink` 15.81, `bg` on `must` 6.16 (the inverted pairs of a flag, a problem mark and the pressed switch), the focus ring 15.81 on the ground and 14.34 on the surface. Night: lowest 6.88 (`ignored` on the surface), `bg` on `ink` 15.22, `bg` on `must` 8.95, focus 15.22 and 13.74. Every mark that carries meaning (level and verdict icons, the band's edge and marker, the border of a control) is one of those colours, so it is at least 3:1 (WCAG 1.4.11). The one colour under that is the hairline `line` (1.50 on the Day ground, 1.47 on the Night ground): it is a rule between rows and around cards, never the only carrier of a meaning, so it is decoration and not a 1.4.11 mark. Measured by `packages/report/test/theme.test.ts` for the tokens and, on the built page, by a walk of every text node and every SVG mark of the five reference reports on all seven tabs in both modes (the lowest computed ratio on the page was 5.79 in Day and 7.30 in Night, none below its bar); the axe colour-contrast rule runs on every tab in both modes in `report-dogfood.browser.test.ts`.

### Neutral
- **Paper** (#f8f3ea, `--sj-bg`): the page. Dark: **Lamp Black** (#16130f).
- **Surface** (#efe8da, `--sj-surface`): cards, callouts, code blocks, a hint bubble. Dark: #221d17.
- **Ink** (#1d1914, `--sj-ink`): type, rules, the selected tab and its underline, focus outlines. Dark: **Warm Paper** (#f0e8da).
- **Muted** (#574e42, `--sj-muted`): secondary text, table heads, inactive tabs, notes. Dark: #b5aa98.
- **Line** (#d3c8b3, `--sj-line`): hairlines between rows, card borders, thumbnail borders. Dark: #3a3226.

### Levels (word, shape and colour, always together)
- **Must fix** (octagon, #ad2809, dark #ff9a7a): a gating finding.
- **Should fix** (triangle, #7a5000, dark #e8b85c): not gating; severity critical, high or medium.
- **Worth a look** (diamond, #17566a, dark #7fc3d4): severity low or info.
- **Ignored** (ring, #625a4e, dark #b0a591): suppressed.

### Verdict and status
- **Passed** (#2a6a2c, dark #8bd08a), **Failed** (#a3260a, dark #ff9a7a), **Incomplete** (#69488a, dark #c8abe6; a run that crashed or did not finish has not found a result, so it is not the fail colour).
- **AI** (#3a47b0, dark #a9b4ff): the badge and the border of an AI item. AI items have their own scale and never take a level colour.

### Named Rules
**The Word-Shape-Colour Rule.** A level is never told by colour alone: its word, its icon shape and its colour appear together, on every chip, in the legend and in the fix list. The legend lists all four levels, in ink, at the top of every tab, even when a level has no findings.

**The Real Limit Rule.** A limit is drawn only where a real source gives it: a spec budget, a configured threshold, or a Core Web Vitals limit (LCP 2500 ms, CLS 0.1, INP 200 ms, TTFB 800 ms). A metric with no source gets no limit.

**The Missing Is Missing Rule.** A value that was not collected reads `not measured` or `not recorded`, never 0 and never blank. An AI review that was never recorded says so.

**The Level Is Not The Verdict Rule.** The verdict (Passed, Failed, Incomplete) is the run's exit; a level belongs to one finding. A Passed run can hold Should fix items, and a secret in a page is Should fix with a callout, also on a Passed run.

## Typography

**Word face:** "Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif. A system stack: nothing can be fetched offline.
**Figure face:** ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif, for figures, tabs, chips, table text, check ids and route names, so a digit always reads as a digit.
**Code face:** ui-monospace, SFMono-Regular, Menlo, Consolas, monospace at 0.86em, for URLs, selectors and HTML.

Tabular figures on for the whole page. Body is 1rem / 1.45.

### Hierarchy
- **Brand** (700, 2.1rem, -0.01em, serif): `smokejumper`, centred in the masthead (1.5rem on a phone).
- **Headline** (700, 2.35rem / 1.12, -0.015em, serif, at most 24 characters wide): the Overview sentence (1.6rem on a phone).
- **Verdict word** (700, 0.95rem, 0.2em, uppercase, figure face): Failed, Passed or Incomplete, beside a 3.4rem icon (2.4rem on a phone).
- **Panel heading** (700, 1.25rem, italic, serif) over a one-pixel ink rule; a hint sits at its right.
- **Fix title** (700, 1.25rem); the rank number is 2.3rem italic, muted.
- **Tab** (600, 0.92rem, figure face); selected is ink with a 2px ink underline.
- **Chip** (700, 0.84rem, figure face) in its level colour, preceded by its icon.
- **Counts line** (italic, 1.02rem, muted) under the headline.

## Layout

One centred column, max width 1100px, side padding 40px (16px at 720px and below). The masthead is centred: the brand, an italic run line (hidden at 720px and below), then a 3px double ink rule.

**Masthead, 0.3.0 build (D380).** Directly under the title: the address that was scanned, a small caption and then the address in the large type of the masthead (24px, 18px on a phone), a link in a new tab when it is an `http` or `https` address and plain text otherwise, broken anywhere, cut to two lines with its whole text in its `title`, and `not recorded` when the report holds none; in front of the address the icon of the site at 24px (18px on a phone) or a neutral globe in the muted ink, and under it one line of the site's own words, muted, in quotes and cut at the end of the line (D543); then one line of the run in numbers, in ink, with a dot between them: URLs visited, routes, screen sizes, checks, Must fix, Should fix (fixes, as the Findings tab counts them: one defect on 20 routes is one), how long it took, and when it started. At the right, the Night mode switch (a button with `aria-pressed`, hidden until the script runs, not printed), the verdict stamp and the run reference; on a phone they sit in one row under the stats, with the command left out (it is in Run details). The verdict and the first fix stay on the first screen at 1280x800 and 390x844, also with an address of about 750 characters (measured by `report-page.browser.test.ts`). The tab strip is centred under a 1px line (it scrolls sideways on a phone). Under the tabs, the legend of the four levels, then the active section.

The Overview is a `stack`: the health block (headline, counts, the speed line and the AI line), the fix list (4 shown, then "Show N more on Findings"), the issues by kind and by route side by side from 720px, the secret callout, and then limits, AI status and run details in a row of three. On a Passed run with a leaked secret the callout is lifted above the fix list. Measured on the M3 mock, that puts its bottom at 736px on 1280x800 (inside the fold) and at 915px on 390x844 (outside it, 71px over); the phone rule below is what brings it to 828px (D320 (8)). Findings are `cards`, one per finding, in a grid of 22rem-wide columns. Performance is a `table` (the vitals as bordered cells, the slow rules and the tips below). Routes: problem routes first as rows with a width mark per screen size and a 180px thumbnail, clean routes folded.

Tables sit in a scroll box that scrolls sideways inside itself, so the page never scrolls sideways. A long URL or selector breaks anywhere; a word in a table cell does not. The M3 mock broke this rule: its issues-by-kind table is 453px wide at 390px, in no scroll box, so the mock page scrolled sideways (measured); the rebuild must not.

**Phone (max-width 720px):** one column; the run line is hidden; the legend is the four level chips (icon and word) in two columns with the AI item on its own row, and no line of meaning; the secret callout lists one entry, and the count is on lines it already has, at every width: the heading reads "N secrets exposed" and the link "See all N on Findings" when N is more than 1 (one entry: "A secret is exposed" and "See where"), so a phone reader is told of every leaked secret and no line is added (D320 (8)); the issues-by-kind table scrolls inside its own box; the headline and the verdict icon shrink; the Overview blocks stack. The picked mock used one level per line with a short line each; measured at 390x844 that leaves the first fix at 858px and the callout at 915px, over the 844px fold, so this rule replaces it (D320 (8)). Measured on a CSS probe of the mock (Overview tab only): first fix 819 and 818, callout 828, page width 390. The cold read was not run on the new phone legend.

**Print:** every tab shows, stacked with its title; hints, the glossary, the tab strip and the copy buttons are hidden. A closed `<details>` hint does not print.

**Night:** `data-mode="night"` on the page element swaps the custom properties; no other rule changes. **Print:** always Day, because the Night rule is inside `@media screen`.

## Elevation & Depth

None. No `box-shadow`, no blur, no transition or animation, no decorative gradient. Depth is rules and tint: a double rule under the masthead, a one-pixel ink rule over each panel heading, one-pixel lines between rows and around cards, and the surface colour behind a card, a callout, a code block and a hint. `border-radius: 0` and `box-shadow: none` appear only to reset native controls. Focus is a 2px solid outline (`--sj-focus`) with a 2px offset.

**The Tint Card Rule.** If a surface needs separating, add a rule, space or the surface colour; never a shadow or a corner. A hatched fill is allowed only where it carries meaning (the poor band of a vital), so the band is read by its pattern as well as its colour.

## Shapes

Square. Every box has a 0 radius: cards, callouts, controls, thumbnails, badges. The level icons are 16 by 16 and differ in silhouette (octagon, triangle, diamond, ring) so a level reads without colour. The verdict icons are a ring with a tick (passed), a ring with a cross (failed) and a half-filled ring (incomplete); the AI icon is a four-point spark.

## Components

### Level chip and legend
The icon, then the word, in the level colour (ink in the legend). The legend is a wrapping row on a desktop, each level with its line of meaning, and on a phone the four chips in two columns with no line of meaning (see Layout, Phone).

### Verdict
The icon and the small uppercase word, then the headline. Failed, Passed and Incomplete take their own colour.

### Fix list
A numbered list: the rank, the title with a chip and a size, where it is, why it matters and what to do. Must fix first, then Should fix, ordered by severity.

### Callout
A surface block with a 3px top rule and a 1px bottom rule in the Should fix colour, an icon, a heading and the rule it came from. It is the security callout when a secret leaked.

### Cards
A finding on the surface colour with a 1px line border: the chip, the title, the category and the count, then where, why and what to do, the evidence (a 180px thumbnail, a closed list of URLs with a Copy button, the code in a surface block) and the links.

### Tabs and hints
Real `<a href="#id">` links, so the strip is an index with no script. Two AI tabs carry an AI badge. Every panel holds a hint, an "i" in a closed `<details>`.

### AI items
AI badge in the AI colour, one border in the same colour, and a state sentence (ran, ran and found nothing, rules judged only, not run with the reason, or "not run (no review was recorded for this run)"). They never use a level chip.

### Tables
Collapsed borders, 1px line rules, muted column heads (700, 0.8rem), figure face.

## Do's and Don'ts

### Do:
- **Do** write the level as word, shape and colour together, and show the legend of all four levels on every tab.
- **Do** take every colour from a custom property written from `theme.ts`; the dark scheme only swaps their values.
- **Do** write missing data as `not measured` or `not recorded`.
- **Do** set figures, tabs, chips and tables in the figure face and words in the serif.
- **Do** keep the page one offline file: inline CSS, one inline script (in the head, so a stored Night is set before the first paint) allowed by its sha256 in the CSP, `img-src 'self' file: data:`, no network.
- **Do** keep every section readable with no script, and every section visible in print.
- **Do** escape all tested-page text, and link evidence only when `isRunPath` accepts its path.
- **Do** put the verdict and the first fix above the fold at 1280x800 and at 390x844 (on a Passed run with a leaked secret, the verdict and the callout). Met by the M3 mock at 1280x800 (measured); at 390x844 it is met only with the phone rule of Layout (measured on a CSS probe of the mock, not on a built page; Task 15's fold test is the check).

### Don't:
- **Don't** use a radius, a shadow, a blur, a transition, an animation or a decorative gradient.
- **Don't** tell a level by colour alone, or give an AI item a level chip.
- **Don't** invent a limit, or show a limit for a metric with no source.
- **Don't** show a missing value as 0 or as empty.
- **Don't** use equal-weight number tiles or decorative charts.
- **Don't** fetch fonts, scripts or images, or add a second inline script.
- **Don't** write a colour literal, a font name or a layout number in a tab module or in `css.ts`; they come from `theme.ts`.
- **Don't** let a table widen the page; the scroll box owns its overflow.
