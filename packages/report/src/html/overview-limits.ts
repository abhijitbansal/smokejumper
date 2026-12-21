/**
 * What kept the run from looking at everything: the routes that could not be checked (by what went wrong), the crawl's page limit,
 * the paths a signed-in run never requested, and the checks skipped for time. Built from the report's data and never from the
 * text of `warnings`, so a reworded warning cannot change what the page says.
 */
import { countRun, type Finding, type Report } from '@smokejumper/core';
import { pageKindOf, type PageKind } from '../classify';
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { panel } from './parts';

/** The largest `--max-pages` the config accepts (`crawl.maxPages` is at most this). */
const MAX_PAGES_LIMIT = 1000;

export interface UncheckedFacts {
  /** `URL` for a run whose routes stand for several URLs each, else `route` */
  unit: 'route' | 'URL';
  /** distinct routes (or URLs) that an unsuppressed `page` finding names */
  total: number;
  /** by what went wrong, most first, then in the order the report names them; `undefined` is a page message no kind matches */
  byKind: Array<[kind: PageKind | undefined, count: number]>;
}

const urlsOf = (f: Finding): string[] => (f.urls !== undefined && f.urls.length > 0 ? f.urls : [f.url]);

/** What could not be checked, counted once per route (or URL) however many widths or findings name it. */
export function uncheckedFacts(report: Report): UncheckedFacts {
  const counts = countRun(report);
  const unit = counts.urls > counts.routes ? 'URL' : 'route';
  const seen = new Map<string, PageKind | undefined>();
  for (const f of report.findings) {
    if (f.source !== 'page' || f.status === 'suppressed') continue;
    for (const key of unit === 'URL' ? urlsOf(f) : [f.route]) if (!seen.has(key)) seen.set(key, pageKindOf(f));
  }
  const byKind = new Map<PageKind | undefined, number>();
  for (const kind of seen.values()) byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
  return { unit, total: seen.size, byKind: [...byKind.entries()].sort((a, b) => b[1] - a[1]) };
}

const kindPhrase = (kind: PageKind | undefined, n: number): string =>
  `${n} ${kind === undefined ? COPY.overview.kindWordUnknown : COPY.overview.kindWord[kind]}`;

function limitItems(report: Report): Array<{ limit: string; text: string }> {
  const items: Array<{ limit: string; text: string }> = [];
  const unchecked = uncheckedFacts(report);
  if (unchecked.total > 0) {
    const why = unchecked.byKind.map(([kind, n]) => kindPhrase(kind, n)).join(', ');
    items.push({ limit: 'not-checked', text: COPY.overview.notChecked(unchecked.total, unchecked.unit, why) });
  }
  const crawl = report.run.crawl;
  if (crawl !== undefined && crawl.moreFound > 0) {
    items.push({ limit: 'page-limit', text: COPY.overview.pageLimit(crawl.maxPages, crawl.moreFound, MAX_PAGES_LIMIT) });
  }
  const safety = report.run.safety;
  if (safety !== undefined && safety.skippedPaths.length > 0) {
    const paths = safety.more > 0 ? [...safety.skippedPaths, `${safety.more} more`] : safety.skippedPaths;
    items.push({ limit: 'safety', text: COPY.overview.safety(paths) });
  }
  const timed = report.pages.filter((p) => p.skipped === 'time');
  const journeys = timed.filter((p) => p.kind === 'flows').length;
  if (timed.length > 0) items.push({ limit: 'time', text: COPY.overview.limitTime(timed.length - journeys, journeys) });
  return items;
}

/** The "What limited this run" block; empty when nothing limited it. */
export function limitsBlock(ctx: PageCtx): string {
  const items = limitItems(ctx.report);
  if (items.length === 0) return '';
  const list = `<ul class="limits">${items.map((i) => `<li data-limit="${i.limit}">${e(i.text)}</li>`).join('')}</ul>`;
  return `<div data-part="limits">${panel(COPY.overview.limitsTitle, list, { hint: COPY.hint.limits })}</div>`;
}
