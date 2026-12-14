/**
 * The Routes tab: one row per route with a line per page pass (its width, the flag of its findings, its status, its time and
 * its evidence), the finding counts, the worst LCP and transfer against their ranges, and a lazy thumbnail of each page
 * pass. Then the flows. A thumbnail is the pass's own screenshot scaled by the stylesheet, so there is no second image file
 * and, with `loading="lazy"`, no script is needed to load it.
 */
import type { PageResult } from '@smokejumper/core';
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import { evidenceLinks, flagBox, fmtMs, isRunPath, panel, scrollTable } from './parts';
import { metricCells, referenceFor, routesOf, worstOf } from './references';

const HTTP_ERROR_FROM = 400;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

type Flag = 'C' | 'B';

/** The strongest flag of each route and width: C for an unsuppressed gating finding, else B for any other unsuppressed one. */
function flagIndex(ctx: PageCtx): Map<string, Flag> {
  const flags = new Map<string, Flag>();
  for (const f of ctx.report.findings) {
    if (f.status === 'suppressed') continue;
    for (const width of f.viewports) {
      const key = `${f.route}\n${width}`;
      if (f.gating) flags.set(key, 'C');
      else if (!flags.has(key)) flags.set(key, 'B');
    }
  }
  return flags;
}

const flagCache = new WeakMap<PageCtx, Map<string, Flag>>();
function flagsOf(ctx: PageCtx): Map<string, Flag> {
  const known = flagCache.get(ctx);
  if (known !== undefined) return known;
  const made = flagIndex(ctx);
  flagCache.set(ctx, made);
  return made;
}

/** The flag and the text of one page pass: C when a gating, unsuppressed finding of the route holds this width; else B when a non-gating, unsuppressed one does; else null. */
export function passStatus(ctx: PageCtx, page: PageResult): { flag: Flag | null; text: string } {
  const flag = flagsOf(ctx).get(`${page.route}\n${page.viewport}`) ?? null;
  const base = page.skipped !== undefined ? `skipped (${page.skipped})` : page.status === null ? 'no response' : page.status >= HTTP_ERROR_FROM ? `HTTP ${page.status}` : 'ok';
  const incomplete = page.incomplete !== undefined && page.incomplete.length > 0 ? `, incomplete: ${page.incomplete.join(', ')}` : '';
  return { flag, text: `${base}${incomplete}` };
}

const FLAG_MEANING: Record<Flag, string> = { C: 'gating findings at this width', B: 'advisory findings at this width' };

function passLine(ctx: PageCtx, p: PageResult): string {
  const { flag, text } = passStatus(ctx, p);
  const flows = p.kind === 'flows' ? ' (flows)' : '';
  const box = flag === null ? '' : `${flagBox(flag, FLAG_MEANING[flag])} `;
  const links = evidenceLinks({ trace: p.trace, requestLog: p.requestLog }, false, p.screenshotFull);
  return `<span class="pass" data-w="${e(p.viewport)}"><b>${e(p.viewport)}</b>${flows} ${box}${e(text)} · ${e(fmtMs(p.durationMs))} · ${links}</span>`;
}

function thumbnail(p: PageResult): string {
  if (p.kind !== 'page' || !isRunPath(p.screenshot)) return '';
  const href = relativeHref(p.screenshot);
  return `<a class="thumb" data-w="${e(p.viewport)}" href="${href}"><img loading="lazy" alt="${e(p.route)} at ${e(p.viewport)} px" src="${href}"></a>`;
}

/** The purpose of each route that a spec states one for; the first spec of a route wins. */
function purposes(ctx: PageCtx): Map<string, string> {
  const found = new Map<string, string>();
  for (const spec of ctx.extras.specs ?? []) {
    if (typeof spec.purpose === 'string' && spec.purpose !== '' && !found.has(spec.route)) found.set(spec.route, spec.purpose);
  }
  return found;
}

