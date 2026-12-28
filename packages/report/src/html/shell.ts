import { LEVELS, levelOf, reviewState } from '../classify';
import { escapeHtml as e } from '../escape';
import { GUIDE_URL, SOURCE_URL } from '../home';
import { CHART_CSS } from './chart-css';
import { chartsOf } from './chart-panel';
import { CHART_SCRIPT } from './chart-script';
import { dataBlock } from './embed';
import type { PageCtx, Tab, TabId } from './context';
import { COPY } from './copy';
import { CSS } from './css';
import { FAVICON_HREF } from './favicon';
import { header } from './header';
import { levelChip, verdictOf } from './parts';
import { speedCounts } from './perf-slow';
import { csp, SCRIPT } from './script';
import { compareCount } from './tab-compare';
import { networkRowCount } from './tab-network';
import { THEME } from './theme';

type TabCount = { count: number | null; countLabel?: string; countName?: string };

/** The Review tab: suggestions when a review ran, the agent's verdicts when it only judged, the CLI's own verdicts when no review ran, else "not run". */
function reviewCount(ctx: PageCtx): TabCount {
  const { report } = ctx;
  const { tab } = COPY.shell;
  switch (reviewState(report)) {
    case 'ran':
    case 'ran-empty': {
      const n = report.review?.findings.length ?? 0;
      return { count: n, countLabel: tab.reviewItems(n) };
    }
    case 'judge-only': {
      const n = report.review?.judgments?.length ?? 0;
      return { count: n, countLabel: tab.reviewJudged(n) };
    }
    default:
      return report.judgments.length > 0 ? { count: report.judgments.length, countLabel: tab.reviewJudged(report.judgments.length) } : { count: null, countLabel: tab.reviewNotRun };
  }
}

/**
 * What each tab counts, one meaning per count, said in the label (`COPY.shell.tab`). Findings counts the Must fix groups (one
 * defect on 20 routes is one); Routes counts routes; Performance counts the speed findings that are not ignored, as its verdict does; Network counts problem rows.
 */
export function tabCounts(ctx: PageCtx): Record<TabId, TabCount> {
  const { report, groups } = ctx;
  const { tab } = COPY.shell;
  const mustFix = groups.filter((g) => g.gating).length;
  const routes = new Set(report.pages.map((p) => p.route)).size;
  // the verdict of the Performance tab counts the same way: every speed finding that is not ignored, a gating one too (F6)
  const speed = speedCounts(report);
  const speedTotal = speed.exceeded + speed.tips;
  const problems = networkRowCount(ctx);
  return {
    overview: { count: null },
    findings: { count: mustFix, countLabel: tab.findings(mustFix) },
    compare: compareCount(ctx.extras.compare) ?? { count: null },
    routes: { count: routes, countLabel: tab.routes(routes) },
    performance: { count: speedTotal, countLabel: tab.performance(speedTotal) },
    network: problems === null ? { count: null } : { count: problems, countLabel: tab.network(problems) },
    anomalies: { count: report.analysis ? report.analysis.anomalies.length : null },
    review: reviewCount(ctx),
  };
}

/** The key to the marks: each level's chip with its line, and the AI mark. `THEME.layout.legend` picks all four levels or only those the run has. */
export function legend(ctx: PageCtx, mode: 'all' | 'present' = THEME.layout.legend): string {
  const present = new Set(ctx.report.findings.map(levelOf));
  const shown = mode === 'all' ? LEVELS : LEVELS.filter((level) => present.has(level));
  const items = shown.map((level) => `<li>${levelChip(level)}<span class="lg-line">${e(COPY.shell.legendLong[level])}</span><span class="lg-short">${e(COPY.shell.legendShort[level])}</span></li>`);
  const ai = `<li class="lg-ai"><svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill-rule="evenodd"><path d="${e(THEME.icons.ai)}"/></svg><span>${e(COPY.shell.legendAi)}</span></li>`;
  return `<div data-part="legend" role="group" aria-label="${e(COPY.shell.legendTitle)}"><ul>${items.join('')}${ai}</ul></div>`;
}

