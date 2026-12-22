/**
 * The rules of the Compare tab, of the trends and of the faster pages on Performance, and of the small lines (v0.4). Colour comes from
 * the tokens alone, as in `css.ts`; a state is its word and its border (solid, dashed or dotted), never a colour alone. No radius, shadow,
 * gradient or motion. Fixed takes no level colour: it is a word on a dashed mark, so it does not read as a verdict on this run.
 */
export const COMPARE_CSS = `
/* Compare: one comparison under its own heading; the picker shows only with the script */
#compare [data-part="hint"],#performance [data-part="perf-trends"] [data-part="hint"]{margin:0 0 8px;color:var(--muted);font-size:14px}
.cmp-pick{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:10px 0}
.cmp-pick select{min-width:0;max-width:100%;padding:6px 8px;border:1px solid var(--ink);background:var(--ground)}
#compare [data-part="cmp-caveats"],#compare [data-part="cmp-command"],#compare [data-part="cmp-none"]{margin:6px 0}
#compare .cmp-run{margin-top:26px}
#compare .cmp-run h2{display:block;text-transform:none;letter-spacing:0;font-size:17px;overflow-wrap:anywhere}
#compare h3{margin:20px 0 6px;font-size:15px}
#compare h4{margin:14px 0 6px;font-size:13px;font-weight:600;letter-spacing:.1em;color:var(--muted)}
.cmp-meta,.cmp-counts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:2px 16px;margin:6px 0}
.cmp-meta div,.cmp-counts div{display:contents}
.cmp-meta dt,.cmp-counts dt{color:var(--muted);font-weight:400}
.cmp-notes{list-style:none;margin:10px 0;padding:8px 12px;border-left:3px solid var(--muted)}
.cmp-notes li{margin:4px 0}
.cmp-result{margin:12px 0 0;font-size:19px;font-weight:700;line-height:1.3}
.cmp-list{list-style:none;margin:0;padding:0}
.cmp-list li{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;margin-top:6px;padding:8px 12px;background:var(--track);border:1px solid var(--hair)}
.cmp-list li>*{min-width:0}
.cmp-state,.tr-state{display:inline-block;padding:0 6px;border:1px solid var(--muted);font-size:12px;font-weight:600;white-space:nowrap}
.cmp-list [data-cmp-row="fixed"] .cmp-state,.tr-state-faster{border-style:dashed}
.cmp-level{font-size:13px;font-weight:600;color:var(--muted);white-space:nowrap}
.cmp-text{flex:1 1 14rem;font-weight:600}
/* the text of the chip is what sits on the baseline of the row; the mark has none of its own, so it is centred on the text and does not decide where the chip's baseline is */
#compare span[data-level]{display:inline-flex;align-items:baseline;gap:6px;font-size:13px;font-weight:600;white-space:nowrap}
#compare span[data-level] svg{flex:none;align-self:center;fill:currentColor}
#compare span[data-level="must"]{color:var(--sj-must)}
#compare span[data-level="should"]{color:var(--sj-should)}
#compare span[data-level="look"]{color:var(--sj-look)}
#compare span[data-level="ignored"]{color:var(--sj-ignored)}
.cmp-config{list-style:none;margin:6px 0 0;padding:0}
.cmp-config li{padding:5px 0;border-bottom:1px solid var(--hair)}
.cmp-config code,.cmp-list code{word-break:normal;overflow-wrap:anywhere}
/* a command breaks at a space first: the code rule of the page breaks anywhere, so "smokejumper compare" came out as "smokejumper comp" and "are" on a phone */
#compare [data-part="cmp-command"] code{word-break:normal;overflow-wrap:break-word}
.cmp-this{display:inline-block;padding:0 6px;border:2px solid var(--ink);font-size:12px;white-space:nowrap}
.cmp-history tr[data-current] th,.cmp-history tr[data-current] td{font-weight:700;background:var(--track)}
.cmp-history th[scope="row"]{min-width:12rem;font-size:14px;letter-spacing:0;text-transform:none;color:var(--ink)}
.cmp-figure{margin:8px 0}
.cmp-figure figcaption{font-size:13px}
.spark{display:block;max-width:100%;height:auto}
.spark .ln{fill:none;stroke:var(--ink);stroke-width:1.5}
.spark circle{fill:var(--ink)}
.spark .cur{fill:var(--ground);stroke:var(--ink);stroke-width:2}
/* what was checked (D419): the block is told by its words and its border, a sign by its character and its border */
.cmp-warn{margin:12px 0 0;padding:10px 14px;border:2px solid var(--ink);overflow-wrap:anywhere}
.cmp-warn p{margin:4px 0}
.cmp-warn-lead{font-size:17px;font-weight:700}
.cov-line{margin:6px 0 0;font-weight:700;overflow-wrap:anywhere}
.cmp-cov-list{margin:0;padding-left:20px}
.cmp-cov-list li{margin:4px 0;overflow-wrap:anywhere}
.cmp-spec{margin:8px 0;border:1px solid var(--hair);background:var(--track)}
.cmp-spec>summary{padding:8px 12px;font-weight:600;cursor:pointer;overflow-wrap:anywhere}
.cmp-spec>p{margin:6px 12px}
.cmp-lines{list-style:none;margin:0;padding:0 12px 8px}
.cmp-lines li{display:flex;gap:8px;margin-top:4px;padding:2px 8px;background:var(--ground);border-left:3px solid var(--ink)}
.cmp-lines li[data-sign="-"]{border-left-style:dashed}
.cmp-sign{flex:none;width:1ch;font-weight:700}
.cmp-line-text{min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}
.cmp-entries{margin:4px 0 0;overflow-wrap:anywhere}
/* Performance: pages against their own history, and the faster pages beside the slower ones */
#performance .trends{list-style:none;margin:10px 0 0;padding:0}
#performance .trends>li{margin-top:10px;padding:10px 14px;background:var(--track);border:1px solid var(--hair)}
#performance .tr-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px}
#performance .tr-body{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin-top:6px}
#performance .tr-body p{flex:1 1 16rem;margin:0}
#performance .tr-state-slower{border-color:var(--ink);border-width:2px;font-weight:700}
#performance .tr-state-steady{border-style:dotted}
#performance h3.sub{margin:14px 0 4px;font-size:15px}
@media print{
.cmp-pick{display:none}
}
`;
