/**
 * The Overview tab: the gating results beside the page metrics (the first viewport of the lab-result sheet), the borderline
 * line and the legend under the results, then the run totals, warnings, new routes and impact. A PASS run leads with
 * "No gating results" and the same metrics panel.
 */
import type { Finding, Report } from '@smokejumper/core';
import { crashMessage } from '../crash';
import { escapeHtml as e } from '../escape';
import { seenOn, type FindingGroup } from '../groups';
import { incompleteCauses, joinCauses } from '../incomplete';
import type { PageCtx } from './context';
import { evidenceLinks, flagBox, fmtUnit, panel, scrollTable } from './parts';
import { metricCells, referenceFor, refLabel, routesOf, worstOf, type MetricKey, type Reference } from './references';

/** The routes the metrics panel lists; the rest are counted and left to the Routes tab. */
export const OVERVIEW_ROUTES = 12;
/** The "largest" borderline message is cut here, so one long message cannot push the metrics out of the first screen. */
const BORDERLINE_MESSAGE_MAX = 140;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function gatingRow(g: FindingGroup): string {
  const f = g.first;
  const ruleId = f.details?.ruleId;
  const check = typeof ruleId === 'string' ? `${f.source} ${ruleId}` : f.source;
  const extent = seenOn(g) ?? (g.viewports.length > 1 ? `${g.viewports.length} widths` : null);
  const message = extent === null ? f.message : `${f.message} · ${extent}, 1 fix`;
  const widths = g.viewports.length === 0 ? '' : `<small>${e(g.viewports.join(', '))} px</small>`;
  return `<tr><td>${flagBox('C', 'gating')}</td><th scope="row"><a href="#finding-${e(f.id)}"><code>${e(f.route)}</code></a>${widths}</th><td><span class="fig">${e(check)}</span><small>${e(message)}</small><small>${evidenceLinks(f.evidence, false)}</small></td></tr>`;
}

/** What the gating panel says before (or instead of) its rows: the crash of an exit 2 run, the causes of an exit 3 run, or that nothing gates. */
function gatingLead(report: Report, groups: readonly FindingGroup[]): string {
  const none = '<p>No gating results.</p>';
  switch (report.summary.exitCode) {
    case 2:
      return `<p>The run stopped early after an error: ${e(crashMessage(report) ?? 'see the warnings')}.</p>${groups.length === 0 ? none : ''}`;
    case 3:
      return `<p>No gating results, but ${e(joinCauses(incompleteCauses(report)))}.</p>`;
    default:
      return groups.length === 0 ? none : '';
  }
}

function gatingPanel(ctx: PageCtx): string {
  const { report } = ctx;
  const gating = ctx.groups.filter((g) => g.gating);
  const table =
    gating.length === 0
      ? ''
      : `<table class="g"><thead><tr><th scope="col">Flag</th><th scope="col">Route / width</th><th scope="col">Check and result</th></tr></thead><tbody>${gating.map(gatingRow).join('')}</tbody></table>`;
  return panel('Gating results', gatingLead(report, gating) + table, `${gating.length} critical · ${plural(report.summary.pages, 'page pass', 'page passes')}`);
}

/** At most `BORDERLINE_MESSAGE_MAX` characters, never cutting a surrogate pair. */
function cut(text: string): string {
  const chars = [...text];
  return chars.length <= BORDERLINE_MESSAGE_MAX ? text : `${chars.slice(0, BORDERLINE_MESSAGE_MAX - 1).join('')}…`;
}

/** The measured value of a finding as the tables write it (`3.7 MB`, `1.4 s`) and a separator; empty when the finding carries no number or no unit. */
function valueLead(f: Finding): string {
  const actual = f.details?.actual;
  const unit = f.details?.unit;
  return typeof actual === 'number' && Number.isFinite(actual) && typeof unit === 'string' ? `<span class="fig">${e(fmtUnit(unit, actual))}</span> · ` : '';
}

