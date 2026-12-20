import { THEME, themeCss } from './theme';

/**
 * The legend's marks. With the whole legend on every page (`all`) a mark is in ink: a green run then shows nothing in the Must fix colour
 * (the level of a finding is coloured where there is a finding). With only the levels present, each mark has its level's colour.
 */
const LEGEND_COLOURS =
  THEME.layout.legend === 'all'
    ? '[data-part="legend"] [data-level]{color:var(--ink)}'
    : (['must', 'should', 'look', 'ignored'] as const).map((level) => `[data-part="legend"] [data-level="${level}"]{color:var(--sj-${level})}`).join('\n');

/**
 * The page's stylesheet. It holds no colour of its own: every colour is a token of `THEME` (`theme.ts`), written once by
 * `themeCss` as `--sj-<token>` for the light scheme and again for the dark one. The short names below (`--ink`, `--hair`, ...)
 * are the names the rules were written with; each one is another name for a theme token. No radius, shadow, gradient or
 * motion; `border-radius:0` and `box-shadow:none` appear only on native controls.
 */
export const CSS = `
${themeCss(THEME)}
:root{--ground:var(--sj-bg);--ink:var(--sj-ink);--muted:var(--sj-muted);--hair:var(--sj-line);--track:var(--sj-surface);--band:var(--sj-line);--band-edge:var(--sj-muted);--crit:var(--sj-must);--on-crit:var(--sj-bg)}
*{box-sizing:border-box}
/* an author rule such as .tools{display:flex} would beat the browser's [hidden]; the print rule below shows the sections again */
[hidden]{display:none!important}
/* with the script the tab bar names the section on screen, so the title is not read twice; print stacks every section and needs it */
@media screen{.js .tab-title{display:none}}
body{font:15px/1.4 "Gill Sans","Segoe UI","Helvetica Neue",Candara,sans-serif;font-variant-numeric:tabular-nums;margin:0 auto;padding:0 56px;max-width:1600px;color:var(--ink);background:var(--ground);overflow-wrap:anywhere}
/* Gill Sans draws a 1 like an I or an l, so figures and check ids (a11y, 1440 px, 1m 16s) use a face with a distinct 1; words and headings keep Gill Sans */
.fig,.adv b,.m .n,.specimen dd,.verdict span,.tabs a b,.g th small,.totals dd,#findings td:nth-child(3),.r .pass b{font-family:"Segoe UI","Helvetica Neue",Arial,sans-serif}
:focus-visible{outline:2px solid var(--sj-focus);outline-offset:2px}
a{color:var(--ink)}
code{font-family:"SF Mono",ui-monospace,Menlo,monospace;font-size:.9em;word-break:break-all}
pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:4px 0}
.muted{color:var(--muted)}
/* .vh is absolute: a scroll box that holds one (.tabs, .scroll) is positioned, or the hidden text widens the page */
.vh{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
button,input,select{border-radius:0;box-shadow:none;font:inherit;color:inherit}
.top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:16px 36px;padding:30px 0 18px;border-bottom:3px solid var(--ink)}
.ident{min-width:0}
.mark{margin:0;font-size:22px;font-weight:700;letter-spacing:.02em}
h1{margin:4px 0 0;font-size:44px;font-weight:300;letter-spacing:-.01em;line-height:1.1}
.specimen{display:grid;grid-template-columns:repeat(4,auto);justify-content:start;gap:6px 36px;margin:14px 0 0;font-size:16px}
.specimen div{min-width:0}
.specimen dt{font-size:12px;font-weight:400;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.specimen dd{margin:0}
.specimen code{font:inherit;word-break:normal;overflow-wrap:anywhere}
.verdict{display:flex;align-items:center;gap:14px;margin:0;padding:10px 20px;border:3px solid var(--ink);color:var(--ink);font-weight:700}
.verdict strong{font-size:46px;line-height:1;letter-spacing:.04em}
.verdict span{font-size:15px;font-weight:600;line-height:1.3}
.verdict-fail{border-color:var(--sj-fail);color:var(--sj-fail)}
.verdict-pass{border-color:var(--sj-pass);color:var(--sj-pass)}
.verdict-incomplete{border-color:var(--sj-incomplete);color:var(--sj-incomplete)}
.tabs{position:relative;border-bottom:1px solid var(--hair);margin-top:14px}
.tabs ul{display:flex;gap:4px;list-style:none;margin:0;padding:0}
.tabs a{display:block;padding:12px 20px 9px;font-size:17px;color:var(--muted);text-decoration:none;border-bottom:3px solid transparent}
.tabs a[aria-selected="true"]{color:var(--ink);font-weight:600;border-bottom-color:var(--ink)}
.tabs a b{margin-left:6px;font-size:14px;font-weight:600}
.tabs a .tab-c{margin-left:6px;font-size:13px;font-weight:600;white-space:nowrap}
/* the key to the marks: one line of chips, each a level's shape, word and colour; under 720 px the short line replaces the long one */
[data-part="legend"] ul{display:flex;flex-wrap:wrap;gap:6px 18px;list-style:none;margin:0;padding:10px 0 4px;font-size:13px;color:var(--muted)}
[data-part="legend"] li{display:flex;align-items:center;gap:8px}
[data-part="legend"] [data-level]{display:inline-flex;align-items:center;gap:6px;font-weight:600;white-space:nowrap}
[data-part="legend"] svg{flex:none;fill:currentColor}
${LEGEND_COLOURS}
[data-part="legend"] .lg-ai{color:var(--sj-ai)}
[data-part="legend"] .lg-short{display:none}
@media (max-width:719px){
[data-part="legend"] .lg-line{display:none}
[data-part="legend"] .lg-short{display:inline}
[data-part="legend"] ul{gap:2px 12px;padding-top:6px;font-size:12px}
[data-part="legend"] .lg-ai{flex-basis:100%}
}
.tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:10px 0}
.tools input,.tools select{min-width:0;padding:6px 8px;border:1px solid var(--ink);background:var(--ground)}
.tools input{flex:1 1 14rem;max-width:26rem}
main{margin-top:8px}
.tab-title{margin:30px 0 4px;font-size:22px;font-weight:300;letter-spacing:-.01em;line-height:1.2}
h2{display:flex;justify-content:space-between;gap:12px;margin:26px 0 8px;padding-bottom:6px;border-bottom:1px solid var(--ink);font-size:13px;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
h2 span{font-size:14px;font-weight:500;letter-spacing:.04em;text-transform:none;color:var(--muted)}
.scroll{position:relative;overflow-x:auto;margin-top:8px}
table{border-collapse:collapse;width:100%;min-width:44rem}
caption{text-align:left;font-weight:600;padding:4px 0}
th,td{padding:8px 6px;text-align:left;vertical-align:top;font-size:.9rem;border-bottom:1px solid var(--hair)}
th{font-size:12px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px}
dt{font-weight:600}
dd{margin:0;min-width:0;overflow-wrap:anywhere}
.flag{display:inline-block;width:30px;height:30px;line-height:26px;text-align:center;font-size:17px;font-weight:700;border:2px solid var(--ink);color:var(--ink);background:var(--ground)}
.flag-c{background:var(--crit);border-color:var(--crit);color:var(--on-crit)}
.nowrap{white-space:nowrap}
.review-text{min-width:11rem;overflow-wrap:break-word}
/* Overview: the gating results beside the page metrics. min-width:0 lets a scroll box shrink to its column instead of widening the page */
.cols>div{min-width:0}
.g{min-width:0}
.g th,.g td{padding:14px 6px}
.g th:first-child,.g td:first-child{width:56px;white-space:nowrap}
.g code{word-break:normal;overflow-wrap:break-word}
/* A word in a table is never split by the page's overflow-wrap:anywhere or the break-all of code: a cell takes the width of its longest word and the table scrolls in its box.
   Only the message cells of Findings and the other free-text cells keep breaking anywhere, for their long selectors and URLs. */
th,.m td,.net td,#findings td:not(:nth-child(5)),#performance td:first-child,#routes td:first-child,#review td:first-child{overflow-wrap:normal}
.m code,.net code,#findings td:not(:nth-child(5)) code,#performance td:first-child code,#routes td:first-child code,#review td:first-child code{word-break:normal;overflow-wrap:normal}
/* the Overview alone lets a long route break anywhere, to shrink to what its values leave it */
#overview .m code{overflow-wrap:anywhere}
.g small{display:block;margin-top:2px;font-size:14px;font-weight:400;letter-spacing:0;text-transform:none;color:var(--muted)}
.g code{font-size:15px}
.g small code{font-size:13px;color:var(--muted)}
.g tbody th{min-width:9rem;font-size:15px;font-weight:600;letter-spacing:0;text-transform:none;color:var(--ink)}
.m{min-width:38rem}
.m th,.m td{padding:7px 4px}
.m tbody th{min-width:6.5rem;font-size:15px;font-weight:600;letter-spacing:0;text-transform:none;color:var(--ink)}
.m thead th[colspan]{padding-left:10px}
/* a band is a thin strip centred in its cell, as in the comp (12 px track, 20 px marker), whatever the height of the row; a cell with no range holds nothing and draws no track */
.m .b{position:relative;width:76px;min-width:76px;padding:0}
.m .b:not(:empty)::before{content:"";position:absolute;left:0;right:0;top:50%;height:12px;margin-top:-6px;background:var(--track)}
.m .b i{position:absolute;left:0;top:50%;height:12px;margin-top:-6px;background:var(--band);border-right:1px solid var(--band-edge)}
.m .b b{position:absolute;top:50%;height:20px;margin-top:-10px;width:4px;margin-left:-2px;background:var(--ink)}
.m .b b.h{width:6px;margin-left:-3px;outline:2px solid var(--ground)}
.m .n{text-align:right;white-space:nowrap;font-weight:600}.m .n small{display:block;white-space:normal;font-size:12px;font-weight:400;color:var(--muted)}
.m .f{width:30px;padding:7px 2px;text-align:center}
.m .flag{width:24px;height:24px;line-height:20px;font-size:14px}
.adv{display:flex;gap:14px;align-items:baseline;margin:26px 0 0;padding-top:10px;border-top:1px solid var(--ink)}
.adv>a{flex:none;white-space:nowrap}
.adv .flag{flex:none;width:26px;height:26px;line-height:22px;font-size:15px}
.legend{margin:16px 0 0;font-size:14px;color:var(--muted)}
.legend span{white-space:nowrap}
.legend .sw{display:inline-block;width:30px;height:10px;background:var(--band);border-right:1px solid var(--band-edge)}
.legend .mk{display:inline-block;width:4px;height:14px;vertical-align:middle;background:var(--ink)}
.legend b{font-weight:700}
/* Findings: the controls the script shows, the sortable head and the row cells */
.filters{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:10px 0}
.filters select{min-width:0;max-width:100%;padding:6px 8px;border:1px solid var(--ink);background:var(--ground)}
.filters button{padding:6px 12px;border:1px solid var(--ink);background:var(--ground);cursor:pointer}
.filters .check{display:flex;align-items:center;gap:6px}
#f-status{flex:1 1 12rem;margin:0;color:var(--muted)}
#findings th button{padding:0;border:0;background:none;font:inherit;letter-spacing:inherit;text-transform:inherit;text-align:left;cursor:pointer}
#findings th[aria-sort="ascending"] button::after{content:" \\2191"}
#findings th[aria-sort="descending"] button::after{content:" \\2193"}
#findings td:first-child{white-space:nowrap}
#findings td small{display:block;margin-top:2px;font-size:14px;color:var(--muted)}
.shot{margin-top:6px}
.shot summary{cursor:pointer}
.shot img{display:block;width:240px;max-width:100%;height:auto;margin-top:6px;border:1px solid var(--hair)}
/* Routes: a line per page pass, and thumbnails that hold their box (120 by 80) before the lazy image loads, so the row keeps its height */
.r{min-width:60rem}
.r tbody th small{display:block;margin-top:2px;font-size:13px;font-weight:400;letter-spacing:0;text-transform:none;color:var(--muted)}
.r .pass{display:block;margin-bottom:6px;font-size:14px;white-space:nowrap}
.r .pass b{display:inline-block;min-width:3.2ch;font-weight:700}
.r .pass .flag{width:22px;height:22px;line-height:18px;font-size:13px;vertical-align:middle}
.thumb{display:inline-block;margin:0 6px 4px 0;line-height:0;vertical-align:top}
.thumb img{display:block;width:120px;height:80px;object-fit:cover;object-position:top;border:1px solid var(--hair);background:var(--track)}
/* Network: a line per page pass; the lists of calls sit tight in their cells */
.net{min-width:62rem}
.net td ul{margin:0;padding-left:1.3em}
.net details summary{cursor:pointer}
.by-check{margin:8px 0}
.totals{margin:8px 0}
@media (min-width:900px){
.cols{display:grid;grid-template-columns:600px 1fr;gap:48px}
/* the search and the width sit at the right of the tab bar, on the row of the tabs; narrow screens keep them stacked under it */
.tabs{display:flex;flex-wrap:wrap;align-items:flex-end}
.tools{flex-wrap:nowrap;margin-left:auto;padding:6px 0}
.tools input{flex:none;width:14rem}
}
footer{margin-top:40px;padding:12px 0;border-top:1px solid var(--hair)}
footer p{margin:0}
@media (max-width:899px){
body{padding:0 16px}
.top{padding:14px 0 12px;gap:10px}
.mark{font-size:18px}
h1{font-size:28px}
.specimen{grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 16px;margin-top:8px;font-size:14px}
.specimen dt{font-size:11px}
.verdict{padding:4px 12px;gap:10px}
.verdict strong{font-size:28px}
.verdict span{font-size:14px}
.tabs{overflow-x:auto;margin-top:10px}
.tabs ul{flex-wrap:nowrap}
.tabs a{padding:8px 9px;font-size:15px;white-space:nowrap}
.tabs a .tab-c{margin-left:4px;font-size:12px}
.tab-title{margin:14px 0 0;font-size:18px}
h2{margin-top:12px}
/* the head of the gating table is read by a screen reader and not drawn: three narrow columns would wrap it letter by letter */
.g thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
.g th:first-child,.g td:first-child{width:40px;padding-right:0}
.g th,.g td{padding:8px 6px}
.g tbody th{min-width:7rem}
}
/* Phone rules of the finish review, on screen only: a printed page is as narrow, and wants its bands and no arrow. */
@media screen and (max-width:899px){
/* the strip scrolls sideways; the script sets .more while there is more to the right, and a solid arrow then stays at the right edge of the visible strip (no gradient, no motion).
   The arrow takes no room in the strip: its negative margin (its width plus the 4 px gap) cancels its box, so the strip is as wide as its tabs, scrolls only when the tabs do not fit,
   and the arrow lies over the end of the last tab only while there is more to scroll to; at the end of the scroll it is transparent. The box is 28 px wide and always there; it takes no pointer events, so a tap on the last tab reaches the tab */
.tabs ul{width:max-content;min-width:100%}
.tabs ul::after{content:"›";content:"›" / "";position:sticky;right:0;pointer-events:none;flex:none;display:flex;align-items:center;justify-content:center;width:28px;margin-left:-32px;border-left:1px solid transparent;background:transparent;color:transparent;font-size:22px;line-height:1}
.tabs.more ul::after{border-left-color:var(--ink);background:var(--ground);color:var(--ink)}
/* the search and the width stay on one line under the tabs: a wider fallback face (a computer with none of the named faces) put the width on a line of its own */
.tools{flex-wrap:nowrap}
.tools input{flex:1 1 0;max-width:none}
.tools select{flex:none}
/* the result of a gating row is its first three lines here, so the first row and its evidence links fit the first screen in any face; the whole text is one tap away in Findings */
.g td small:first-of-type{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
/* the metrics keep their grid, so every heading stays over its values; the band cells shrink to nothing and draw nothing, and the table fits 358 px */
#overview .m{min-width:0}
#overview .m .b{width:0;min-width:0}
#overview .m .b::before,#overview .m .b i,#overview .m .b b{display:none}
#overview .m .n.muted{white-space:normal;font-size:12px;font-weight:400}
/* a column with no flag in it takes no width, so the route keeps room to read */
#overview .m .f:empty{width:0;padding:0}
/* a word of a heading, a note or "not recorded" is never split (the page allows a break anywhere, which cut "REQUESTS" and "recorded" into pieces); only the route may break */
#overview .m thead th,#overview .m .n{overflow-wrap:normal}
#overview .m thead th{padding-left:2px;padding-right:2px;font-size:11px;letter-spacing:.04em}
}
@media print{
.tab[hidden]{display:block!important}
.tools{display:none}
}
`;