/** The widths the page shows: the distinct `viewport` of the page passes and of the findings' `viewports`, ascending. */
function widthsOf(ctx: PageCtx): number[] {
  const widths = new Set<number>(ctx.report.pages.map((p) => p.viewport));
  for (const f of ctx.report.findings) for (const v of f.viewports) widths.add(v);
  return [...widths].sort((a, b) => a - b);
}

/** Search and width: `hidden` in the markup (they do nothing without the script), shown by the script. */
function tools(ctx: PageCtx): string {
  const options = widthsOf(ctx).map((w) => {
    const name = COPY.sizes.name(w, ctx.report.run.screens ?? []);
    return `<option value="${e(w)}">${e(name === null ? `${w} px` : `${name} (${w} px)`)}</option>`;
  });
  return `<div class="tools" hidden><label class="vh" for="q">Search findings</label><input id="q" type="search" placeholder="Search route, check, URL" autocomplete="off"><label class="vh" for="w">Width</label><select id="w"><option value="">All widths</option>${options.join('')}</select></div>`;
}

/** The tab index: plain links to the sections, so it still works with no script. */
function tabIndex(ctx: PageCtx, tabs: readonly Tab[]): string {
  const items = tabs.map((t) => {
    // a count with a label says what it counts in one phrase; the phrase holds the number, so it is written once
    const count = t.countLabel !== undefined ? ` <span class="tab-c">${e(t.countLabel)}</span>` : t.count === null ? '' : ` <b>${e(t.count)}</b>`;
    // a short count has its full words as the name of the tab; the name starts with the visible words (the label and the count)
    const name = t.countName !== undefined ? ` aria-label="${e(`${t.label} ${t.countName}`)}"` : '';
    return `<li><a href="#${t.id}"${name}>${e(t.label)}${count}</a></li>`;
  });
  // the strip scrolls and the arrow is a real button over its right edge; the search is outside the strip, so it holds still while the tabs scroll (D385)
  const arrow = `<button type="button" class="tabs-next" aria-label="${e(COPY.shell.tabsNext)}" hidden>›</button>`;
  return `<nav class="tabs" aria-label="Report sections"><div class="tabs-wrap"><div class="tabs-strip"><ul>${items.join('')}</ul></div>${arrow}</div>${tools(ctx)}</nav>`;
}

/** A tab section; the HTML never hides one (only a script does), so without a script they stack. */
function tabSection(t: Tab): string {
  return `<section id="${t.id}" class="tab" aria-labelledby="t-${t.id}"><p class="tab-title" id="t-${t.id}">${e(t.label)}</p>${t.body}</section>`;
}

const homeLink = (href: string, label: string): string => `<a href="${href}" rel="noopener noreferrer">${label}</a>`;
const HOME_LINKS = `${homeLink(GUIDE_URL, 'Guide')} · ${homeLink(SOURCE_URL, 'GitHub')}`;

export function renderShell(ctx: PageCtx, tabs: readonly Tab[]): string {
  const { report } = ctx;
  const v = verdictOf(report);
  // a page with nothing to draw gets no chart style, data or script: it is as light as without the charts
  const charts = chartsOf(ctx);
  const drawing = charts === null ? '' : `\n${dataBlock('sj-charts', charts)}\n<script>${CHART_SCRIPT}</script>`;
  return `<!doctype html>
<html lang="en" data-theme="${e(THEME.name)}" data-mode="day">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${e(csp(charts !== null))}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>smokejumper report ${e(report.run.id)}: ${v.label}</title><link rel="icon" type="image/svg+xml" href="${e(FAVICON_HREF)}">
<style>${CSS}${charts === null ? '' : CHART_CSS}</style>
<script>${SCRIPT}</script>
</head>
<body>
${header(ctx)}
${tabIndex(ctx, tabs)}
${legend(ctx)}
<main>
${tabs.map(tabSection).join('\n')}
</main>
<footer><p class="muted">smokejumper ${e(report.tool.version)}, report schema ${e(report.schemaVersion)}. ${HOME_LINKS}</p></footer>${drawing}
</body>
</html>
`;
}
