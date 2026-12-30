import { COMPARE_CSS } from './css-compare';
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
.fig,.m .n,.rs-summary dd,.rs-val,.verdict span,.tabs a b,.scanned-url,.stats,.mode{font-family:"Segoe UI","Helvetica Neue",Arial,sans-serif}
:focus-visible{outline:2px solid var(--sj-focus);outline-offset:2px}
a{color:var(--ink)}
code{font-family:"SF Mono",ui-monospace,Menlo,monospace;font-size:.9em;word-break:break-all}
pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:4px 0}
.muted{color:var(--muted)}
/* .vh is absolute: a scroll box that holds one (.tabs, .scroll) is positioned, or the hidden text widens the page */
.vh{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
button,input,select{border-radius:0;box-shadow:none;font:inherit;color:inherit}
.top{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:16px 36px;padding:30px 0 18px;border-bottom:3px solid var(--ink)}
.ident{flex:1 1 20rem;min-width:0}
.mark{margin:0;font-size:22px;font-weight:700;letter-spacing:.02em}
h1{margin:4px 0 0;font-size:44px;font-weight:300;letter-spacing:-.01em;line-height:1.1}
/* what was scanned, large, right under the title: a long address wraps anywhere and is clamped to two lines (its title holds the full text) */
.scanned{margin:12px 0 0}
.scanned-label{display:block;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.scanned-url,.scanned-none{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden;max-width:100%;font-size:24px;font-weight:600;line-height:1.2;overflow-wrap:anywhere;word-break:break-all;color:var(--ink)}
.scanned-none{font-weight:400;color:var(--muted)}
.scanned-at{display:flex;align-items:center;gap:8px;min-width:0}
.site-icon{flex:none;object-fit:contain;color:var(--muted)}
.site{margin:2px 0 0;font-size:14px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* the run in one line of numbers; plain ink, since a level colour belongs to a finding */
.stats{display:flex;flex-wrap:wrap;gap:2px 0;list-style:none;margin:8px 0 0;padding:0;font-size:15px}
.stats li:not(:last-child)::after{content:"\\00b7" / "";margin:0 .6em;color:var(--muted)}
/* the switch and the verdict share a column at the right of the title; on a phone they wrap under it */
.side{display:flex;flex-direction:column;align-items:flex-end;gap:10px;flex:none}
.mode{padding:5px 12px;border:1px solid var(--ink);background:var(--ground);color:var(--ink);font-size:14px;font-weight:600;cursor:pointer}
.send{display:flex;align-items:center;gap:6px 14px;margin:12px 0 0}
.send p{margin:0;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.send-open{flex:none;padding:7px 14px;border:1px solid var(--ink);background:var(--ink);color:var(--ground);font-size:14px;font-weight:600;text-decoration:none}
.mode[aria-pressed="true"]{background:var(--ink);color:var(--ground)}
.mode[aria-pressed="true"]::before{content:"\\2713" / "";margin-right:6px}
/* "How this run was set up" (v0.4): the facts in as many columns as fit, then one expander. A value, a key, a path and an address are text of the report
   and any length: each breaks anywhere and has min-width 0, so nothing widens the page; a state is a word in a box, never a colour. */
.rs-summary{display:grid;grid-template-columns:repeat(auto-fill,minmax(13rem,1fr));gap:10px 24px;margin:10px 0 0}
.rs-summary div{min-width:0}
.rs-summary dt{font-size:12px;font-weight:400;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.rs-summary dd{margin:0;overflow-wrap:anywhere}
.rs-screens{display:flex;flex-wrap:wrap;gap:0 14px;list-style:none;margin:0;padding:0}
.rs-screens li{min-width:0;max-width:100%}
.rs-change{margin:12px 0 0;font-size:14px;color:var(--muted)}
.rs-change code{word-break:normal;overflow-wrap:anywhere}
.rs-flag{white-space:nowrap}
.rs-all{margin:8px 0 0}
/* the arrow is a shape, so open and closed read without colour */
.rs-all>summary{display:flex;align-items:center;gap:8px;min-height:32px;font-weight:600;cursor:pointer;list-style:none}
.rs-all>summary::-webkit-details-marker{display:none}
.rs-all>summary::before{content:"\\25B8" / "";flex:none}
.rs-all[open]>summary::before{content:"\\25BE" / ""}
.rs-print{display:none}
.rs-body{margin:4px 0 0;padding:4px 14px 12px;background:var(--track);border:1px solid var(--hair)}
.rs-body h3,.rs-print h3{margin:16px 0 4px;font-size:15px;font-weight:700}
.rs-body h4,.rs-print h4{margin:12px 0 0;padding-bottom:3px;border-bottom:2px solid var(--hair);font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.rs-note{margin:2px 0 8px;font-size:13px;color:var(--muted)}
.rs-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 16px;margin:0}
.rs-facts div{display:contents}
.rs-facts dt{color:var(--muted)}
.rs-facts dd{margin:0;overflow-wrap:anywhere}
.rs-settings,.rs-flags,.rs-files,.rs-env,.rs-list{list-style:none;margin:6px 0 0;padding:0}
.rs-settings>li,.rs-flags li,.rs-files li{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;padding:5px 0;border-bottom:1px solid var(--hair)}
.rs-key{flex:1 1 11rem;min-width:0;font-weight:600;word-break:normal;overflow-wrap:anywhere}
.rs-val,.rs-path{flex:2 1 11rem;min-width:0;overflow-wrap:anywhere}
.rs-path,.rs-flags .rs-val{word-break:break-all}
.rs-val{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 14px}
.rs-read{min-width:0;overflow-wrap:anywhere}
.rs-list{display:flex;flex-wrap:wrap;gap:4px 6px;margin:0}
.rs-list li{min-width:0;padding:0 6px;border:1px solid var(--hair);overflow-wrap:anywhere}
.rs-raw,.rs-def{min-width:0;font-size:13px;color:var(--muted);overflow-wrap:anywhere}
.rs-def .rs-list{display:inline-flex}
.rs-doc{flex:1 0 100%;grid-column:1/-1;margin:0;font-size:13px;color:var(--muted)}
.rs-empty{color:var(--muted)}
.rs-tag{flex:none;padding:0 6px;border:1px solid var(--muted);font-size:12px;font-weight:600;white-space:nowrap}
.rs-settings>li[data-state="default"] .rs-tag{border-color:var(--hair);font-weight:400;color:var(--muted)}
.rs-st{flex:none;display:inline-flex;align-items:baseline;gap:8px;white-space:nowrap}
.rs-code{white-space:pre;font-weight:700}
.rs-env{display:flex;flex-wrap:wrap;gap:4px 8px}
.rs-env li{min-width:0;padding:1px 6px;border:1px solid var(--hair);overflow-wrap:anywhere}
@media (min-width:721px){
.rs-settings>li{display:grid;grid-template-columns:minmax(0,2fr) 5.5rem minmax(0,3fr)}
.rs-flags li{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr)}
.rs-files li{display:grid;grid-template-columns:10rem minmax(0,1fr)}
.rs-files li[data-part="run-setup-more"]{display:block}
.rs-tag{justify-self:start}
}
@media (max-width:720px){
.rs-summary{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px}
.rs-summary [data-fact="widths"],.rs-summary [data-fact="commit"],.rs-summary [data-fact="git-unknown"],.rs-summary [data-fact="base-url"],.rs-summary [data-fact="config-file"],.rs-summary [data-fact="run"]{grid-column:1/-1}
.rs-facts{grid-template-columns:minmax(0,1fr);gap:0}
.rs-facts dd{margin-bottom:6px}
.rs-val,.rs-path{flex-basis:100%}
}
.verdict{display:flex;align-items:center;gap:14px;margin:0;padding:10px 20px;border:3px solid var(--ink);color:var(--ink);font-weight:700}
.verdict strong{font-size:46px;line-height:1;letter-spacing:.04em}
.verdict span{font-size:15px;font-weight:600;line-height:1.3}
.verdict-fail{border-color:var(--sj-fail);color:var(--sj-fail)}
.verdict-pass{border-color:var(--sj-pass);color:var(--sj-pass)}
.verdict-incomplete{border-color:var(--sj-incomplete);color:var(--sj-incomplete)}
.tabs{position:relative;border-bottom:1px solid var(--hair);margin-top:14px}
.tabs ul{display:flex;gap:4px;list-style:none;margin:0;padding:0}
/* 12 px at the sides of a tab and 4 px before its count: with the Compare tab the eight tabs and their counts have to fit at 1280 px at this size of letter (20 px and 6 px did not) */
.tabs a{display:block;white-space:nowrap;padding:12px 12px 9px;font-size:17px;color:var(--muted);text-decoration:none;border-bottom:3px solid transparent}
.tabs a[aria-selected="true"]{color:var(--ink);font-weight:600;border-bottom-color:var(--ink)}
.tabs a b{margin-left:4px;font-size:14px;font-weight:600}
.tabs a .tab-c{margin-left:4px;font-size:13px;font-weight:600;white-space:nowrap}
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
/* a select is as wide as its longest option, and a screen may have a long name of the project's own */
.tools select{max-width:18rem}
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
/* A word in a table is never split by the page's overflow-wrap:anywhere or the break-all of code: a cell takes the width of its longest word and the table scrolls in its box.
   Only the other free-text cells keep breaking anywhere, for their long selectors and URLs. */
th,.m td,#performance td:first-child,#routes td:first-child,#review td:first-child{overflow-wrap:normal}
.m code,#performance td:first-child code,#routes td:first-child code,#review td:first-child code{word-break:normal;overflow-wrap:normal}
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
/* Findings: the controls the script shows, the sortable head and the row cells */
.filters{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:10px 0}
.filters select{min-width:0;max-width:100%;padding:6px 8px;border:1px solid var(--ink);background:var(--ground)}
.filters button{padding:6px 12px;border:1px solid var(--ink);background:var(--ground);cursor:pointer}
.filters .check{display:flex;align-items:center;gap:6px}
#f-status{flex:1 1 12rem;margin:0;color:var(--muted)}
/* Findings (the pick: cards): a level heading, a category line, and one card per finding on the surface colour with a 1 px line; no radius, no shadow.
   Colour comes from the tokens alone; a level is its shape and its word as well. */
#findings .intro{margin:6px 0 0;color:var(--muted)}
#findings .a11y-link{margin:8px 0 0}
#findings [data-level-group]{margin-top:26px}
#findings h3{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin:0 0 6px;font-size:15px}
#findings h3 [data-level]{display:inline-flex;align-items:center;gap:6px;font-weight:700;white-space:nowrap}
#findings h3 svg{flex:none;fill:currentColor}
#findings h3 [data-level="must"]{color:var(--sj-must)}
#findings h3 [data-level="should"]{color:var(--sj-should)}
#findings h3 [data-level="look"]{color:var(--sj-look)}
#findings h3 [data-level="ignored"]{color:var(--sj-ignored)}
#findings .lv-n{font-weight:700}
#findings .lv-l{font-weight:400;color:var(--muted)}
#findings h4{margin:14px 0 6px;font-size:13px;font-weight:600;letter-spacing:.1em;color:var(--muted)}
#findings .items{display:grid;gap:10px}
#findings article{min-width:0;padding:12px 14px;background:var(--track);border:1px solid var(--hair)}
#findings h5{margin:0 0 6px;font-size:17px;line-height:1.25}
#findings article p{margin:3px 0}
/* a word of a route or a selector is never split to fill a line; only one that is longer than the card breaks (the global code rule breaks anywhere) */
#findings article code{word-break:normal;overflow-wrap:anywhere}
#findings article p>b:first-child{display:inline-block;min-width:7.5rem;font-size:13px;font-weight:600;color:var(--muted)}
#findings .more{margin-top:8px}
#findings .more summary{cursor:pointer}
#findings .more dl{margin:8px 0 0}
#findings .more ul{margin:0;padding-left:1.3em}
#findings [data-part="urls"]{list-style:none;padding:0}
#findings [data-part="urls"] li{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;margin:2px 0}
#findings [data-copy]{padding:2px 10px;border:1px solid var(--ink);background:var(--ground);cursor:pointer}
#findings pre{margin:0}
/* a card of several pages (D414): what differs between them is swapped whole; in the list of the More fold the wrapper of one page takes no box of its own */
#findings .more dl>div{display:contents}
#findings .also,#overview .also{margin-top:8px}
#findings .also summary,#overview .also summary{cursor:pointer}
#findings .also ul,#overview .also ul{margin:6px 0 0;padding-left:1.3em}
#findings .also a,#overview .also a{display:inline-block;min-height:24px}
/* the Ignore button, its choices and the bar of the chosen findings (D413); the bar stays at the foot of the window while the tab scrolls */
#findings .ig,#findings .ig>span{display:flex;flex-wrap:wrap;gap:8px}
#findings .ig{margin-top:10px}
#findings .ig button,#findings .ig-bar button{padding:4px 12px;border:1px solid var(--ink);background:var(--ground);cursor:pointer}
#findings .ig-bar{position:sticky;bottom:0;z-index:1;margin-top:20px;padding:10px 14px;max-height:60vh;overflow:auto;background:var(--ground);border:2px solid var(--ink)}
#findings .ig-bar p{margin:4px 0}
#findings .ig-bar input{width:100%;max-width:40rem;padding:6px 8px;border:1px solid var(--ink);background:var(--ground)}
#findings .ig-bar code{display:block;word-break:break-all;margin-bottom:6px}
/* a control reached by keyboard is scrolled clear of the bar */
html:has(#findings .ig-bar:not([hidden])){scroll-padding-bottom:45vh}
.shot{margin-top:6px}
.shot summary{cursor:pointer}
.shot figure{margin:6px 0 0}
.shot a{text-decoration:none}
.shot img{display:block;width:auto;max-width:100%;height:auto;max-height:520px;border:1px solid var(--hair);color:var(--muted);font-size:.875rem}
.shot figcaption{margin-top:4px;color:var(--muted);font-size:.875rem}
/* Routes: one row per route on the surface colour, a box for each screen size of the run and thumbnails that hold their box (the theme's width, 3 to 2) before the lazy image loads, so the row keeps its height.
   Each picture has its width and state over it; the state is words and a glyph in a box (a tick, !, ? or a dash), so it reads without colour, and the Must fix colour is never used here. */
#routes [data-part="hint"]{margin:0 0 8px;color:var(--muted);font-size:14px}
#routes [data-part="checked"]{margin:6px 0 10px;font-weight:600}
#routes [data-part="tag-filter"]{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 12px}
#routes [data-part="tag-filter"] button{padding:4px 10px;border:1px solid var(--ink);background:var(--ground);cursor:pointer}
#routes [data-part="tag-filter"] button[aria-pressed="true"]{background:var(--ink);color:var(--ground)}
#routes [data-part="tag-filter"] button span{color:var(--muted)}
#routes [data-part="tag-filter"] button[aria-pressed="true"] span{color:var(--ground)}
#routes article{min-width:0;margin-top:10px;padding:12px 14px;background:var(--track);border:1px solid var(--hair)}
#routes [data-part="clean-routes"]{margin-top:14px}
#routes [data-part="clean-routes"]>summary{cursor:pointer;font-weight:600}
#routes .head{display:flex;flex-wrap:wrap;align-items:center;gap:4px 14px}
#routes .head a{font-size:17px;font-weight:600}
#routes .head code{word-break:normal;overflow-wrap:anywhere}
#routes [data-criticality]{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;white-space:nowrap}
#routes [data-criticality] svg{flex:none;fill:currentColor}
#routes [data-criticality="high"]{color:var(--sj-critHigh)}
#routes [data-criticality="low"]{color:var(--sj-critLow)}
#routes [data-ai-mark]{font-size:13px;color:var(--muted)}
#routes [data-ai-mark] b{color:var(--sj-ai)}
#routes article>small{display:block;margin-top:2px;color:var(--muted)}
#routes .status{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin-top:8px}
#routes [data-width-mark]{display:block;position:relative;margin-bottom:5px;padding-left:24px;font:13px/1.35 "Segoe UI","Helvetica Neue",Arial,sans-serif;color:var(--ink)}
#routes [data-width-mark]::before{content:"\\2713" / "";position:absolute;left:0;top:0;box-sizing:border-box;width:18px;height:18px;border:1px solid var(--muted);font-size:12px;font-weight:700;line-height:16px;text-align:center;background:var(--ground)}
#routes [data-mark="problem"]::before{content:"!" / "";border-color:var(--ink);background:var(--ink);color:var(--ground)}
#routes [data-mark="unchecked"]::before{content:"?" / "";border:2px dashed var(--ink);line-height:14px}
#routes [data-mark="redirected"]::before{content:"\\2192" / ""}
#routes [data-mark="skipped"]{color:var(--muted)}
#routes [data-mark="skipped"]::before{content:"\\2013" / "";border:2px dotted var(--muted);line-height:14px}
#routes .items{color:var(--muted)}
#routes .items a{color:var(--ink)}
#routes .sizes{display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px 14px;margin-top:10px}
#routes .sizes>div{width:${THEME.layout.thumbWidth}px;max-width:100%}
@media (max-width:720px){
#routes .sizes{gap:12px 10px}
#routes .sizes>div{width:calc(50% - 5px)}
#routes .thumb,#routes .thumb img{width:100%}
}
#routes .more{margin-top:8px}
#routes .more summary{cursor:pointer}
#routes .more p{margin:4px 0}
#routes [data-spec-fact="reviewed"]{color:var(--muted)}
#routes [data-field="urls"] [data-part="urls"]{list-style:none;margin:4px 0;padding:0}
#routes [data-field="urls"] li{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;margin:2px 0}
#routes [data-copy]{padding:2px 10px;border:1px solid var(--ink);background:var(--ground);cursor:pointer}
#routes [data-part="journeys"] h2{margin-top:30px}
.thumb{display:inline-block;line-height:0;vertical-align:top}
.thumb img{display:block;width:${THEME.layout.thumbWidth}px;height:${Math.round((THEME.layout.thumbWidth * 2) / 3)}px;max-width:100%;object-fit:cover;object-position:top;border:1px solid var(--hair);background:var(--track)}
/* Network, Review and Anomalies: the hint under a heading, the problem rows, the state block and the coverage lines */
#network [data-part="hint"],#review [data-part="hint"],#anomalies [data-part="hint"]{margin:0 0 8px;color:var(--muted);font-size:14px}
#network .netrows{list-style:none;margin:10px 0 0;padding:0}
#network .netrows>li{margin-top:10px;padding:10px 14px;background:var(--track);border:1px solid var(--hair)}
#network .netrows p{margin:2px 0}
#network .nr-kind{font-weight:700}
#network [data-part="network-clear"],#network [data-part="network-totals"]{margin:10px 0 0}
/* the folds of the requests: the table scrolls in its own box, so the address and the reason keep a width a reader can read */
#network details{min-width:0;margin-top:8px}
#network summary{cursor:pointer;min-height:24px}
#network .netrows .muted>a,#network .net-page a{display:inline-block;min-height:24px}
#network .net-page{min-width:8rem}
#network .net-page code{white-space:nowrap}
#network .net-addr{min-width:12rem}
#network .net-why{min-width:18rem;overflow-wrap:break-word}
#review [data-part="review"] p,#anomalies [data-part="analysis"] p{margin:4px 0}
#review [data-part="review"]>p:first-child,#anomalies [data-part="analysis"]>p:first-child{font-size:18px;line-height:1.35}
#review .how,#anomalies .how,#review .cov{margin:8px 0 0;padding-left:1.3em}
#review .how li,#anomalies .how li,#review .cov li{margin:4px 0;color:var(--muted)}
#review .cov li{color:inherit}
#review .small-things{margin-top:20px}
#review .small-things>summary{cursor:pointer;font-weight:700}
/* the user's instructions and the usability ideas (D595, D596): one block each, the AI's mark first */
#review .own{list-style:none;margin:8px 0 0;padding:0}
#review .own li{margin-top:10px;padding:10px 14px;background:var(--track);border:1px solid var(--hair)}
#review .own p{margin:4px 0 0}
#review .own li>p:first-child{margin:0}
#review .own li>p:first-child>b{color:var(--sj-ai)}
.small-print{display:none}
/* Review on a phone: a row is a block of its cells, stacked, so no words are a sideways scroll away. The column names are
   clipped, not removed, for a screen reader. */
.stack-narrow{display:none}
/* the pictures of a finding stand under its row, side by side; they belong to it, so no line is between them */
#review .stack tr:has(+.pics) td{border-bottom:0}
/* the kind may take two lines, at a space only, so that the evidence fits beside it */
#review .stack-findings td:nth-child(2){min-width:10.5rem;white-space:normal;overflow-wrap:normal}
#review .pics .shots{display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:0}
#review .pics figure{max-width:340px;margin-top:0}
#review .pics details figure{margin-top:6px}
#review .pics img{max-height:420px}
#review .points{margin:0;padding-left:1.3em}
#review .points li{margin:0 0 14px}
#review .points p{margin:4px 0}
#review .marked,#overview .marked{position:relative;display:block;width:340px;max-width:100%;overflow:hidden;border:1px solid var(--hair)}
#review .marked img,#overview .marked img{position:absolute;max-width:none;max-height:none;border:0}
#review .marked i,#overview .marked i{position:absolute;box-sizing:content-box;margin:-4px;padding:2px;border:2px solid var(--crit);outline:2px solid var(--ground)}
@media screen and (max-width:899px){
#review table.stack{display:block;min-width:0}
#review table.stack caption,#review table.stack tbody{display:block}
#review table.stack thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
#review table.stack tr{display:flex;flex-wrap:wrap;column-gap:10px;margin-top:10px;padding:10px 14px;background:var(--track);border:1px solid var(--hair)}
#review table.stack td{flex:0 0 100%;min-width:0;padding:2px 0;border:0;white-space:normal;overflow-wrap:anywhere}
#review table.stack td code{word-break:break-all;overflow-wrap:anywhere}
#review table.stack td:empty{display:none}
#review table.stack td p{margin:4px 0 0}
#review table.stack .stack-wide{display:none}
#review table.stack .stack-narrow{display:block}
/* a suggestion: its title first, then route and kind on one line where they fit */
#review table.stack-findings td:nth-child(3){order:-2;font-size:1rem;font-weight:700}
#review table.stack-findings td:nth-child(-n+2){order:-1;flex:0 1 auto}
#review table.stack tr:has(+.pics){padding-bottom:4px;border-bottom:0}
#review table.stack tr.pics{margin-top:0;padding-top:4px;border-top:0}
#review table.stack-findings tr.pics td{order:0;flex:0 0 100%}
#review table.stack-findings td:nth-child(5)::before{content:"Evidence: " / ""}
/* a verdict: its invariant first, then route and verdict */
#review table.stack-verdicts td:nth-child(2){order:-2;font-weight:700}
#review table.stack-verdicts td:nth-child(1),#review table.stack-verdicts td:nth-child(3){order:-1;flex:0 1 auto}
#review table.stack-verdicts td:nth-child(4)::before{content:"Reason: " / ""}
#review table.stack-verdicts td:nth-child(5)::before{content:"Evidence: " / ""}
}
/* Performance: the verdict, the slow rows and the measures. A limit that went over is its word and its shape (a box that is filled, or has a fail flag) as well as a colour; the colours are tokens. */
#performance [data-part="hint"]{margin:0 0 8px;color:var(--muted);font-size:14px}
#performance .intro{margin:6px 0 0;color:var(--muted)}
#performance [data-part="perf-verdict"]{margin:20px 0 6px}
#performance [data-part="perf-verdict"] p{margin:2px 0}
#performance [data-part="perf-verdict"] strong{font-size:24px;line-height:1.2}
#performance [data-part="perf-verdict"][data-state="bad"] strong{color:var(--sj-fail)}
#performance [data-part="perf-verdict"] [data-part="hint"]{margin-top:6px}
#performance .note{margin:10px 0 0;padding:8px 12px;border-left:3px solid var(--muted)}
#performance .slowlist{list-style:none;margin:10px 0 0;padding:0}
#performance .slowlist>li{margin-top:10px;padding:10px 14px;background:var(--track);border:1px solid var(--hair)}
#performance .slowlist p{margin:4px 0}
#performance .nest{list-style:none;margin:6px 0 0;padding:0 0 0 18px;border-left:2px solid var(--hair)}
#performance .nest li{margin:4px 0}
#performance .sf{display:inline-block;margin-left:6px;padding:0 8px;border:1px solid var(--muted);font-size:13px;font-weight:600;white-space:nowrap}
#performance [data-slow="load"][data-band="fail"]>p>.sf,#performance [data-slow="request"][data-band="fail"]>.sf{border-color:var(--sj-fail);color:var(--sj-fail)}
#performance [data-slow="load"][data-band="warn"]>p>.sf,#performance [data-slow="request"][data-band="warn"]>.sf{border-color:var(--sj-should);color:var(--sj-should)}
#performance .bw{display:inline-flex;align-items:center;gap:6px;font-weight:600;white-space:nowrap}
#performance .bw::before{content:"\\2713" / "";font-size:12px}
#performance [data-band-word="needs-work"]::before{content:"!" / ""}
#performance [data-band-word="poor"]{padding:0 8px;background:var(--ink);color:var(--ground)}
#performance [data-band-word="poor"]::before{content:"!!" / ""}
#performance .bw-none{font-weight:400;color:var(--muted)}
#performance .bw-none::before{content:none}
#performance .pw{display:block;font-size:13px;font-weight:400;color:var(--muted)}
#performance .val{margin-left:4px}
#performance [data-part="perf-clean"]{margin-top:14px}
#performance [data-part="perf-clean"]>summary{cursor:pointer;font-weight:600}
#performance .glossary{margin:26px 0}
#performance .glossary>summary{cursor:pointer;font-weight:700}
#performance .glossary dl{display:grid;grid-template-columns:1fr;gap:10px;margin:10px 0}
#performance .glossary div{min-width:0}
@media (min-width:900px){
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
.verdict{padding:4px 12px;gap:10px}
.verdict strong{font-size:28px}
.verdict span{font-size:14px}
.tabs{margin-top:10px}
.tabs a{padding:8px 9px;font-size:15px}
.tabs a .tab-c{margin-left:4px;font-size:12px}
.tab-title{margin:14px 0 0;font-size:18px}
h2{margin-top:12px}
}
/* The strip of tabs, at every width on screen: a label never breaks, and tabs that do not fit (a phone, a laptop window beside an editor, a wide fallback face) scroll inside the strip. */
@media screen{
/* only the strip of the tabs scrolls, not the bar: the search and the width are outside it and hold still */
.tabs-wrap{position:relative;min-width:0;max-width:100%}
.tabs-strip{overflow-x:auto;scroll-padding-inline-end:32px}
/* the strip clips what sticks out of it, so a focus ring in it is drawn inside the tab */
.tabs :focus-visible{outline-offset:-3px}
.tabs ul{width:max-content;flex:none}
/* the arrow is a button over the right edge of the strip, there while the script finds more tabs to the right (it takes the pointer: a click scrolls the strip); a solid box, no gradient, no motion */
.tabs-next{position:absolute;top:0;right:0;bottom:0;width:28px;padding:0;border:0;border-left:1px solid var(--ink);background:var(--ground);color:var(--ink);font-size:22px;line-height:1;cursor:pointer}
}
@media screen and (min-width:900px) and (max-width:1199px){
.tabs a{padding:12px 9px 9px;font-size:16px}
.tabs a b,.tabs a .tab-c{margin-left:4px}
}
/* a laptop window: the eight tabs fit at 1280 px in a wide fallback face too (Linux with none of the named faces needs 38 px more than a Mac; this gives 48) */
@media screen and (min-width:1200px) and (max-width:1359px){
.tabs a{padding:12px 9px 9px}
}
/* Phone rules of the finish review, on screen only: a printed page is as narrow, and wants its bands and no arrow. */
@media screen and (max-width:899px){
/* the search and the width stay on one line under the tabs: a wider fallback face (a computer with none of the named faces) put the width on a line of its own */
.tabs ul{min-width:100%}
.tools{flex-wrap:nowrap}
.tools input{flex:1 1 0;max-width:none}
.tools select{flex:0 1 auto;max-width:55%}
}
/* Overview (D320): one block per question. Colour comes from the tokens alone; a level, a criticality and a verdict are each a shape and a word as well. */
#overview [data-level] svg,#overview [data-criticality] svg,#overview [data-part="verdict"] svg{flex:none;fill:currentColor}
#overview [data-level],#overview [data-criticality]{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;white-space:nowrap}
#overview [data-level="must"]{color:var(--sj-must)}
#overview [data-level="should"]{color:var(--sj-should)}
#overview [data-level="look"]{color:var(--sj-look)}
#overview [data-level="ignored"]{color:var(--sj-ignored)}
#overview [data-criticality="high"]{color:var(--sj-critHigh)}
#overview [data-criticality="low"]{color:var(--sj-critLow)}
#overview [data-part="verdict"]{display:grid;grid-template-columns:auto 1fr;grid-template-areas:"ic word" "ic sent";gap:2px 14px;margin:20px 0 6px}
#overview [data-part="verdict"] svg{grid-area:ic;width:44px;height:44px;margin-top:2px}
#overview [data-part="verdict"] strong{grid-area:word;font-size:13px;letter-spacing:.2em;text-transform:uppercase}
#overview [data-part="verdict"] span{grid-area:sent;max-width:30ch;font-size:30px;font-weight:700;line-height:1.15;color:var(--ink)}
#overview [data-part="verdict"] small{grid-column:1/-1;font-size:14px;color:var(--muted)}
#overview [data-verdict="fail"]{color:var(--sj-fail)}
#overview [data-verdict="pass"]{color:var(--sj-pass)}
#overview [data-verdict="incomplete"]{color:var(--sj-incomplete)}
#overview .cause,#overview .covered{margin:6px 0 0;color:var(--muted)}
#overview .rules>p{display:inline;margin:0}
#overview .rules>details{display:inline-block;margin:0;vertical-align:top}
#overview [data-part="dirty"],#overview [data-part="not-compared"]{margin-left:12px;font-weight:600;color:var(--ink)}
#overview .signals,#overview .ai-rows,#overview .limits{list-style:none;margin:10px 0 0;padding:0}
#overview .signals li,#overview .ai-rows li,#overview .limits li{padding:7px 0;border-bottom:1px solid var(--hair)}
#overview [data-part="speed"][data-band="fail"] b{color:var(--sj-fail)}
#overview [data-part="speed"][data-band="warn"] b{color:var(--sj-should)}
#overview [data-part="speed"][data-band="ok"] b{color:var(--sj-pass)}
#overview [data-part="ai-line"] b,#overview [data-state] b,#overview [data-ai-item] .chips b,#overview [data-part="ai-summary"] b,#overview [data-field="judgments"] b,#overview [data-part="judged-names"] b{color:var(--sj-ai)}
/* the words of the user among the model's are not marked as AI (D595) */
/* the names of the failed statements stand under the verdict, and on a phone below the list of fixes: one of the two is shown, and the hidden one is not read aloud */
#overview [data-part="judged-names"],#overview [data-part="judged-names"]+[data-part="more-rules"]{display:none}
#overview [data-part="spec-refresh"],#overview [data-part="spec-refresh"][data-reviewed="stale"]{color:var(--muted)}
#overview [data-part="hint"]{margin:0 0 8px;color:var(--muted);font-size:14px}
#overview [data-part="all-clear"] p{margin:20px 0 0;font-size:20px;font-weight:700;color:var(--sj-pass)}
#overview .fixes{list-style:none;margin:0;padding:0}
#overview .summary{margin:0;padding-left:20px}
#overview .summary li{padding:6px 0}
#overview .summary p{margin:0;font-size:17px}
#overview .summary .muted{font-size:14px}
#overview .fixes li{padding:14px 0;border-top:1px solid var(--hair)}
#overview .fixes .chips{display:flex;flex-wrap:wrap;gap:4px 14px}
#overview .fixes h3{margin:6px 0 2px;font-size:19px;line-height:1.25}
#overview .fixes p{margin:2px 0}
#overview .fixes .todo{color:var(--muted)}
#overview .fixes .also li{padding:0;border-top:0}
/* the picture of a fix stands beside its words, and under them on a narrow page; it opens whole on a click */
#overview .fixes .pictured{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:6px 24px;align-items:start}
#overview .pic figure{margin:0}
#overview .pic a{display:block;text-decoration:none}
#overview .pic a:not(.marked) img{display:block;max-width:100%;max-height:220px;width:auto;height:auto;border:1px solid var(--hair)}
#overview .pic figcaption{margin-top:4px;font-size:12px;line-height:1.3;color:var(--muted)}
#overview [data-part="polish"],#overview [data-part="details"],#overview [data-part="polish"]+[data-part="site-wide"]{margin:8px 0 0}
#overview [data-part="polish"]>summary,#overview [data-part="details"]>summary{min-height:24px;cursor:pointer}
#overview [data-part="polish"] h3{margin:10px 0 2px;font-size:15px}
#overview [data-part="polish"] ul{margin:0;padding-left:20px}
#overview [data-part="site-wide"]>details{margin:4px 0 0}
#overview [data-part="site-wide"] summary{min-height:24px;cursor:pointer}
#overview [data-part="site-wide"] .also.reach{margin-top:2px}
#overview [data-part="site-wide"] .things a{display:inline-block;min-height:24px}
#overview .more{margin:10px 0 0}
#overview table.kinds,#overview table.routes-count{min-width:0}
#overview table.kinds td,#overview table.kinds th[scope="col"]:not(:first-child){text-align:center}
#overview table.routes-count th[scope="row"]{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;font-size:15px;letter-spacing:0;text-transform:none;color:var(--ink)}
#overview [data-part="secret-callout"]{margin:26px 0 0;padding:14px 16px;border:2px solid var(--sj-should)}
#overview [data-part="secret-callout"] h2{display:block;margin:0 0 6px;padding:0;border:0;color:var(--sj-should);font-size:17px;letter-spacing:0;text-transform:none}
#overview [data-part="secret-callout"] p{margin:4px 0}
#overview [data-part="secret-callout"] ul{margin:6px 0;padding-left:20px}
@media (max-width:720px){
/* the callout lists one entry and a link to the rest; the kinds table scrolls inside its own box, so the page never does */
#overview [data-part="secret-callout"] li:nth-child(n+2){display:none}
#overview table.kinds{display:block;max-width:100%;overflow-x:auto}
#overview [data-part="verdict"] span{font-size:22px}
/* the first fix has to fit the first screen of a phone: the shell takes about 430 px of it, so the verdict block and the heading of the list are tight, and the list's hint (on the other screen sizes) is left out */
#overview [data-part="verdict"]{margin-top:10px}
#overview [data-part="fix-list"] h2{margin-top:8px}
#overview [data-part="fix-list"] [data-part="hint"]{display:none}
#overview .signals{margin-top:6px}
#overview .signals li{padding:5px 0}
}
/* Task 15: the verdict and the first fix are on the first screen of a 1280 x 800 window (and of a 390 x 844 phone, below). The tests hold the
   page to it on the built reports, so these are the rows of the shell and of the health block that gave room. */
@media (min-width:900px){
.top{padding:20px 0 14px}
h1{font-size:34px}
.verdict{padding:6px 18px}
.verdict strong{font-size:34px}
.tabs{margin-top:8px}
.tools{padding:6px 0}
[data-part="legend"] ul{padding-top:6px}
/* the gate line stands beside the verdict word, and the two signals share a line where they fit: the first fix keeps its place */
#overview [data-part="verdict"]{margin-top:8px;grid-template-columns:auto auto 1fr;grid-template-areas:"ic word gate" "ic sent sent"}
#overview [data-part="verdict"] span{max-width:60ch}
#overview [data-part="verdict"] small{grid-area:gate;align-self:end}
#overview .signals{display:flex;flex-wrap:wrap;column-gap:32px;margin-top:6px}
#overview .signals li{flex:1 1 auto;padding:5px 0}
#overview [data-part="site-wide"]>details{margin-top:0}
#overview [data-part="fix-list"] h2{margin-top:8px}
}
@media (max-width:720px){
body{line-height:1.3}
.top{padding:10px 0 8px;gap:6px}
.mark{font-size:14px}
h1{font-size:22px}
/* on a phone the caption sits on the line of the address, which takes the rest of the width */
.scanned{display:flex;gap:8px;align-items:baseline;margin-top:6px}
.scanned-label{flex:none;font-size:11px}
.scanned-at{flex:1}
.site-icon{width:18px;height:18px}
.site{font-size:12px}
.scanned-url,.scanned-none{flex:1;min-width:0;font-size:18px}
.stats{margin-top:4px;font-size:13px}
.side{flex-direction:row;flex-wrap:wrap;align-items:center;justify-content:space-between;width:100%;gap:4px 10px}
.mode{padding:2px 10px;font-size:13px}
.send{flex-wrap:wrap}
.verdict{padding:2px 10px}
.verdict strong{font-size:22px}
.verdict span{font-size:13px}
.tabs{margin-top:6px}
.tools{padding:6px 0}
[data-part="legend"] ul{padding-top:4px;padding-bottom:0}
#overview [data-part="verdict"]{gap:0 10px}
#overview [data-part="verdict"] svg{width:32px;height:32px}
#overview [data-part="verdict"] span{font-size:20px}
#overview [data-part="secret-callout"]{margin-top:10px;padding:8px 12px}
#overview [data-part="secret-callout"] h2{margin-bottom:2px}
#overview [data-part="secret-callout"] p,#overview [data-part="secret-callout"] ul{margin-top:2px;margin-bottom:2px}
.tabs a{padding:6px 9px}
#overview .fixes li{padding:8px 0}
#overview .fixes h3{margin:4px 0 0;font-size:17px}
#overview .fixes p{margin:1px 0}
#overview .covered,#overview .cause{margin-top:2px}
/* the header of the page says the screen sizes and the checks already, and the gate line the pages and journeys: the room goes to the first fix */
#overview [data-field="count"]{display:none}
#overview [data-field="count"]+[data-part="dirty"]{margin-left:0}
#overview [data-part="verdict"] small{font-size:13px;line-height:1.2}
#overview .signals{margin-top:2px}
#overview .signals li{padding:4px 0}
#overview [data-part="site-wide"]>details{margin-top:0}
#overview .fixes .pictured{grid-template-columns:minmax(0,1fr)}
#overview [data-field="judgments"] [data-part="rule-names"],#overview [data-field="judgments"]+[data-part="more-rules"]{display:none}
#overview [data-part="judged-names"]{display:block;margin-top:12px}
#overview [data-part="judged-names"]+[data-part="more-rules"]{display:block}
}
${COMPARE_CSS}
@media print{
/* a closed fold does not print: the setup and the small things of the review print from a second copy, open */
.rs-all,#review .small-things{display:none}
.rs-print{display:block;margin:6px 0;padding:8px 0;border-bottom:1px solid var(--hair)}
.small-print{display:block}
.tab[hidden]{display:block!important}
[data-part="details"]::details-content{content-visibility:visible;block-size:auto}
.tools{display:none}
.tabs-next{display:none}
.tabs ul{flex-wrap:wrap}
.no-print,#findings .ig{display:none!important}
}
`;
