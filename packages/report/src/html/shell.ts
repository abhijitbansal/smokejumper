import { escapeHtml as e } from '../escape';
import type { PageCtx, Tab, TabId } from './context';
import { CSS } from './css';
import { fmtCollected, fmtDuration, runRef, verdictOf } from './parts';
import { csp, SCRIPT } from './script';

/**
 * What each tab counts. A number is what a reader scans for, so it is the count of what needs a look:
 * Findings counts the groups that gate (one defect on 20 routes is one), not every finding.
 */
export function tabCounts(ctx: PageCtx): Record<TabId, { count: number | null; countLabel?: string }> {
  const { report, groups } = ctx;
  return {
    overview: { count: null },
    findings: { count: groups.filter((g) => g.gating).length, countLabel: 'gating' },
    routes: { count: new Set(report.pages.map((p) => p.route)).size, countLabel: 'routes' },
    // a perf budget finding can gate, so this is not "advisory"
    performance: { count: groups.filter((g) => g.first.source === 'perf' && g.status !== 'suppressed').length, countLabel: 'findings' },
    network: { count: null },
    anomalies: { count: report.analysis ? report.analysis.anomalies.length : null },
    review: { count: report.review ? report.review.findings.length + (report.review.judgments?.length ?? 0) : null },
  };
}

function header(ctx: PageCtx): string {
  const { report, groups } = ctx;
  const v = verdictOf(report);
  const gating = groups.filter((g) => g.gating).length;
  const command = report.run.command ?? report.run.mode;
  return `<header class="top"><div class="ident"><p class="mark">smokejumper</p><h1>Run result report</h1>
<dl class="specimen"><div><dt>Run reference</dt><dd><code>${e(runRef(report))}</code></dd></div><div><dt>Collected</dt><dd>${e(fmtCollected(report.run.startedAt))}</dd></div><div><dt>Base URL</dt><dd><code>${e(report.run.baseURL)}</code></dd></div><div><dt>Duration</dt><dd>${e(fmtDuration(report.run.durationMs))} · command ${e(command)}</dd></div></dl></div>
<p class="verdict verdict-${v.cls}"><strong>${v.label}</strong> <span>exit ${e(report.summary.exitCode)} · ${e(gating)} gating</span></p></header>`;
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
    const count = t.count === null ? '' : ` <b>${e(t.count)}</b>${t.countLabel === undefined ? '' : `<span class="vh"> ${e(t.countLabel)}</span>`}`;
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
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${e(csp())}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>smokejumper report ${e(report.run.id)}: ${v.label}</title>
<style>${CSS}</style>
</head>
<body>
${header(ctx)}
${tabIndex(ctx, tabs)}
<main>
${tabs.map(tabSection).join('\n')}
</main>
<footer><p class="muted">smokejumper ${e(report.tool.version)}, report schema ${e(report.schemaVersion)}.</p></footer>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
