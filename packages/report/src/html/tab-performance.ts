/**
 * The Performance tab: the audits of the perf check as advice, the budgets of the specs against their limits, the vitals of
 * every page pass and the Lighthouse runs. An audit has its own threshold as its reference range, a budget its limit, a vital
 * the range `referenceFor` finds; nothing here is red unless a budget finding gates (`C`).
 */
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import type { RouteSpecFacts } from './extras';
import { flagBox, fmtBytes, fmtMs, isRunPath, panel, scrollTable } from './parts';
import { bandCell, fmtMetric, metricCells, referenceFor, routesOf, valueAt, valueCells, type MetricKey, type Reference } from './references';

const BYTES_PER_KB = 1024;
const DECIMALS = 2;
const AUDIT_NONE = '<p>No performance advice in this run.</p>';
const NOT_MEASURED = 'not measured';
const NOT_RECORDED = 'not recorded';

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const detail = (f: Finding, key: string): number | null => {
  const value = f.details?.[key];
  return isNumber(value) ? value : null;
};
const ruleOf = (f: Finding): string => (typeof f.details?.ruleId === 'string' ? f.details.ruleId : '');
const perfFindings = (report: Report): Finding[] => report.findings.filter((f) => f.source === 'perf');
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** A number with at most two decimals and no trailing zeros. */
const plain = (n: number): string => String(Number(n.toFixed(DECIMALS)));

/** A value in the unit its finding names: `bytes` and `ms` as everywhere on the page, `percent` `61 %`, `ratio` `2.6x`, `px` `1200 px`, `count` and `score` bare. */
function fmtUnit(unit: unknown, n: number): string {
  switch (unit) {
    case 'bytes':
      return fmtBytes(n);
    case 'ms':
      return fmtMs(n);
    case 'percent':
      return `${plain(n)} %`;
    case 'ratio':
      return `${plain(n)}x`;
    case 'px':
      return `${plain(n)} px`;
    default:
      return plain(n);
  }
}

interface Reading {
  actual: number;
  threshold: number;
  unit: unknown;
}

/** The finding furthest over its threshold (`actual / threshold`); only a finding with a finite actual and a threshold above 0 can be it. */
function furthestOver(findings: readonly Finding[]): Reading | null {
  let best: Reading | null = null;
  for (const f of findings) {
    const actual = detail(f, 'actual');
    const threshold = detail(f, 'threshold');
    if (actual === null || threshold === null || threshold <= 0) continue;
    if (best === null || actual / threshold > best.actual / best.threshold) best = { actual, threshold, unit: f.details?.unit };
  }
  return best;
}

function auditRow(rule: string, findings: readonly Finding[]): string {
  const worst = furthestOver(findings);
  const text = worst === null ? '' : `${e(fmtUnit(worst.unit, worst.actual))} of ${e(fmtUnit(worst.unit, worst.threshold))}`;
  const routes = new Set(findings.map((f) => f.route)).size;
  return `<tr><th scope="row">${flagBox('B', 'advisory')} <code>${e(rule)}</code></th><td class="n">${findings.length}</td>${bandCell(worst === null ? null : worst.actual, worst === null ? null : worst.threshold)}<td class="n">${text}</td><td><a href="#findings" data-check="perf">${e(plural(routes, 'route', 'routes'))}</a></td></tr>`;
}

/** One row per audit rule over the perf findings that are not suppressed, in the order the rules first appear. Budget rules are the next panel's. */
function auditsPanel(ctx: PageCtx): string {
  const byRule = new Map<string, Finding[]>();
  for (const f of perfFindings(ctx.report)) {
    const rule = ruleOf(f);
    if (rule === '' || rule.startsWith('budget-') || f.status === 'suppressed') continue;
    byRule.set(rule, [...(byRule.get(rule) ?? []), f]);
  }
  const intro = '<p class="muted">Advice from the perf check. Advisory only; never gating.</p>';
  if (byRule.size === 0) return panel('Audits (advisory)', `${intro}${AUDIT_NONE}`);
  const rows = [...byRule.entries()].map(([rule, findings]) => auditRow(rule, findings)).join('');
  const table = `<table class="m"><caption>${e(plural(byRule.size, 'audit', 'audits'))}, each against its own threshold</caption><thead><tr><th scope="col">Audit</th><th scope="col" class="n">Findings</th><th scope="col" colspan="2">Worst</th><th scope="col">Routes</th></tr></thead><tbody>${rows}</tbody></table>`;
  return panel('Audits (advisory)', `${intro}${scrollTable('Audits table', table)}`);
}

interface BudgetKind {
  key: MetricKey;
  title: string;
  rule: string;
  missing: string;
}
/** The budgets in the order of the table: LCP, CLS, transfer, requests. */
const BUDGETS: readonly BudgetKind[] = [
  { key: 'lcpMs', title: 'LCP', rule: 'budget-lcp', missing: NOT_MEASURED },
  { key: 'cls', title: 'CLS', rule: 'budget-cls', missing: NOT_MEASURED },
  { key: 'transferBytes', title: 'Transfer', rule: 'budget-transfer', missing: NOT_RECORDED },
  { key: 'requests', title: 'Requests', rule: 'budget-requests', missing: NOT_RECORDED },
];