/** The advisory groups under the gating results: how many, how many are suppressed, and the first. Empty without an advisory group. */
function borderlineLine(ctx: PageCtx): string {
  const groups = ctx.groups.filter((g) => !g.gating && g.status !== 'suppressed');
  const largest = groups[0];
  if (largest === undefined) return '';
  const lead = groups.length === 1 ? '<b>1 borderline</b> result is advisory and does not fail the run.' : `<b>${groups.length} borderline</b> results are advisory and do not fail the run.`;
  const suppressed = ctx.report.summary.suppressed > 0 ? ` ${ctx.report.summary.suppressed} suppressed.` : '';
  return `<p class="adv">${flagBox('B', 'advisory')}<span>${lead}${suppressed} Largest: <code>${e(largest.first.route)}</code>: ${valueLead(largest.first)}${e(cut(largest.first.message))}.</span> <a href="#findings" data-gate="advisory">Show them</a></p>`;
}

/** The letters are plain ink text: nothing here is a flag, so a green run shows a legend with nothing red in it. */
const LEGEND =
  '<p class="legend"><span><i class="sw"></i> reference range</span> · <span><b class="mk"></b> value</span> · <span><b>H</b> above range</span> · <span><b>C</b> gating</span> · <span><b>B</b> advisory</span></p>';

interface MetricColumn {
  key: MetricKey;
  title: string;
  missing: string;
}
const COLUMNS: readonly MetricColumn[] = [
  { key: 'lcpMs', title: 'LCP', missing: 'not measured' },
  { key: 'transferBytes', title: 'Transfer', missing: 'not recorded' },
  { key: 'requests', title: 'Requests', missing: 'not recorded' },
];

interface MetricRow {
  route: string;
  /** a value, with its reference, for each column */
  cells: Array<{ value: number | null; ref: Reference | null }>;
  /** the cells whose value is above its range */
  flags: number;
}

function metricRow(ctx: PageCtx, route: string): MetricRow {
  const cells = COLUMNS.map((c) => ({ value: worstOf(ctx, route, c.key), ref: referenceFor(ctx, route, c.key) }));
  return { route, cells, flags: cells.filter((c) => c.value !== null && c.ref !== null && c.value > c.ref.max).length };
}

const sameRef = (a: Reference | null, b: Reference | null): boolean => (a === null || b === null ? a === b : a.max === b.max && a.source === b.source);

/** The routes with a flag first (more flags first), then report order, at most `OVERVIEW_ROUTES`. */
function listedRows(ctx: PageCtx, routes: readonly string[]): MetricRow[] {
  return routes
    .map((route, index) => ({ row: metricRow(ctx, route), index }))
    .sort((a, b) => b.row.flags - a.row.flags || a.index - b.index)
    .slice(0, OVERVIEW_ROUTES)
    .map((x) => x.row);
}

/**
 * The range most listed rows have for column `i`, with its source; the first row's wins a tie. No range counts as a candidate
 * too, so a metric that most routes have no source for keeps a plain heading (null).
 */
