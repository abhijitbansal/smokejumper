/**
 * The top of the Performance tab: the verdict sentence (what went over a limit, how many tips, on how many routes) and the slow
 * pages and requests. A slow request is shown under the slow load of its page and screen size; one with no slow load stands
 * as a row of its own. A row says the time and the limit it went over, in seconds.
 */
import type { Finding, Report } from '@smokejumper/core';
import { levelOf } from '../classify';
import { escapeHtml as e } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { panel } from './parts';
import { slowestLoad } from './speed-facts';

const MS_PER_SECOND = 1000;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The findings of the speed checks that are not ignored: `perf` and `vitals`. */
function speedFindings(report: Report): Finding[] {
  return report.findings.filter((f) => (f.source === 'perf' || f.source === 'vitals') && f.status !== 'suppressed');
}

/** Whole seconds when it is whole, else one decimal: `12.4 s`, `10 s`, `0.8 s`. */
export const secs = (ms: number): string => `${Number((ms / MS_PER_SECOND).toFixed(1))} s`;

/** A time of a page loaded twice, to one decimal as the check writes it: the two are read against each other. */
const tenths = (ms: number): string => `${(ms / MS_PER_SECOND).toFixed(1)} s`;

/**
 * The times of a load finding: `10.7 s`, or `10.7 s, then 2.0 s` for a page over the fail limit, which is loaded twice and keeps the
 * second time in `secondMs`. Where `actual` is that same time, the first one is only in the check's message. Empty for no time.
 */
export function loadTimes(finding: Finding): string {
  const [actual, second] = [finding.details?.actual, finding.details?.secondMs];
  if (!isNumber(actual)) return '';
  if (!isNumber(second)) return secs(actual);
  if (actual !== second) return `${tenths(actual)}, then ${tenths(second)}`;
  const said = /(\d+(?:\.\d+)? m?s), then (\d+(?:\.\d+)? m?s)/.exec(finding.message);
  return said === null ? `${tenths(second)} on a second load` : `${said[1]}, then ${said[2]}`;
}

/** A load finding that says it was measured again. */
const wasLoadedTwice = (row: SlowRow): boolean => row.rule === 'slow-load' && isNumber(row.finding.details?.secondMs);

interface SlowRow {
  finding: Finding;
  rule: 'slow-load' | 'slow-request';
  band: 'warn' | 'fail';
}

/** The slow findings that are not ignored, in report order. */
function slowRows(report: Report): SlowRow[] {
  const rows: SlowRow[] = [];
  for (const finding of speedFindings(report)) {
    const ruleId = finding.details?.ruleId;
    const band = finding.details?.band;
    if (finding.source !== 'perf' || (ruleId !== 'slow-load' && ruleId !== 'slow-request') || (band !== 'warn' && band !== 'fail')) continue;
    rows.push({ finding, rule: ruleId, band });
  }
  return rows;
}

/** The limits of the run as the Performance tab says them, in seconds (`5 s`); a limit that nothing stores is undefined and the sentence names none. */
export interface SlowLimits {
  warn: string | undefined;
  fail: string | undefined;
}

/** The smallest threshold of the rows that carry one, in ms, or undefined. */
function lowestThreshold(rows: readonly SlowRow[]): number | undefined {
  const values = rows.map((r) => r.finding.details?.threshold).filter((t): t is number => isNumber(t) && t > 0);
  return values.length === 0 ? undefined : Math.min(...values);
}

/**
 * The warn and fail limits in force. The finding's own `details.threshold` is the limit the check judged by, so it is read first
 * (D363: a report drawn again with another config still names what the finding was judged by); `extras.perf` is the fallback when
 * no finding holds the limit. A request still open is a `warn` row whose threshold is the fail limit, so it is not read as the warn limit.
 */
export function slowLimits(ctx: PageCtx): SlowLimits {
  const rows = slowRows(ctx.report);
  const finished = rows.filter((r) => r.band === 'warn' && r.finding.details?.pending !== true);
  const failing = rows.filter((r) => r.band === 'fail' || r.finding.details?.pending === true);
  const warn = lowestThreshold(finished) ?? ctx.extras.perf?.slowWarnMs;
  const fail = lowestThreshold(failing) ?? ctx.extras.perf?.slowFailMs;
  return { warn: warn === undefined ? undefined : secs(warn), fail: fail === undefined ? undefined : secs(fail) };
}

