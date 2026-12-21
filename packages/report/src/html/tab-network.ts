/**
 * The Network tab: the problems only, one row each (`data-net-row`): a page pass with a failed call, a call the perf check judged
 * slow, a slow request, a page that is heavy. Everything that went well is in the totals line. The request-log summary is computed
 * by the CLI when the page is written (`extras.network`); the three perf rules are findings of the report, and the limit a row
 * names is the one the finding was judged by (`details.threshold`), `extras.perf` only when the finding holds none. The page is
 * rendered again by `review --ingest` and `analyze --ingest` with the config of that moment, so the config's limits are shown
 * only in the "Limits used" line (Fable F42).
 */
import type { Finding } from '@smokejumper/core';
import { escapeHtml as e, relativeHref } from '../escape';
import { seenOn, type FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY } from './copy';
import type { NetworkCall, NetworkPage, NetworkSummary } from './extras';
import { fmtBytes, isRunPath, panel } from './parts';
import { runWidths, secs, slowLimits, slowRequestText, whatWasAsked } from './perf-slow';

/**
 * What a failed row shows of its calls. The summary keeps 3 failed calls of up to 120 characters each, and a failure text of any
 * length; the row shows a shorter path, a failure text cut to `SHOWN_FAILURE_MAX` and the first failed call, and the request log
 * (linked in the row) holds the rest. See D271 parts 8 and 11.
 */
const SHOWN_PATH_MAX = 36;
const SHOWN_FAILED = 1;
/** The failure text of a call has no cap in the summary; 32 holds `net::ERR_CONNECTION_REFUSED` and `net::ERR_CERT_AUTHORITY_INVALID` whole. */
const SHOWN_FAILURE_MAX = 32;
const ELLIPSIS = '…';
const BYTES_PER_KB = 1024;

