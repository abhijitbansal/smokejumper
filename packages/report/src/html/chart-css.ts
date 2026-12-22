/**
 * The style of the charts (D415), in the page only when it draws one. The two colours of Must fix and Should fix are the chart's own,
 * for Day and for Night: the level colours of the page are inks, too close to each other to tell two bars apart. Each pair was
 * checked on the page's ground for colour-blind and normal sight (Day `#ad2809` and `#b57c00`, Night `#d4493f` and `#c29200`), and
 * the legend names both, so no meaning is in a colour alone. The small line of the median gives way to the chart on screen only.
 */
import { THEME } from './theme';

export const CHART_COLOURS = {
  day: { must: '#ad2809', should: '#b57c00' },
  night: { must: '#d4493f', should: '#c29200' },
} as const;

const tokens = (c: { must: string; should: string }): string => `--sj-chart-must:${c.must};--sj-chart-should:${c.should}`;

export const CHART_CSS = `
/* Compare: the charts, above the tables that hold the same numbers */
:root{${tokens(CHART_COLOURS.day)};--sj-chart-font:${THEME.fonts.figures}}
@media screen{:root[data-mode="night"]{${tokens(CHART_COLOURS.night)}}}
.sj-chart{margin:16px 0 0;max-width:100%}
.sj-chart h3{margin-bottom:2px}
.sj-chart>p{margin:0 0 6px;font-size:13px}
.sj-plot{position:relative;width:100%;min-width:0;height:300px}
.sj-pick{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
.sj-pick select{min-width:0;max-width:100%;padding:6px 8px;border:1px solid var(--ink);background:var(--ground)}
.sj-numbers{margin:6px 0 0;font-size:14px}
@media screen{[data-part="cmp-history"].sj-charted .cmp-figure{display:none}}
@media print{[data-chart-holder]{display:none!important}}
`;
