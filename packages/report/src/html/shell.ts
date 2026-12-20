import { LEVELS, levelOf, reviewState } from '../classify';
import { escapeHtml as e } from '../escape';
import type { PageCtx, Tab, TabId } from './context';
import { COPY } from './copy';
import { CSS } from './css';
import { FAVICON_HREF } from './favicon';
import { fmtCollected, fmtDuration, levelChip, runRef, verdictOf } from './parts';
import { csp, SCRIPT } from './script';
import { THEME } from './theme';

type TabCount = { count: number | null; countLabel?: string };

/** The perf rules whose finding is a row of the Network tab: a call over its limit, a slow request, a heavy page. */
const NETWORK_RULES: ReadonlySet<unknown> = new Set(['slow-api', 'slow-request', 'heavy-page']);

/** Problem rows of the Network tab: the page passes with a failed call, and the groups of the three rules above. `null` when nothing was summarised and no finding is about the network. */
function networkProblems(ctx: PageCtx): number | null {
  const summary = ctx.extras.network;
  const slow = ctx.groups.filter((g) => g.first.source === 'perf' && g.status !== 'suppressed' && NETWORK_RULES.has(g.first.details?.ruleId)).length;
  if (summary === undefined && slow === 0) return null;
  return (summary?.pages.filter((p) => p.failedCount > 0).length ?? 0) + slow;
}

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
 * defect on 20 routes is one); Routes counts routes; Performance counts performance findings; Network counts problem rows.
 */
export function tabCounts(ctx: PageCtx): Record<TabId, TabCount> {
  const { report, groups } = ctx;
  const { tab } = COPY.shell;
  const mustFix = groups.filter((g) => g.gating).length;
  const routes = new Set(report.pages.map((p) => p.route)).size;
  // a perf budget finding can gate, so this is not "advisory"
  const tips = groups.filter((g) => g.first.source === 'perf' && g.status !== 'suppressed').length;
  const problems = networkProblems(ctx);
  return {
    overview: { count: null },
    findings: { count: mustFix, countLabel: tab.findings(mustFix) },
    routes: { count: routes, countLabel: tab.routes(routes) },
    performance: { count: tips, countLabel: tab.performance(tips) },
    network: problems === null ? { count: null } : { count: problems, countLabel: tab.network(problems) },
    anomalies: { count: report.analysis ? report.analysis.anomalies.length : null },
    review: reviewCount(ctx),
  };
}

/** The key to the marks: each level's chip with its line, and the AI mark. `THEME.layout.legend` picks all four levels or only those the run has. */
export function legend(ctx: PageCtx): string {
  const present = new Set(ctx.report.findings.map(levelOf));
  const shown = THEME.layout.legend === 'all' ? LEVELS : LEVELS.filter((level) => present.has(level));
  const items = shown.map((level) => `<li>${levelChip(level)}<span class="lg-line">${e(COPY.shell.legendLong[level])}</span><span class="lg-short">${e(COPY.shell.legendShort[level])}</span></li>`);
  const ai = `<li class="lg-ai"><svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill-rule="evenodd"><path d="${e(THEME.icons.ai)}"/></svg><span>${e(COPY.shell.legendAi)}</span></li>`;
  return `<div data-part="legend" role="group" aria-label="${e(COPY.shell.legendTitle)}"><ul>${items.join('')}${ai}</ul></div>`;
}

function header(ctx: PageCtx): string {
  const { report, groups } = ctx;
  const v = verdictOf(report);
  const gating = groups.filter((g) => g.gating).length;
  const command = report.run.command ?? report.run.mode;
  return `<header class="top"><div class="ident"><p class="mark">smokejumper</p><h1>Run result report</h1>
<dl class="specimen"><div><dt>Run reference</dt><dd><code>${e(runRef(report))}</code></dd></div><div><dt>Collected</dt><dd>${e(fmtCollected(report.run.startedAt))}</dd></div><div><dt>Base URL</dt><dd><code>${e(report.run.baseURL)}</code></dd></div><div><dt>Duration</dt><dd>${e(fmtDuration(report.run.durationMs))} · command ${e(command)}</dd></div></dl></div>
<p class="verdict verdict-${v.cls}" data-part="verdict" data-verdict="${v.cls}"><strong>${v.label}</strong> <span>exit ${e(report.summary.exitCode)} · ${e(gating)} gating</span></p></header>`;
}

/** The widths the page shows: the distinct `viewport` of the page passes and of the findings' `viewports`, ascending. */
function widthsOf(ctx: PageCtx): number[] {
  const widths = new Set<number>(ctx.report.pages.map((p) => p.viewport));
  for (const f of ctx.report.findings) for (const v of f.viewports) widths.add(v);
  return [...widths].sort((a, b) => a - b);
}

/** Search and width: `hidden` in the markup (they do nothing without the script), shown by the script. */
function tools(ctx: PageCtx): string {
  const options = widthsOf(ctx).map((w) => `<option value="${e(w)}">${e(w)} px</option>`);
  return `<div class="tools" hidden><label class="vh" for="q">Search findings</label><input id="q" type="search" placeholder="Search route, check, URL" autocomplete="off"><label class="vh" for="w">Width</label><select id="w"><option value="">All widths</option>${options.join('')}</select></div>`;
}

/** The tab index: plain links to the sections, so it still works with no script. */
function tabIndex(ctx: PageCtx, tabs: readonly Tab[]): string {
  const items = tabs.map((t) => {
    // a count with a label says what it counts in one phrase; the phrase holds the number, so it is written once
    const count = t.countLabel !== undefined ? ` <span class="tab-c">${e(t.countLabel)}</span>` : t.count === null ? '' : ` <b>${e(t.count)}</b>`;
    return `<li><a href="#${t.id}">${e(t.label)}${count}</a></li>`;
  });
  return `<nav class="tabs" aria-label="Report sections"><ul>${items.join('')}</ul>${tools(ctx)}</nav>`;
}

/** A tab section; the HTML never hides one (only a script does), so without a script they stack. */
function tabSection(t: Tab): string {
  return `<section id="${t.id}" class="tab" aria-labelledby="t-${t.id}"><p class="tab-title" id="t-${t.id}">${e(t.label)}</p>${t.body}</section>`;
}

export function renderShell(ctx: PageCtx, tabs: readonly Tab[]): string {
  const { report } = ctx;
  const v = verdictOf(report);
  return `<!doctype html>
<html lang="en" data-theme="${e(THEME.name)}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${e(csp())}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>smokejumper report ${e(report.run.id)}: ${v.label}</title><link rel="icon" type="image/svg+xml" href="${e(FAVICON_HREF)}">
<style>${CSS}</style>
</head>
<body>
${header(ctx)}
${tabIndex(ctx, tabs)}
${legend(ctx)}
<main>
${tabs.map(tabSection).join('\n')}
</main>
<footer><p class="muted">smokejumper ${e(report.tool.version)}, report schema ${e(report.schemaVersion)}.</p></footer>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