/** The kinds of row, in the order the tab lists them. */
export type NetRowKind = 'failed' | 'slow-api' | 'slow-request' | 'heavy-page';
interface NetRow {
  kind: NetRowKind;
  html: string;
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The first `max - 1` characters and `…` of a longer text; counts code points, so it never cuts a surrogate pair. */
function cutTo(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}${ELLIPSIS}`;
}

/** The route of a row, and where it was seen: the screen sizes, and how many routes a grouped row stands for. */
function whereOf(ctx: PageCtx, route: string, viewports: readonly number[], group?: FindingGroup): string {
  const words = [COPY.widths(viewports, runWidths(ctx.report)), group === undefined ? null : seenOn(group)].filter((w): w is string => w !== null && w !== '');
  return `<p data-part="where"><code>${e(route)}</code>${words.length === 0 ? '' : ` <span class="muted">${e(words.join(', '))}</span>`}</p>`;
}

const rowOf = (kind: NetRowKind, where: string, text: string, extra = ''): NetRow => ({
  kind,
  html: `<li data-net-row="${kind}"><p class="nr-kind">${e(COPY.network.kind[kind])}</p>${where}<p>${text}</p>${extra}</li>`,
});

/** `GET /api/x` in a code element, then the status as words, else the failure, as text. */
function callText(call: NetworkCall): string {
  const tail = call.status !== undefined ? COPY.network.failed(call.status) : cutTo(call.failure ?? '', SHOWN_FAILURE_MAX);
  return `<code>${e(call.method)} ${e(cutTo(call.path, SHOWN_PATH_MAX))}</code>${tail === '' ? '' : ` ${e(tail)}`}`;
}

/** A page pass with a failed call: the first call the summary keeps, how many more the request log holds, and the link to it. */
function failedRow(ctx: PageCtx, page: NetworkPage): NetRow {
  const shown = page.failed.slice(0, SHOWN_FAILED);
  const first = shown[0];
  const more = page.failedCount - shown.length;
  const rest = first !== undefined && more > 0 ? `<p class="muted">${e(COPY.network.failedMore(more))}</p>` : '';
  const log = isRunPath(page.requestLog) ? `<p class="muted"><a href="${relativeHref(page.requestLog)}">${e(COPY.network.log)}</a></p>` : '';
  const text = first === undefined ? e(COPY.network.failedNone(page.failedCount)) : callText(first);
  return rowOf('failed', whereOf(ctx, page.route, [page.viewport]), text, `${rest}${log}`);
}

const detail = (f: Finding, key: string): number | null => {
  const value = f.details?.[key];
  return isNumber(value) ? value : null;
};

/** The groups of the perf findings of one rule that are not ignored. */
const groupsOf = (ctx: PageCtx, rule: string): FindingGroup[] => ctx.groups.filter((g) => g.first.source === 'perf' && g.status !== 'suppressed' && g.first.details?.ruleId === rule);

/** What a finding of the three rules says: the times or sizes of the check against the run's own limit. A finding that holds no number says what the check wrote. */
function findingText(ctx: PageCtx, kind: Exclude<NetRowKind, 'failed'>, f: Finding): string {
  const actual = detail(f, 'actual');
  const threshold = detail(f, 'threshold');
  const perf = ctx.extras.perf;
  if (kind === 'slow-request') return e(slowRequestText(f));
  if (kind === 'slow-api') {
    const limit = threshold ?? perf?.slowApiMs ?? null;
    return actual === null || limit === null ? e(f.message) : `<code>${e(whatWasAsked(f))}</code> ${e(COPY.network.slowApi(secs(actual), secs(limit)))}`;
  }
  const limit = threshold ?? (perf !== undefined ? perf.heavyPageKb * BYTES_PER_KB : null);
  return actual === null || limit === null ? e(f.message) : e(COPY.network.heavy(fmtBytes(actual), fmtBytes(limit)));
}

function findingRows(ctx: PageCtx, kind: Exclude<NetRowKind, 'failed'>): NetRow[] {
  return groupsOf(ctx, kind).map((group) => rowOf(kind, whereOf(ctx, group.first.route, group.viewports, group), findingText(ctx, kind, group.first)));
}

/** Every problem row of the run, in the order of `NetRowKind`. */
function problemRows(ctx: PageCtx): NetRow[] {
  const failed = (ctx.extras.network?.pages ?? []).filter((p) => p.failedCount > 0).map((p) => failedRow(ctx, p));
  return [...failed, ...findingRows(ctx, 'slow-api'), ...findingRows(ctx, 'slow-request'), ...findingRows(ctx, 'heavy-page')];
}

/** The number on the tab label: the rows of the tab. `null` when nothing was summarised and no finding is about the network. */
export function networkRowCount(ctx: PageCtx): number | null {
  const rows = problemRows(ctx).length;
  return ctx.extras.network === undefined && rows === 0 ? null : rows;
}

/** What went well, in one line: the page passes, the requests they made and what they moved. No line for a summary of no page pass. */
function totalsLine(summary: NetworkSummary): string {
  const { pages } = summary;
  if (pages.length === 0) return '';
  const requests = pages.reduce((sum, p) => sum + p.requests, 0).toLocaleString('en-US');
  const sizes = pages.map((p) => p.transferBytes).filter(isNumber);
  const text = sizes.length === 0 ? COPY.network.totalsNoSize(pages.length, requests) : COPY.network.totals(pages.length, requests, fmtBytes(sizes.reduce((sum, n) => sum + n, 0)));
  return `<p data-part="network-totals">${e(text)}</p>`;
}

function limitsLine(ctx: PageCtx): string {
  const perf = ctx.extras.perf;
  if (perf === undefined) return '';
  // the warn and fail limits are the ones the Performance tab names (the findings' own first, then the config), so the two tabs never differ (R12)
  const limits = slowLimits(ctx);
  return `<p class="muted" data-part="network-limits">${e(COPY.network.limits(secs(perf.slowApiMs), limits.warn ?? secs(perf.slowWarnMs), limits.fail ?? secs(perf.slowFailMs)))}</p>`;
}

function notAnalyzedPanel(items: NetworkSummary['notAnalyzed']): string {
  const list = items.map((n) => `<li><code>${e(n.route)}</code> ${e(COPY.network.notAnalyzed(n.viewport, n.reason))}</li>`).join('');
  return panel(COPY.network.notAnalyzedTitle, `<ul>${list}</ul>`, { hint: COPY.hint.notAnalyzed });
}

const NO_SUMMARY = `<p>${e(COPY.network.noSummary)}</p><p class="muted">${e(COPY.network.noSummaryWhy)}</p>`;

export function renderNetwork(ctx: PageCtx): string {
  const summary = ctx.extras.network;
  const hint = { hint: COPY.hint.network };
  const rows = problemRows(ctx);
  const hasSummary = summary !== undefined && (summary.pages.length > 0 || summary.notAnalyzed.length > 0);
  if (!hasSummary && rows.length === 0) return panel(COPY.network.title, NO_SUMMARY, hint);
  // "nothing went wrong" is said only of page passes that were read
  const clear = summary !== undefined && summary.pages.length > 0 ? `<p data-part="network-clear">${e(COPY.network.clear)}</p>` : '';
  const found = rows.length > 0 ? `<div data-part="network-problems"><ul class="netrows">${rows.map((r) => r.html).join('')}</ul></div>` : clear;
  // without the summary the rows are the findings' alone, and the page says the request logs were not read
  const totals = summary === undefined ? `<p class="muted" data-part="network-no-summary">${e(COPY.network.noSummary)} ${e(COPY.network.noSummaryWhy)}</p>` : totalsLine(summary);
  const main = panel(COPY.network.title, `<p class="muted">${e(COPY.network.intro)}</p>${found}${totals}${limitsLine(ctx)}`, hint);
  return [main, summary !== undefined && summary.notAnalyzed.length > 0 ? notAnalyzedPanel(summary.notAnalyzed) : ''].filter((part) => part !== '').join('\n');
}