/** The unsuppressed findings of each route, split into gating and advisory. */
function findingCounts(ctx: PageCtx): Map<string, { gating: number; advisory: number }> {
  const counts = new Map<string, { gating: number; advisory: number }>();
  for (const f of ctx.report.findings) {
    if (f.status === 'suppressed') continue;
    const count = counts.get(f.route) ?? { gating: 0, advisory: 0 };
    if (f.gating) count.gating += 1;
    else count.advisory += 1;
    counts.set(f.route, count);
  }
  return counts;
}

/** The passes of one route by width, then kind. */
const byWidth = (a: PageResult, b: PageResult): number => a.viewport - b.viewport || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0);

function routesPanel(ctx: PageCtx): string {
  const routes = routesOf(ctx);
  if (routes.length === 0) return panel('Routes', '<p>No page passes in this run.</p>', '0 routes · 0 page passes');
  const passes = ctx.report.pages;
  const why = purposes(ctx);
  const counts = findingCounts(ctx);
  const rows = routes
    .map((route) => {
      const own = passes.filter((p) => p.route === route).sort(byWidth);
      const purpose = why.get(route);
      const count = counts.get(route) ?? { gating: 0, advisory: 0 };
      const lcp = metricCells('lcpMs', worstOf(ctx, route, 'lcpMs'), referenceFor(ctx, route, 'lcpMs'), 'not measured');
      const transfer = metricCells('transferBytes', worstOf(ctx, route, 'transferBytes'), referenceFor(ctx, route, 'transferBytes'), 'not recorded');
      return `<tr><th scope="row"><a href="#findings" data-route="${e(route)}"><code>${e(route)}</code></a>${purpose === undefined ? '' : `<small>${e(purpose)}</small>`}</th><td>${own.map((p) => passLine(ctx, p)).join('')}</td><td>${count.gating} gating · ${count.advisory} advisory</td>${lcp}${transfer}<td>${own.map(thumbnail).join('')}</td></tr>`;
    })
    .join('');
  const head = '<thead><tr><th scope="col">Route</th><th scope="col">Page passes</th><th scope="col">Findings</th><th scope="col" colspan="3">LCP</th><th scope="col" colspan="3">Transfer</th><th scope="col">Screens</th></tr></thead>';
  const table = `<table class="m r"><caption>${e(plural(routes.length, 'route', 'routes'))}, the worst of each metric over its page passes</caption>${head}<tbody>${rows}</tbody></table>`;
  return panel('Routes', scrollTable('Routes table', table), `${plural(routes.length, 'route', 'routes')} · ${plural(passes.length, 'page pass', 'page passes')}`);
}

/** The flow results, one row per flow. */
function flowsPanel(ctx: PageCtx): string {
  const { flows } = ctx.report;
  if (flows.length === 0) return '';
  const rows = flows
    .map((f) => {
      const expectation = f.expect
        ? `<p>Expect: ${e(f.expect.text)}: ${e(f.expect.status)}</p>${f.expect.error ? `<p>${e(f.expect.error)}</p>` : ''}${f.expect.proposed === undefined ? '' : `<details><summary>Proposed expectation</summary><pre>${e(JSON.stringify(f.expect.proposed, null, 2))}</pre></details>`}`
        : '';
      return `<tr><td><code>${e(f.route)}</code></td><td>${e(f.flowId)}</td><td>${e(f.viewport)}</td><td>${e(f.status)}${f.flaky === true ? ' <span class="muted">(flaky: passed on a retry)</span>' : ''}</td><td><ol>${f.steps.map((st) => `<li>${e(st.text)}: ${e(st.status)}${st.resolvedBy ? ` (${e(st.resolvedBy)})` : ''}${st.error ? ` ${e(st.error)}` : ''}</li>`).join('')}</ol>${expectation}${f.error ? `<p>${e(f.error)}</p>` : ''}</td></tr>`;
    })
    .join('');
  return panel(
    'Flows',
    scrollTable('Flows table', `<table><caption>Flow results</caption><thead><tr><th scope="col">Route</th><th scope="col">Flow</th><th scope="col">Viewport</th><th scope="col">Status</th><th scope="col">Steps</th></tr></thead><tbody>${rows}</tbody></table>`),
  );
}

export function renderRoutes(ctx: PageCtx): string {
  return [routesPanel(ctx), flowsPanel(ctx)].filter((part) => part !== '').join('\n');
}
