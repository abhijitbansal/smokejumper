/**
 * The tables of the Network tab (D407): the failed requests of one page pass, and the requests the browser cancelled, over the
 * run. Each row says why in plain words, with the raw status or browser error beside it. Every text of a request comes from a
 * request log file, so all of it is escaped.
 */
import { escapeHtml as e, relativeHref } from '../escape';
import { requestRaw, requestReason } from '../request-reason';
import { COPY } from './copy';
import type { NetworkCall, NetworkPage } from './extras';
import { fmtBytes, fmtMs, isRunPath, scrollTable } from './parts';
import type { LeftOut } from './tab-network-left-out';

const words = COPY.network.column;
const HEADS = [words.method, words.address, words.type, words.status, words.reason, words.time, words.size];

const recorded = (value: number | undefined, format: (n: number) => string): string => (value === undefined ? COPY.network.notRecorded : format(value));

/** Why a failed request is in no finding, under the reason of its failure; `''` for a request that a finding lists. */
export const leftOutLine = (words: string | null): string => (words === null ? '' : `<br><i data-part="left-out">${e(words)}</i>`);

function cells(call: NetworkCall, leftOut: string | null = null): string {
  const said = requestReason(call);
  return `<td>${e(call.method)}</td><td class="net-addr"><code>${e(call.path)}</code></td><td>${e(call.resourceType ?? '')}</td><td>${e(requestRaw(call))}</td>`
    + `<td class="net-why"><b>${e(said.title)}.</b> ${e(said.reason)}${leftOutLine(leftOut)}</td><td class="nowrap">${e(recorded(call.ms, fmtMs))}</td><td class="nowrap">${e(recorded(call.transferBytes, fmtBytes))}</td>`;
}

function table(label: string, heads: readonly string[], rows: readonly string[]): string {
  const head = heads.map((h) => `<th scope="col">${e(h)}</th>`).join('');
  return scrollTable(label, `<table><thead><tr>${head}</tr></thead><tbody>${rows.map((r) => `<tr>${r}</tr>`).join('')}</tbody></table>`);
}

/** The link to the whole request log of a page pass; none for a path that leaves the run. */
export function logLink(requestLog: string): string {
  return isRunPath(requestLog) ? `<a href="${relativeHref(requestLog)}">${e(COPY.network.log)}</a>` : '';
}

const moreLine = (more: number, text: (n: number) => string): string => (more > 0 ? `<p class="muted">${e(text(more))}</p>` : '');

/** The fold of a failed row: the failed requests of the pass, and how many more its file holds. None when none is listed. */
export function failedFold(page: NetworkPage, leftOut: (call: NetworkCall) => LeftOut | null): string {
  const listed = page.failed.length;
  if (listed === 0) return '';
  const more = page.failedCount - listed;
  const summary = more > 0 ? COPY.network.showSomeFailed(listed, page.failedCount) : COPY.network.showFailed(listed);
  const short = (call: NetworkCall): string | null => {
    const key = leftOut(call);
    return key === null ? null : COPY.network.leftOutShort[key];
  };
  const body = table(COPY.network.failedLabel(page.route, page.viewport), HEADS, page.failed.map((call) => cells(call, short(call))));
  return `<details data-part="net-failed"><summary>${e(summary)}</summary>${body}${moreLine(more, COPY.network.moreInFile)}</details>`;
}

/** The rows of one page pass in the cancelled table; the first one says which page it is and links its file. */
function cancelledRows(page: NetworkPage): string[] {
  const where = `<code>${e(page.route)}</code> <span class="muted">${e(COPY.findings.widthsPx(page.viewport))}</span>`;
  const link = logLink(page.requestLog);
  return (page.cancelled ?? []).map((call, i) => `<td class="net-page">${where}${i === 0 && link !== '' ? `<br>${link}` : ''}</td>${cells(call)}`);
// a cancelled request is no failure, so nothing is said of a finding for it
}

/** The one folded line at the end of the tab: how many requests the browser cancelled, and which. None when it cancelled none. */
export function cancelledFold(pages: readonly NetworkPage[]): string {
  const total = pages.reduce((sum, p) => sum + (p.cancelledCount ?? 0), 0);
  if (total === 0) return '';
  const rows = pages.flatMap(cancelledRows);
  const body = rows.length === 0 ? '' : table(COPY.network.cancelledLabel, [words.page, ...HEADS], rows);
  return `<details data-part="net-cancelled"><summary>${e(COPY.network.cancelledLine(total))}</summary>${body}${moreLine(total - rows.length, COPY.network.moreInFiles)}</details>`;
}