interface BudgetRow {
  route: string;
  kind: BudgetKind;
  /** in the unit of the metric: bytes for the transfer */
  limit: number;
  value: number | null;
  gating: boolean;
}

/** A spec's limit for one budget, in the unit of the metric. */
function specLimit(budgets: NonNullable<RouteSpecFacts['budgets']>, key: MetricKey): number | null {
  const found = key === 'lcpMs' ? budgets.lcpMs : key === 'cls' ? budgets.cls : key === 'requests' ? budgets.requests : isNumber(budgets.transferKb) ? budgets.transferKb * BYTES_PER_KB : undefined;
  return isNumber(found) ? found : null;
}

/** The widest `kind: 'page'` width of a route: the one a budget is checked at. */
function widestWidth(report: Report, route: string): number | null {
  const widths = report.pages.filter((p) => p.kind === 'page' && p.route === route).map((p) => p.viewport);
  return widths.length === 0 ? null : Math.max(...widths);
}

/** The budget findings of one route and rule, the largest `actual` first. A suppressed finding still states what was measured. */
function budgetFindings(report: Report, route: string, rule: string): Finding[] {
  return perfFindings(report)
    .filter((f) => f.route === route && ruleOf(f) === rule && detail(f, 'actual') !== null)
    .sort((a, b) => (detail(b, 'actual') ?? 0) - (detail(a, 'actual') ?? 0));
}

/**
 * One row per route of the run and budget its spec sets (the extras hold every spec of the project, and a `--changed` run
 * visits few routes). The value is the finding's `actual` when the check made one, else what the widest page pass measured.
 */
function rowsFromSpecs(ctx: PageCtx, specs: readonly RouteSpecFacts[]): BudgetRow[] {
  const rows: BudgetRow[] = [];
  const seen = new Set<string>();
  const visited = new Set(routesOf(ctx));
  for (const spec of specs) {
    if (spec.budgets === undefined || !visited.has(spec.route)) continue;
    const width = widestWidth(ctx.report, spec.route);
    for (const kind of BUDGETS) {
      const limit = specLimit(spec.budgets, kind.key);
      const id = `${spec.route}\n${kind.key}`;
      if (limit === null || seen.has(id)) continue;
      seen.add(id);
      const found = budgetFindings(ctx.report, spec.route, kind.rule)[0];
      const value = found !== undefined ? detail(found, 'actual') : width === null ? null : valueAt(ctx, spec.route, width, kind.key);
      rows.push({ route: spec.route, kind, limit, value, gating: found?.gating === true });
    }
  }
  return rows;
}

/** Without the specs, the rows are the budget findings: one per route and rule, the largest first. */
function rowsFromFindings(report: Report): BudgetRow[] {
  const rows: BudgetRow[] = [];
  const seen = new Set<string>();
  for (const f of perfFindings(report)) {
    const kind = BUDGETS.find((b) => b.rule === ruleOf(f));
    const id = `${f.route}\n${ruleOf(f)}`;
    if (kind === undefined || seen.has(id)) continue;
    seen.add(id);
    const found = budgetFindings(report, f.route, kind.rule)[0];
    const limit = found === undefined ? null : detail(found, 'threshold');
    if (found === undefined || limit === null) continue;
    rows.push({ route: f.route, kind, limit, value: detail(found, 'actual'), gating: found.gating });
  }
  return rows;
}

function budgetRow(row: BudgetRow): string {
  const ref: Reference = { max: row.limit, source: 'budget' };
  const cells = metricCells(row.kind.key, row.value, ref, row.kind.missing, row.gating ? 'C' : 'H');
  return `<tr><th scope="row"><code>${e(row.route)}</code></th><td>${e(row.kind.title)}</td>${cells}<td class="n">${e(fmtMetric(row.kind.key, row.limit))}</td></tr>`;
}

/** Whether budgets gate: the config when the extras carry it, else whether a budget finding gates; unknown and nothing gating says nothing. */
function gateLine(ctx: PageCtx): string {
  const configured = ctx.extras.perf?.gateBudgets;
  const gates = configured ?? perfFindings(ctx.report).some((f) => ruleOf(f).startsWith('budget-') && f.gating);
  if (configured === undefined && !gates) return '';
  return `<p class="muted">${gates ? 'Budgets gate this run (perf.gateBudgets is on).' : 'Budgets are advisory (perf.gateBudgets is off).'}</p>`;
}