/**
 * The line under the verdict: the run fails (a gating page or request), or nothing went over the fail limit. It is said only when
 * it is true: a fail-band row that does not gate (a dev server) and a budget that gates each leave it out.
 */
function longSentence(rows: readonly SlowRow[], exceeded: number, limits: SlowLimits, measured: boolean): string {
  if (rows.some((r) => r.finding.gating)) return COPY.performance.verdictBad;
  // "nothing went over" is a claim about a measure: with no page load time recorded (a 0.2 report) it is not made
  if (measured && exceeded === 0 && !rows.some((r) => r.band === 'fail')) return rows.some(wasLoadedTwice) ? COPY.performance.verdictOnce : COPY.performance.verdictOk(limits.fail);
  return '';
}

/**
 * The one count of the speed findings that are not ignored, for the verdict and for the label of the Performance tab (F6 of the 0.3
 * review): `exceeded` are the ones that must be fixed (a gating page, request or budget), `tips` the rest, `routes` the routes they are on.
 */
export function speedCounts(report: Report): { exceeded: number; tips: number; routes: number } {
  const live = speedFindings(report);
  const exceeded = live.filter((f) => levelOf(f) === 'must').length;
  return { exceeded, tips: live.length - exceeded, routes: new Set(live.map((f) => f.route)).size };
}

/** `limits exceeded, tips, routes`, and whether the run fails or nothing went over the fail limit. */
export function perfVerdict(ctx: PageCtx): string {
  const { exceeded, tips, routes } = speedCounts(ctx.report);
  const sentence = COPY.performance.verdict({ exceeded, tips, routes });
  const long = longSentence(slowRows(ctx.report), exceeded, slowLimits(ctx), slowestLoad(ctx.report) !== null);
  return `<div data-part="perf-verdict" data-state="${exceeded > 0 ? 'bad' : 'ok'}"><p><strong>${e(sentence)}</strong></p>${long === '' ? '' : `<p>${e(long)}</p>`}<p data-part="hint">${e(COPY.hint.perfVerdict)}</p></div>`;
}

/** The path and query of an address, or the fallback when it is not one. */
function pathOf(url: string, fallback: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return fallback;
  }
}

/** What the request asked for (`GET /api/feed`): the start of the check's message, which the check writes before ` took ` or ` did not finish`. */
export function whatWasAsked(finding: Finding): string {
  const asked = /^(.+?) (?:took |did not finish within )/.exec(finding.message)?.[1];
  if (asked !== undefined) return asked;
  const url = finding.details?.url;
  return typeof url === 'string' ? pathOf(url, finding.message) : finding.message;
}

/**
 * What the `slow-request` check writes in the message of a finished request that is past the fail limit and went to another
 * site (`packages/checks/src/perf-audits.ts`, D362). It is the check's own judgment, which knows `perf.apiOrigins` and
 * `perf.slowFailMs`; the report knows neither, so it reads the judgment and does not guess from the origin.
 */
const OTHER_SITE_MESSAGE = 'another site, so it does not fail the run';

/** Whether the check judged the request as another site's: a warning that is not a pending request and says so. A fail row is the app's own. */
function isOtherSite(row: SlowRow): boolean {
  if (row.band !== 'warn' || row.finding.details?.pending === true) return false;
  return row.finding.message.includes(OTHER_SITE_MESSAGE);
}

function flags(row: SlowRow, otherSite: boolean): string {
  const words: string[] = [row.finding.gating ? COPY.performance.slowFails : COPY.performance.slowWarning];
  if (row.finding.details?.pending === true) words.push(COPY.performance.slowNeverFinished);
  if (otherSite) words.push(COPY.performance.slowOtherSite);
  return words.map((word) => `<span class="sf">${e(word)}</span>`).join(' ');
}