function commonRef(rows: readonly MetricRow[], i: number): Reference | null {
  const refs = rows.map((r) => r.cells[i]?.ref ?? null);
  let best: Reference | null = null;
  let bestCount = 0;
  for (const candidate of refs) {
    const count = refs.filter((ref) => sameRef(ref, candidate)).length;
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

/** What a row says about its range when it is not the heading's: its own range and source, or "no range" for a value the heading's range would otherwise seem to cover. */
function rowNote(key: MetricKey, cell: MetricRow['cells'][number], heading: Reference | null): string {
  if (cell.ref !== null) return sameRef(cell.ref, heading) ? '' : `<small>${e(refLabel(key, cell.ref))} (${e(cell.ref.source)})</small>`;
  return heading !== null && cell.value !== null ? '<small>no range</small>' : '';
}

function metricsTable(rows: readonly MetricRow[]): string {
  // a heading carries the range most rows have, and where it comes from; a row says its own only when it differs
  const common = COLUMNS.map((_, i) => commonRef(rows, i));
  const heads = COLUMNS.map((c, i) => {
    const ref = common[i] ?? null;
    return `<th scope="col" colspan="3">${e(c.title)}${ref === null ? '' : ` (${e(refLabel(c.key, ref))}, ${e(ref.source)})`}</th>`;
  }).join('');
  const body = rows
    .map((r) => {
      const cells = COLUMNS.map((c, i) => {
        const cell = r.cells[i] as MetricRow['cells'][number];
        const own = rowNote(c.key, cell, common[i] ?? null);
        return metricCells(c.key, cell.value, cell.ref, c.missing, 'H', own);
      }).join('');
      return `<tr><th scope="row"><a href="#findings" data-route="${e(r.route)}"><code>${e(r.route)}</code></a></th>${cells}</tr>`;
    })
    .join('');
  return `<table class="m"><thead><tr><th scope="col">Route</th>${heads}</tr></thead><tbody>${body}</tbody></table>`;
}

function metricsPanel(ctx: PageCtx): string {
  const routes = routesOf(ctx);
  if (routes.length === 0) return panel('Page metrics', '<p>No page passes in this run.</p>');
  const widths = new Set(ctx.report.pages.filter((p) => p.kind === 'page').map((p) => p.viewport)).size;
  const rest = routes.length - OVERVIEW_ROUTES;
  const more = rest > 0 ? `<p class="muted">and ${plural(rest, 'more route', 'more routes')} in <a href="#routes">Routes</a>.</p>` : '';
  return panel('Page metrics', scrollTable('Page metrics table', metricsTable(listedRows(ctx, routes))) + more, `${plural(routes.length, 'route', 'routes')}, worst of ${plural(widths, 'width', 'widths')}`);
}

/** Unsuppressed findings by check, the largest count first, then by name. */
function byCheck(report: Report): string {
  const counts = new Map<string, number>();
  for (const f of report.findings) if (f.status !== 'suppressed') counts.set(f.source, (counts.get(f.source) ?? 0) + 1);
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return entries.length === 0 ? 'No findings.' : `By check: <span class="fig">${entries.map(([source, n]) => `${e(source)} ${n}`).join(' · ')}</span>`;
}

function totalsPanel(report: Report): string {
  const s = report.summary;
  return panel(
    'Run totals',
    `<p class="by-check">${byCheck(report)}</p><dl class="totals"><dt>Mode</dt><dd>${e(report.run.mode)}</dd><dt>Pages</dt><dd>${e(s.pages)}</dd><dt>Findings</dt><dd>${e(s.findings)} (${e(s.gating)} gating, ${e(s.new)} new, ${e(s.baseline)} baseline, ${e(s.suppressed)} suppressed)</dd><dt>Flows</dt><dd>${e(s.flows.passed)} passed, ${e(s.flows.healed)} healed, ${e(s.flows.failed)} failed, ${e(s.flows.skipped)} skipped</dd><dt>Model</dt><dd>${e(s.modelCalls)} calls, $${e(s.costUsd.toFixed(4))}</dd><dt>Judgments</dt><dd>${e(s.judgments.pass)} pass, ${e(s.judgments.fail)} fail, ${e(s.judgments.unsure)} unsure, ${e(s.judgments.skipped)} skipped (advisory)</dd></dl>`,
  );
}

function impactPanel(impact: NonNullable<Report['impact']>): string {
  const reasons = Object.entries(impact.reason)
    .map(([spec, files]) => `<li>${e(spec)}: ${files.map((f) => `<code>${e(f)}</code>`).join(', ')}</li>`)
    .join('');
  const escalations = impact.escalations.length ? `<ul>${impact.escalations.map((x) => `<li>${e(x.rule)}: <code>${e(x.file)}</code> ${e(x.detail)}</li>`).join('')}</ul>` : '';
  return panel('Impact', `<p>${impact.escalated ? 'Escalated: all specs run.' : `${e(impact.affected.length)} spec(s) affected.`}</p><ul>${reasons}</ul>${escalations}`);
}

export function renderOverview(ctx: PageCtx): string {
  const { report } = ctx;
  const parts = [`<div class="cols"><div>${gatingPanel(ctx)}${borderlineLine(ctx)}${LEGEND}</div><div>${metricsPanel(ctx)}</div></div>`, totalsPanel(report)];
  if (report.warnings.length > 0) parts.push(panel('Warnings', `<ul>${report.warnings.map((w) => `<li>${e(w)}</li>`).join('')}</ul>`));
  if (report.newRoutes.length > 0) parts.push(panel('New routes', `<ul>${report.newRoutes.map((r) => `<li><code>${e(r)}</code></li>`).join('')}</ul>`));
  if (report.impact) parts.push(impactPanel(report.impact));
  return parts.join('\n');
}