function budgetsPanel(ctx: PageCtx): string {
  const { specs } = ctx.extras;
  const rows = specs === undefined ? rowsFromFindings(ctx.report) : rowsFromSpecs(ctx, specs);
  const lead = gateLine(ctx);
  if (rows.length === 0) return panel('Budgets', `${lead}<p>${specs === undefined ? 'No budget results in this report.' : 'No budgets are set for the routes of this run.'}</p>`);
  const table = `<table class="m"><caption>${e(plural(rows.length, 'budget', 'budgets'))}, each against its limit</caption><thead><tr><th scope="col">Route</th><th scope="col">Budget</th><th scope="col" colspan="3">Value</th><th scope="col" class="n">Limit</th></tr></thead><tbody>${rows.map(budgetRow).join('')}</tbody></table>`;
  return panel('Budgets', `${lead}${scrollTable('Budgets table', table)}`);
}

/** The reference range of the two vitals that have one, for a route. */
interface VitalRefs {
  lcp: Reference | null;
  cls: Reference | null;
}

const vitalValue = (p: PageResult, key: string): number | null => {
  const value = p.metrics[key];
  return isNumber(value) ? value : null;
};

const msCell = (value: number | null): string => (value === null ? `<td class="n muted">${NOT_MEASURED}</td>` : `<td class="n">${e(fmtMs(value))}</td>`);

/** One row per page pass; a table with one row per pass shows the value and its flag, with no band (the size of the page). */
function vitalsRow(p: PageResult, refs: VitalRefs): string {
  return `<tr data-w="${e(p.viewport)}"><th scope="row"><code>${e(p.route)}</code></th><td>${e(p.viewport)}</td>${valueCells('lcpMs', vitalValue(p, 'lcpMs'), refs.lcp, NOT_MEASURED)}${valueCells('cls', vitalValue(p, 'cls'), refs.cls, NOT_MEASURED)}${msCell(vitalValue(p, 'inpMs'))}${msCell(vitalValue(p, 'ttfbMs'))}</tr>`;
}

function vitalsPanel(ctx: PageCtx): string {
  const passes = ctx.report.pages.filter((p) => p.kind === 'page' && p.skipped === undefined);
  if (passes.length === 0) return panel('Vitals', '<p>No vitals were measured in this run.</p>');
  const refs = new Map<string, VitalRefs>();
  const refsOf = (route: string): VitalRefs => {
    const known = refs.get(route);
    if (known !== undefined) return known;
    const made = { lcp: referenceFor(ctx, route, 'lcpMs'), cls: referenceFor(ctx, route, 'cls') };
    refs.set(route, made);
    return made;
  };
  const intro = '<p class="muted">A value above its reference range has the H flag; the ranges are drawn on the Overview and Routes tabs.</p>';
  const head = '<thead><tr><th scope="col">Route</th><th scope="col">Width</th><th scope="col" colspan="2">LCP</th><th scope="col" colspan="2">CLS</th><th scope="col" class="n">INP</th><th scope="col" class="n">TTFB</th></tr></thead>';
  const table = `<table class="m"><caption>${e(plural(passes.length, 'page pass', 'page passes'))}</caption>${head}<tbody>${passes.map((p) => vitalsRow(p, refsOf(p.route))).join('')}</tbody></table>`;
  return panel('Vitals', `${intro}${scrollTable('Vitals table', table)}`);
}

const scoreCell = (score: number | null): string => `<td>${score === null ? 'n/a' : e(Math.round(score * 100))}</td>`;

/** One row per route that has a Lighthouse run (`--lighthouse`): the four scores as 0 to 100 and the largest savings. Empty when none has. The report is linked only from a run path. */
function lighthousePanel(pages: Report['pages']): string {
  const rows = pages
    .flatMap((p) => (p.lighthouse ? [{ page: p, lh: p.lighthouse }] : []))
    .map(({ page, lh }) => {
      const opportunities = lh.opportunities.length === 0 ? 'none' : `<ul>${lh.opportunities.map((o) => `<li>${e(o.title)} (${e(o.savingsMs)} ms)</li>`).join('')}</ul>`;
      const s = lh.scores;
      const evidence = isRunPath(lh.report) ? `<a href="${relativeHref(lh.report)}">report</a>` : '<span class="muted">none</span>';
      return `<tr><td><code>${e(page.route)}</code></td><td>${e(lh.formFactor)}</td>${scoreCell(s.performance)}${scoreCell(s.accessibility)}${scoreCell(s.bestPractices)}${scoreCell(s.seo)}<td>${opportunities}</td><td>${evidence}</td></tr>`;
    })
    .join('');
  if (rows === '') return '';
  const table = `<table><caption>Lighthouse scores, 0 to 100, one row per route</caption><thead><tr><th scope="col">Route</th><th scope="col">Form factor</th><th scope="col">Performance</th><th scope="col">Accessibility</th><th scope="col">Best practices</th><th scope="col">SEO</th><th scope="col">Opportunities</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table>`;
  return panel('Lighthouse (advisory)', `<p class="muted">One Lighthouse run per route, not a median: scores vary between runs. Never gating.</p>${scrollTable('Lighthouse table', table)}`);
}

export function renderPerformance(ctx: PageCtx): string {
  return [auditsPanel(ctx), budgetsPanel(ctx), vitalsPanel(ctx), lighthousePanel(ctx.report.pages)].filter((part) => part !== '').join('\n');
}