/** The time and the limit of a row in words; a row that has no time or no limit says what the check wrote. */
function rowText(row: SlowRow): string {
  const { finding, rule } = row;
  const actual = finding.details?.actual;
  const threshold = finding.details?.threshold;
  if (!isNumber(actual) || !isNumber(threshold)) return finding.message;
  if (rule === 'slow-load') {
    if (!wasLoadedTwice(row)) return COPY.performance.slowLoad(secs(actual), secs(threshold));
    // under the fail limit on the second load it is a warning, and no limit is said: the two times are the point
    return COPY.performance.slowTwice(loadTimes(finding), row.band === 'fail' ? secs(threshold) : undefined);
  }
  const where = whatWasAsked(finding);
  return finding.details?.pending === true ? COPY.performance.slowPending(where, secs(threshold)) : COPY.performance.slowRequest(where, secs(actual), secs(threshold));
}

/** The words of one `slow-request` finding, as the Performance tab says them; the Network tab shows the same sentence. */
export function slowRequestText(finding: Finding): string {
  return rowText({ finding, rule: 'slow-request', band: 'warn' });
}

/** A request row; `lead` is what goes before its text (the page line of a request that stands alone). */
function requestItem(row: SlowRow, underLoad: boolean, lead = ''): string {
  const otherSite = isOtherSite(row);
  const marks = `${row.finding.details?.pending === true ? ' data-pending' : ''}${otherSite ? ' data-other-site' : ''}${underLoad ? ' data-under-load' : ''}`;
  return `<li data-slow="request" data-band="${row.band}"${marks}>${lead}${e(rowText(row))} ${flags(row, otherSite)}</li>`;
}

const sharesWidth = (a: readonly number[], b: readonly number[]): boolean => a.some((w) => b.includes(w));
const isSamePage = (load: Finding, request: Finding): boolean => load.route === request.route && load.url === request.url;

/** The screen sizes of the run, for the words that say where a row was seen. */
export const runWidths = (report: Report): number[] => [...new Set(report.pages.filter((p) => p.kind === 'page').map((p) => p.viewport))];

/** The page of a row and the screen sizes it was seen at. */
function pageLine(finding: Finding, ctx: PageCtx): string {
  const widths = COPY.widths(finding.viewports, runWidths(ctx.report), ctx.report.run.screens);
  return `<div><code>${e(pathOf(finding.url, finding.route))}</code>${widths === '' ? '' : ` <span class="muted">${e(widths)}</span>`}</div>`;
}

function loadItem(load: SlowRow, nested: readonly SlowRow[], ctx: PageCtx): string {
  const list = nested.length === 0 ? '' : `<ul class="nest">${nested.map((r) => requestItem(r, true)).join('')}</ul>`;
  return `<li data-slow="load" data-band="${load.band}">${pageLine(load.finding, ctx)}<p>${e(rowText(load))} ${flags(load, false)}</p>${list}</li>`;
}

/** A request with no slow load of its page and screen size above it: a top row of the list, with the page and sizes said on it. */
function aloneItem(row: SlowRow, ctx: PageCtx): string {
  return requestItem(row, false, pageLine(row.finding, ctx));
}

/** Per page, a row for the slow load and, under it, the slow requests of the same page and screen size; then the requests with no slow load. */
export function slowPanel(ctx: PageCtx): string {
  const rows = slowRows(ctx.report);
  const loads = rows.filter((r) => r.rule === 'slow-load');
  const requests = rows.filter((r) => r.rule === 'slow-request');
  const holder = (request: SlowRow): SlowRow | undefined => loads.find((l) => isSamePage(l.finding, request.finding) && sharesWidth(l.finding.viewports, request.finding.viewports));
  const underLoad = (load: SlowRow): SlowRow[] => requests.filter((r) => holder(r) === load);
  const items = [...loads.map((l) => loadItem(l, underLoad(l), ctx)), ...requests.filter((r) => holder(r) === undefined).map((r) => aloneItem(r, ctx))];
  const limits = slowLimits(ctx);
  const body =
    rows.length === 0
      ? `<p>${e(slowestLoad(ctx.report) === null ? COPY.performance.slowNotMeasured : COPY.performance.slowNone(limits.warn))}</p>`
      : `<p class="intro">${e(COPY.performance.slowIntro(limits.warn, limits.fail))}</p><ul class="slowlist">${items.join('')}</ul>`;
  return `<div data-part="slow">${panel(COPY.performance.slowTitle, body, { hint: COPY.hint.slow(limits.warn) })}</div>`;
}
