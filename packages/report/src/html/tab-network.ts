/**
 * The Network tab: one row per page pass with the numbers of its request log (calls, transfer, failures, third-party weight
 * and the slowest calls), and the page passes that had no usable log. The summary is computed by the CLI when the page is
 * written (`extras.network`); without it the tab says so and draws nothing.
 */
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import type { NetworkCall, NetworkPage } from './extras';
import { fmtMs, isRunPath, panel, scrollTable } from './parts';
import { referenceFor, valueCells } from './references';

const NOT_RECORDED = 'not recorded';
const PERCENT = 100;
const NO_SUMMARY = '<p>No request-log summary is available for this report.</p><p class="muted">The summary is computed from the files in <code>requests/</code> when the report is written; this report was written without them.</p>';

/**
 * What a pass row shows of its calls. The summary keeps 3 failed and 3 slowest calls of up to 120 characters each, and a
 * failure text of any length; at 900 page passes that is over 1 MiB, so the row shows a shorter path, a failure text cut to
 * `SHOWN_FAILURE_MAX`, the first failed call and the one slowest call, and the request log (linked in the row) holds the
 * rest. See D271 parts 8 and 11.
 */
const SHOWN_PATH_MAX = 36;
const SHOWN_SLOWEST = 1;
const SHOWN_FAILED = 1;
/** The failure text of a call has no cap in the summary; 32 holds `net::ERR_CONNECTION_REFUSED` and `net::ERR_CERT_AUTHORITY_INVALID` whole. */
const SHOWN_FAILURE_MAX = 32;
const ELLIPSIS = '…';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The first `max - 1` characters and `…` of a longer text; counts code points, so it never cuts a surrogate pair. */
function cutTo(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}${ELLIPSIS}`;
}

/** `GET /api/x` in a code element, then the status, else the failure, as text. */
function callText(call: NetworkCall, tail: string): string {
  return `<code>${e(call.method)} ${e(cutTo(call.path, SHOWN_PATH_MAX))}</code>${tail === '' ? '' : ` ${e(tail)}`}`;
}

const callItem = (call: NetworkCall, tail: string): string => `<li>${callText(call, tail)}</li>`;

/** `0`, or a folded list of the failed calls (at most the ones the summary keeps) that says how many more the request log holds. */
function failedCell(page: NetworkPage): string {
  if (page.failedCount === 0) return '<td>0</td>';
  const shown = page.failed.slice(0, SHOWN_FAILED);
  const items = shown.map((call) => callItem(call, call.status !== undefined ? String(call.status) : cutTo(call.failure ?? '', SHOWN_FAILURE_MAX))).join('');
  const more = page.failedCount - shown.length;
  const rest = more > 0 ? `<li>and ${e(more)} more in the request log</li>` : '';
  return `<td><details><summary>${e(page.failedCount)} failed</summary><ul>${items}${rest}</ul></details></td>`;
}

function thirdPartyCell(page: NetworkPage): string {
  const { requests, share } = page.thirdParty;
  if (requests === 0) return '<td>none</td>';
  const count = e(plural(requests, 'request', 'requests'));
  return `<td>${share === null ? `${count}, share not recorded` : `${e(Math.round(share * PERCENT))} % of bytes, ${count}`}</td>`;
}

function slowestCell(page: NetworkPage): string {
  if (page.slowest.length === 0) return '<td><span class="muted">no timings</span></td>';
  // one call is a plain line: a list of one is numbered "1." and reads as "I."
  const lines = page.slowest.slice(0, SHOWN_SLOWEST).map((call) => callText(call, call.ms === undefined ? '' : fmtMs(call.ms)));
  return `<td>${lines.join('<br>')}</td>`;
}

const logCell = (page: NetworkPage): string => `<td>${isRunPath(page.requestLog) ? `<a href="${relativeHref(page.requestLog)}">requests</a>` : '<span class="muted">none</span>'}</td>`;

/** One row per page pass: no band cell, as a row is one pass and not a route. */
function pageRow(ctx: PageCtx, page: NetworkPage): string {
  const requests = valueCells('requests', page.requests, referenceFor(ctx, page.route, 'requests'), NOT_RECORDED);
  const transfer = valueCells('transferBytes', page.transferBytes, referenceFor(ctx, page.route, 'transferBytes'), NOT_RECORDED);
  return `<tr data-w="${e(page.viewport)}"><th scope="row"><code>${e(page.route)}</code></th><td>${e(page.viewport)}</td>${requests}${transfer}${failedCell(page)}${thirdPartyCell(page)}${slowestCell(page)}${logCell(page)}</tr>`;
}

function pagesPanel(ctx: PageCtx, pages: readonly NetworkPage[]): string {
  const head = '<thead><tr><th scope="col">Route</th><th scope="col">Width</th><th scope="col" colspan="2">Requests</th><th scope="col" colspan="2">Transfer</th><th scope="col">Failed</th><th scope="col">Third party</th><th scope="col">Slowest call</th><th scope="col">Log</th></tr></thead>';
  const passes = plural(pages.length, 'page pass', 'page passes');
  const table = `<table class="m net"><caption>Request log summary, one row per page pass</caption>${head}<tbody>${pages.map((page) => pageRow(ctx, page)).join('')}</tbody></table>`;
  return panel('Requests by page', scrollTable('Requests by page table', table), passes);
}

function notAnalyzedPanel(items: ReadonlyArray<{ route: string; viewport: number; reason: string }>): string {
  const list = items.map((n) => `<li><code>${e(n.route)}</code> at ${e(n.viewport)} px: ${e(n.reason)}</li>`).join('');
  return panel('Not analyzed', `<ul>${list}</ul>`);
}

export function renderNetwork(ctx: PageCtx): string {
  const summary = ctx.extras.network;
  if (summary === undefined || (summary.pages.length === 0 && summary.notAnalyzed.length === 0)) return panel('Network', NO_SUMMARY);
  const parts = [summary.pages.length > 0 ? pagesPanel(ctx, summary.pages) : '', summary.notAnalyzed.length > 0 ? notAnalyzedPanel(summary.notAnalyzed) : ''];
  return parts.filter((part) => part !== '').join('\n');
}
