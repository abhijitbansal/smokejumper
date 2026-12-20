/**
 * The Findings tab: one table row per `groupKey` group (D157), the filter controls above it and the data the script
 * filters and sorts by after it. Every filter works by hiding rows, so without the script every row is shown, the
 * suppressed ones included; the controls and the data are inert text then (`hidden` controls, a JSON block).
 */
import type { Finding, Severity } from '@smokejumper/core';
import { categoryOf, levelOf, type Category, type Level } from '../classify';
import { escapeHtml as e, relativeHref } from '../escape';
import { seenOn, type FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { dataBlock } from './embed';
import { evidenceLinks, flagBox, isRunPath, panel, scrollTable } from './parts';

export interface FindingRow {
  /** the id of the group's first finding; the row is `<tr id="finding-<id>">` */
  id: string;
  routes: string[];
  widths: number[];
  sev: Severity;
  check: string;
  /** `details.ruleId` when it is a string, else '' */
  rule: string;
  gate: 'gating' | 'advisory';
  /** the group's level: the one function of `classify.ts`, so the filter and the Overview agree */
  level: Level;
  /** the group's category */
  cat: Category;
  /** the whole group is suppressed */
  sup: boolean;
  /** lower case: every distinct route, the check, the rule, every distinct message and every distinct URL of the group (`url`, `request.url`), joined by one space; an empty part is left out */
  text: string;
}

/** The severities in the order a reader scans them; the select lists those the rows hold. */
const SEVERITY_ORDER: readonly Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

const ruleOf = (f: Finding): string => (typeof f.details?.ruleId === 'string' ? f.details.ruleId : '');

function rowOf(g: FindingGroup): FindingRow {
  const f = g.first;
  const rule = ruleOf(f);
  // the group key is the check, the target and the rule, not the message: members can word one defect differently
  const messages = new Set(g.members.map((m) => m.message));
  const urls = new Set(g.members.flatMap((m) => [m.url, m.request?.url ?? '']));
  const parts = [...g.routes, f.source, rule, ...messages, ...urls].filter((part) => part !== '');
  return {
    id: f.id,
    routes: g.routes,
    widths: g.viewports,
    sev: g.severity,
    check: f.source,
    rule,
    gate: g.gating ? 'gating' : 'advisory',
    level: levelOf(g),
    cat: categoryOf(f),
    sup: g.status === 'suppressed',
    text: parts.join(' ').toLowerCase(),
  };
}

/** One row per group, in report order: what the script filters and sorts by. */
export function findingRows(ctx: PageCtx): FindingRow[] {
  return ctx.groups.map(rowOf);
}

/** A link to the axe rule's documentation, only for an https URL. */
function helpLink(f: Finding): string {
  const url = f.details?.helpUrl;
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return '';
  return ` <a href="${e(url)}" rel="noopener noreferrer">rule help</a>`;
}

function routeCell(g: FindingGroup): string {
  const seen = seenOn(g);
  if (seen === null) return `<code>${e(g.first.route)}</code>`;
  const items = g.members
    .map((m) => `<li><code>${e(m.route)}</code> <span class="muted">${e(m.viewports.join(', '))} px, id <code>${e(m.id)}</code></span></li>`)
    .join('');
  return `<details><summary>${e(seen)}</summary><ul>${items}</ul></details>`;
}

function flagCell(g: FindingGroup): string {
  const flag = g.gating ? flagBox('C', 'gating') : g.status === 'suppressed' ? '' : flagBox('B', 'advisory');
  return `${flag}<small>${e(g.severity)} · ${g.gating ? 'gates' : e(g.status)}</small>`;
}

function targetOf(f: Finding): string {
  if (f.selector) return `<small><code>${e(f.selector)}</code></small>`;
  if (!f.request) return '';
  return `<small><code>${e(f.request.method)} ${e(f.request.url)}${f.request.status ? ` ${e(f.request.status)}` : ''}</code></small>`;
}

function messageCell(g: FindingGroup): string {
  const f = g.first;
  // the note belongs to the first member; on a row whose status is not `suppressed` it would contradict the status
  const note = f.suppression && g.status === 'suppressed' ? `<small><span class="muted">suppressed: ${e(f.suppression.reason ?? f.suppression.pattern)}</span></small>` : '';
  return `${e(f.message)}${helpLink(f)}${targetOf(f)}${note}<small>id <code>${e(f.id)}</code></small>`;
}

/** A screenshot of the run, one click away; a path outside the run gets none. */
function previewOf(f: Finding): string {
  const shot = f.evidence.screenshot;
  if (!isRunPath(shot)) return '';
  const width = f.viewports[0];
  const alt = `Screenshot of ${f.route}${width === undefined ? '' : ` at ${width} px`}`;
  const href = relativeHref(shot);
  return `<details class="shot"><summary>preview</summary><a href="${href}"><img loading="lazy" alt="${e(alt)}" src="${href}"></a></details>`;
}

/** The full-page screenshot of each page pass, by route and width: the first pass of a route and width counts. */
function fullPages(ctx: PageCtx): Map<string, string | undefined> {
  const found = new Map<string, string | undefined>();
  for (const p of ctx.report.pages) {
    const key = `${p.viewport} ${p.route}`;
    if (p.kind === 'page' && !found.has(key)) found.set(key, p.screenshotFull);
  }
  return found;
}

function tableRow(g: FindingGroup, full: ReadonlyMap<string, string | undefined>): string {
  const f = g.first;
  const width = f.viewports[0];
  const fullPage = width === undefined ? undefined : full.get(`${width} ${f.route}`);
  const widths = g.viewports.length === 0 ? '' : `${e(g.viewports.join(', '))} px`;
  return `<tr id="finding-${e(f.id)}"><td>${flagCell(g)}</td><td>${routeCell(g)}</td><td>${widths}</td><td><code>${e(f.source)}</code>${ruleOf(f) === '' ? '' : ` <code>${e(ruleOf(f))}</code>`}</td><td>${messageCell(g)}</td><td>${evidenceLinks(f.evidence, true, fullPage)}${previewOf(f)}</td></tr>`;
}

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

function select(id: string, label: string, all: string, values: readonly string[]): string {
  const options = values.map((v) => `<option value="${e(v)}">${e(v)}</option>`).join('');
  return `<label class="vh" for="${id}">${e(label)}</label><select id="${id}"><option value="">${e(all)}</option>${options}</select>`;
}

/** The controls the script shows; `hidden` in the markup, because they do nothing without it. */
function controls(rows: readonly FindingRow[]): string {
  const present = new Set(rows.map((r) => r.sev));
  const suppressed = rows.filter((r) => r.sup).length;
  const toggle = suppressed === 0 ? '' : `<label class="check"><input type="checkbox" id="f-sup"> Show suppressed (${suppressed})</label>`;
  return `<div class="filters" hidden>${select('f-route', 'Route', 'All routes', sorted(rows.flatMap((r) => r.routes)))}${select('f-sev', 'Severity', 'All severities', SEVERITY_ORDER.filter((s) => present.has(s)))}${select('f-check', 'Check', 'All checks', sorted(rows.map((r) => r.check)))}<label class="vh" for="f-gate">Gating</label><select id="f-gate"><option value="">Gating and advisory</option><option value="gating">Gating</option><option value="advisory">Advisory</option></select>${toggle}<button type="button" id="f-clear">Clear filters</button><p id="f-status" role="status"></p></div>`;
}

const HEAD = '<thead><tr><th scope="col" data-sort="flag">Flag</th><th scope="col" data-sort="route">Route</th><th scope="col" data-sort="width">Width</th><th scope="col" data-sort="check">Check and rule</th><th scope="col">Message</th><th scope="col">Evidence</th></tr></thead>';

export function renderFindings(ctx: PageCtx): string {
  const { report, groups } = ctx;
  if (report.findings.length === 0) return panel('Findings', '<p>No findings.</p>');
  const full = fullPages(ctx);
  const caption = `<caption>${e(report.findings.length)} findings in ${e(groups.length)} ${groups.length === 1 ? 'row' : 'rows'}, gating first (a defect that repeats on several routes is one row; report.json lists every finding)</caption>`;
  const table = `<table>${caption}${HEAD}<tbody>${groups.map((g) => tableRow(g, full)).join('')}</tbody></table>`;
  const rows = findingRows(ctx);
  return panel('Findings', controls(rows) + scrollTable('Findings table', table) + dataBlock('sj-findings', rows));
}
