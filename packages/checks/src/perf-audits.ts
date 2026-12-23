import { isLongRequest, isStream, redactForIdentity,type PerfFindingDetails, type RequestLogEntry } from '@smokejumper/core';
import { DEV_SERVER_SKIPPED, PERF_AUDITS, type PerfAuditId, type PerfBudgets, type PerfRuleId, type PerfThresholds } from '@smokejumper/spec';
import { isOwnSite } from './own-site';

export interface PerfIssue {
  ruleId: PerfRuleId;
  severity: 'info' | 'low' | 'medium' | 'high';
  target: string;
  message: string;
  actual: number;
  threshold: number;
  unit: PerfFindingDetails['unit'];
  url?: string;
  /** pathname and search of the resource, for `checks.perf.ignore` globs */
  path?: string;
  selector?: string;
  /** This issue fails the run (`slow-request` over the fail limit on the app's own origin, or `slow-load` over its fail limit); the check decides whether a dev server lets it. */
  gates?: boolean;
  /** `slow-load` and `slow-request`: which limit the measure went over. It is part of the target. */
  band?: 'warn' | 'fail';
  /** `slow-request`: the request had not finished, so `actual` is how long it had been open. */
  pending?: true;
  /** `slow-load`: the time of the second load, in ms; `actual` is the first. */
  secondMs?: number;
}

/** What one page pass measured, for the budgets. `lcpMs` is null when the browser reported no Largest Contentful Paint. */
export interface BudgetMeasured {
  lcpMs: number | null;
  cls: number;
  transferBytes: number;
  requests: number;
}

export interface AuditOptions {
  origin: string;
  apiOrigins: readonly string[];
  devServer: boolean;
  thresholds: PerfThresholds;
  /** Config `perf.longRequests`: pathname globs of requests that are meant to be long; `slow-request` never reads them. */
  longRequests: readonly string[];
  /** The addresses of the page's own document, set when `slow-load` reports the page: its time is in that finding. */
  reportedPage?: ReadonlySet<string>;
  /**
   * The addresses asked for during a load that was over the fail limit while a second load was under it: one slow moment, so
   * a slow request among them warns and does not fail (D432).
   */
  slowOnce?: ReadonlySet<string>;
  /** How long a second load took over a slow request. One it says nothing about is not here, and is judged by the first load. */
  again?: ReadonlyMap<RequestLogEntry, number>;
}

const BYTES_PER_KB = 1024;
/** What a right-sized picture has to save before `oversized-image` is worth a row: less is not worth a second file. */
const MIN_IMAGE_SAVING_BYTES = 100 * BYTES_PER_KB;
const TEXT_TYPES = new Set([
  'application/javascript',
  'application/x-javascript',
  'application/json',
  'application/xml',
  'application/manifest+json',
  'image/svg+xml',
]);
const STATIC_TYPES = new Set(['script', 'stylesheet', 'image', 'font', 'media']);

const kb = (bytes: number): string => (bytes / BYTES_PER_KB).toFixed(1);

/** An entry with its URL read: `path` for globs, `label` for targets and messages (the D211 convention). */
interface Located {
  entry: RequestLogEntry;
  url: URL;
  /** the page's origin or one of `apiOrigins` */
  own: boolean;
  path: string;
  label: string;
  /** `label` without the query: a cache-busting query must not give every run a new fingerprint */
  labelNoQuery: string;
}

function locate(entry: RequestLogEntry, opts: Pick<AuditOptions, 'origin' | 'apiOrigins'>): Located | null {
  let url: URL;
  try {
    url = new URL(entry.url);
  } catch {
    return null;
  }
  // a `blob:` or `data:` address is made in the page: it has no server, no header and no cache to judge (D430)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const path = url.pathname + url.search;
  // another origin names its host, without the scheme: `normalizeTarget` strips a leading `scheme://host`, which
  // would give it the fingerprint of the same path on the page's own origin (D211)
  const host = url.origin === opts.origin ? '' : url.host;
  return {
    entry,
    url,
    own: url.origin === opts.origin || opts.apiOrigins.includes(url.origin),
    path,
    label: host + path,
    labelNoQuery: host + url.pathname,
  };
}

const succeeded = (e: RequestLogEntry): boolean => e.status !== undefined && e.status >= 200 && e.status <= 299;

function mediaType(contentType: string): string {
  return (contentType.split(';')[0] ?? '').trim().toLowerCase();
}

function isTextType(contentType: string): boolean {
  const type = mediaType(contentType);
  if (type === 'text/event-stream') return false;
  return type.startsWith('text/') || TEXT_TYPES.has(type) || type.endsWith('+json') || type.endsWith('+xml');
}

function isUncompressed(contentEncoding: string | undefined): boolean {
  const encoding = (contentEncoding ?? '').trim().toLowerCase();
  return encoding === '' || encoding === 'identity';
}

function hasDirective(cacheControl: string, directive: string): boolean {
  return cacheControl.split(',').some((part) => (part.split('=')[0] ?? '').trim().toLowerCase() === directive);
}

type Audit = (located: Located[], all: readonly RequestLogEntry[], opts: AuditOptions) => PerfIssue[];

const uncompressedText: Audit = (located, _all, { thresholds }) => {
  const threshold = thresholds.uncompressedTextMinKb * BYTES_PER_KB;
  const issues: PerfIssue[] = [];
  for (const { entry, own, path, label } of located) {
    if (!own || !succeeded(entry) || entry.fromCache === true) continue;
    if (entry.bodyBytes === undefined || entry.bodyBytes <= threshold) continue;
    if (entry.contentType === undefined || !isTextType(entry.contentType) || !isUncompressed(entry.contentEncoding)) continue;
    issues.push({
      ruleId: 'uncompressed-text',
      severity: 'low',
      target: `uncompressed-text ${label}`,
      message: `${label} (${mediaType(entry.contentType)}, ${kb(entry.bodyBytes)} KB) was sent without compression`,
      actual: entry.bodyBytes,
      threshold,
      unit: 'bytes',
      url: entry.url,
      path,
    });
  }
  return issues;
};

const noCacheStatic: Audit = (located) => {
  const issues: PerfIssue[] = [];
  for (const { entry, own, path, label } of located) {
    if (!own || !succeeded(entry) || entry.method !== 'GET' || !STATIC_TYPES.has(entry.resourceType)) continue;
    const header = (entry.cacheControl ?? '').trim();
    const missing = header === '';
    if (!missing && !hasDirective(header, 'no-store')) continue;
    issues.push({
      ruleId: 'no-cache-static',
      severity: 'info',
      target: `no-cache-static ${label}`,
      message: missing ? `${label} has no Cache-Control header` : `${label} is served with Cache-Control: no-store`,
      actual: entry.transferBytes ?? entry.bodyBytes ?? 0,
      threshold: 0,
      unit: 'bytes',
      url: entry.url,
      path,
    });
  }
  return issues;
};

const largeJs: Audit = (located, _all, { thresholds }) => {
  const threshold = thresholds.largeJsKb * BYTES_PER_KB;
  const issues: PerfIssue[] = [];
  for (const { entry, path, label } of located) {
    if (!succeeded(entry) || entry.resourceType !== 'script') continue;
    if (entry.transferBytes === undefined || entry.transferBytes <= threshold) continue;
    issues.push({
      ruleId: 'large-js',
      severity: 'low',
      target: `large-js ${label}`,
      message: `${label} transfers ${kb(entry.transferBytes)} KB of JavaScript (over ${thresholds.largeJsKb} KB)`,
      actual: entry.transferBytes,
      threshold,
      unit: 'bytes',
      url: entry.url,
      path,
    });
  }
  return issues;
};

/** Counts every entry, whatever its status or origin: the page's cost is what the browser downloaded. */
const heavyPage: Audit = (_located, all, { thresholds }) => {
  const threshold = thresholds.heavyPageKb * BYTES_PER_KB;
  const total = all.reduce((sum, e) => sum + (e.transferBytes ?? 0), 0);
  if (total <= threshold) return [];
  return [
    {
      ruleId: 'heavy-page',
      severity: 'low',
      target: 'heavy-page',
      message: `The page transfers ${kb(total)} KB in ${all.length} requests (over ${thresholds.heavyPageKb} KB)`,
      actual: total,
      threshold,
      unit: 'bytes',
    },
  ];
};

/** A duration for a message: seconds with one decimal (`7.0 s`). */
const secondsOf = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
/** A limit for a message: whole seconds as they are written in the config (`5 s`, `2.5 s`). */
const limitOf = (ms: number): string => `${ms / 1000} s`;

/**
 * What `slow-request` says about one request, or null. Never read, finished or not: a failed request, media, a stream
 * (`isStream`) and a path of `perf.longRequests`. A finished request is judged by its time; one that has not finished is
 * judged by how long it had been open (`pendingMs`, set when the pass ended) and only ever warns, and only while it has had
 * no response at all. One that a second load got within the warn limit is not slow (D432).
 */
function slowRequestIssue(located: Located, { thresholds, longRequests, reportedPage, slowOnce, again }: AuditOptions): PerfIssue | null {
  const { entry, own, path, labelNoQuery } = located;
  const second = again?.get(entry);
  if (entry.failure !== undefined || entry.resourceType === 'media' || isStream(entry)) return null;
  if (isLongRequest(entry.url, longRequests)) return null;
  if (entry.resourceType === 'document' && reportedPage?.has(entry.url)) return null;
  const where = `${entry.method} ${labelNoQuery}`;
  const { slowWarnMs, slowFailMs } = thresholds;
  if (second !== undefined && second <= slowWarnMs) return null;
  const base = { ruleId: 'slow-request', unit: 'ms', url: entry.url, path } as const;
  if (entry.ms === undefined) {
    // an answered request that never ended is not hung: the browser reports a request finished only once the page has read
    // its body, so a fire-and-forget fetch or a framework prefetch would be open for ever. A body that stalls after its
    // headers looks the same and is not reported either (D313).
    if (entry.status !== undefined) return null;
    if (entry.pendingMs === undefined || entry.pendingMs <= slowFailMs) return null;
    return {
      ...base,
      severity: 'medium',
      band: 'warn',
      pending: true,
      target: `slow-request warn ${where}`,
      message: `${where} did not finish within ${limitOf(slowFailMs)}`,
      actual: entry.pendingMs,
      threshold: slowFailMs,
    };
  }
  if (entry.ms <= slowWarnMs) return null;
  const once = second === undefined ? slowOnce?.has(entry.url) === true : second <= slowFailMs;
  if (entry.ms > slowFailMs && own && !once) {
    return {
      ...base,
      severity: 'high',
      band: 'fail',
      gates: true,
      target: `slow-request fail ${where}`,
      message: `${where} took ${secondsOf(entry.ms)} (over ${limitOf(slowFailMs)})`,
      actual: entry.ms,
      threshold: slowFailMs,
    };
  }
  // another site is never ours to fail, and one slow moment fails nothing: past the fail limit these only warn, and say why
  const why = !own ? 'another site' : second === undefined ? 'the page loaded under the limit the second time' : `${secondsOf(second)} on a second load`;
  const excused = entry.ms > slowFailMs ? `; ${why}, so it does not fail the run` : '';
  return {
    ...base,
    severity: 'medium',
    band: 'warn',
    target: `slow-request warn ${where}`,
    message: `${where} took ${secondsOf(entry.ms)} (over ${limitOf(slowWarnMs)}${excused})`,
    actual: entry.ms,
    threshold: slowWarnMs,
  };
}

const slowRequest: Audit = (located, _all, opts) =>
  located.flatMap((one) => slowRequestIssue(one, opts) ?? []);

/**
 * The time `slow-api` reads: that of an answered API call of the app's own that was over its limit, the second time too
 * when a second load timed it.
 */
function slowApiTime({ entry, own }: Located, { thresholds, again }: AuditOptions): number | null {
  if (!own || (entry.resourceType !== 'fetch' && entry.resourceType !== 'xhr')) return null;
  if (entry.failure !== undefined || entry.status === undefined) return null;
  if (entry.ms === undefined || entry.ms <= thresholds.slowApiMs) return null;
  const second = again?.get(entry);
  return second === undefined || second > thresholds.slowApiMs ? entry.ms : null;
}

/**
 * The requests of the first load that `slow-request` would report, each with the limit a second load has to wait past to
 * say whether it is slow again. A slow API call under those limits is judged by the first load: it is no reason to load a
 * page again.
 */
export function slowSuspects(log: readonly RequestLogEntry[], opts: AuditOptions): Array<{ entry: RequestLogEntry; untilMs: number }> {
  const { slowWarnMs, slowFailMs } = opts.thresholds;
  return log.flatMap((entry) => {
    const one = locate(entry, opts);
    const issue = one === null ? null : slowRequestIssue(one, opts);
    return issue === null ? [] : [{ entry, untilMs: issue.actual > slowFailMs ? slowFailMs : slowWarnMs }];
  });
}

/** A second load of a page with something slow: its time and those of the slow requests, or why it gave none. */
export type SecondLoad = { ms: number; requests?: ReadonlyMap<RequestLogEntry, number> } | { failed: 'failed' | 'gave another page' | 'could not be compared' };

/** A page whose first load was over the fail limit: a second one under it makes this a warning, anything else a failure. */
function overTheLimit(loadMs: number, { slowWarnMs, slowFailMs }: PerfThresholds, second: SecondLoad | undefined): PerfIssue {
  const base = { ruleId: 'slow-load', unit: 'ms', actual: loadMs } as const;
  const secondMs = second !== undefined && 'ms' in second ? second.ms : undefined;
  const both = secondMs === undefined ? undefined : `Page took ${secondsOf(loadMs)}, then ${secondsOf(secondMs)} on a second load`;
  if (both !== undefined && secondMs !== undefined && secondMs <= slowFailMs) {
    return { ...base, severity: 'medium', band: 'warn', target: 'slow-load warn', message: both, threshold: slowWarnMs, secondMs };
  }
  const why = second !== undefined && 'failed' in second ? `, and a second load ${second.failed}` : '';
  return {
    ...base,
    severity: 'high',
    band: 'fail',
    gates: true,
    target: 'slow-load fail',
    message: `${both ?? `Page took ${secondsOf(loadMs)} to load${why}`} (over ${limitOf(slowFailMs)})`,
    threshold: slowFailMs,
    ...(secondMs === undefined ? {} : { secondMs }),
  };
}

/**
 * `slow-load`: the page's own load time (`loadEventEnd` of its navigation, in whole ms), or null when it was not read. A
 * time of 0 means the load had not ended, which is no measurement. Over `slowWarnMs` it warns; over `slowFailMs` it fails
 * the run (the check decides whether a dev server lets it), unless the `second` load was under it (D432). A `second` load
 * within `slowWarnMs` leaves nothing to report. The band is part of the target, so a baselined warning does not cover a
 * later failure. Pure.
 */
export function slowLoadIssue(loadMs: number | null, thresholds: PerfThresholds, second?: SecondLoad): PerfIssue | null {
  if (loadMs === null || !Number.isFinite(loadMs) || loadMs <= 0) return null;
  const { slowWarnMs, slowFailMs } = thresholds;
  if (loadMs <= slowWarnMs) return null;
  const secondMs = second !== undefined && 'ms' in second ? second.ms : undefined;
  if (secondMs !== undefined && secondMs <= slowWarnMs) return null;
  if (loadMs > slowFailMs) return overTheLimit(loadMs, thresholds, second);
  const base = { ruleId: 'slow-load', unit: 'ms', actual: loadMs } as const;
  const measured = secondMs === undefined ? ' to load' : `, then ${secondsOf(secondMs)} on a second load`;
  return {
    ...base,
    severity: 'medium',
    band: 'warn',
    target: 'slow-load warn',
    message: `Page took ${secondsOf(loadMs)}${measured} (over ${limitOf(slowWarnMs)})`,
    threshold: slowWarnMs,
    ...(secondMs === undefined ? {} : { secondMs }),
  };
}

const slowApi: Audit = (located, _all, opts) => {
  const { thresholds } = opts;
  const issues: PerfIssue[] = [];
  for (const one of located) {
    const { path, label } = one;
    // a request `slow-request` reports is not reported twice
    const ms = slowRequestIssue(one, opts) === null ? slowApiTime(one, opts) : null;
    if (ms === null) continue;
    const { entry } = one;
    issues.push({
      ruleId: 'slow-api',
      severity: 'low',
      target: `slow-api ${entry.method} ${label}`,
      message: `${entry.method} ${label} took ${ms} ms (over ${thresholds.slowApiMs} ms)`,
      actual: ms,
      threshold: thresholds.slowApiMs,
      unit: 'ms',
      url: entry.url,
      path,
    });
  }
  return issues;
};

const renderBlocking: Audit = (located, _all, { thresholds }) => {
  const cssThreshold = thresholds.renderBlockingCssKb * BYTES_PER_KB;
  const issues: PerfIssue[] = [];
  for (const { entry, path, label } of located) {
    if (!succeeded(entry) || entry.renderBlocking !== true) continue;
    const base = { ruleId: 'render-blocking', severity: 'info', target: `render-blocking ${label}`, unit: 'bytes', url: entry.url, path } as const;
    if (entry.resourceType === 'script') {
      issues.push({ ...base, message: `${label} is a render-blocking script in the head`, actual: entry.transferBytes ?? 0, threshold: 0 });
    } else if (entry.resourceType === 'stylesheet' && entry.transferBytes !== undefined && entry.transferBytes > cssThreshold) {
      issues.push({
        ...base,
        message: `${label} is a render-blocking stylesheet of ${kb(entry.transferBytes)} KB (over ${thresholds.renderBlockingCssKb} KB)`,
        actual: entry.transferBytes,
        threshold: cssThreshold,
      });
    }
  }
  return issues;
};

/** The audits that read the request log, by rule id. The image and coverage audits read the page and live elsewhere. */
const AUDITS: ReadonlyArray<readonly [PerfAuditId, Audit]> = [
  ['uncompressed-text', uncompressedText],
  ['no-cache-static', noCacheStatic],
  ['large-js', largeJs],
  ['heavy-page', heavyPage],
  ['slow-api', slowApi],
  ['render-blocking', renderBlocking],
  ['slow-request', slowRequest],
];

export interface ImageSample {
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  renderedWidth: number;
  renderedHeight: number;
  top: number;
  lazy: boolean;
  selector: string;
}

const byTarget = (a: PerfIssue, b: PerfIssue): number => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0);

/** The same target twice gives one issue, the one with the larger `actual`; the result is ordered by target. */
function uniqueByTarget(issues: readonly PerfIssue[]): PerfIssue[] {
  const unique = new Map<string, PerfIssue>();
  for (const issue of issues) {
    const seen = unique.get(issue.target);
    if (!seen || issue.actual > seen.actual) unique.set(issue.target, issue);
  }
  return [...unique.values()].sort(byTarget);
}

/** The log entry an image was loaded through: a 2xx answer for the redacted source; a `data:` or `blob:` source has none. */
function imageEntry(src: string, log: readonly RequestLogEntry[]): RequestLogEntry | undefined {
  if (src.startsWith('data:') || src.startsWith('blob:')) return undefined;
  const logged = redactForIdentity(src);
  return log.find((e) => e.url === logged && succeeded(e));
}

const isVector = (contentType: string | undefined): boolean => mediaType(contentType ?? '').startsWith('image/svg');

/**
 * The image audits over what the page showed: `oversized-image` (more than `oversizedImageRatio` times the pixels the
 * screen needs) and `lazy-offscreen` (no `loading="lazy"` and more than two viewport heights down). An image counts
 * only when the log has a 2xx answer for it with a body size; a vector image, a `data:` or `blob:` source, an image
 * that never loaded (natural width 0) and an image with no log entry give nothing. Pure.
 */
export function auditImages(
  images: readonly ImageSample[],
  log: readonly RequestLogEntry[],
  opts: { origin: string; viewportHeight: number; devicePixelRatio: number; thresholds: PerfThresholds },
): PerfIssue[] {
  const { thresholds } = opts;
  const lazyLimit = 2 * opts.viewportHeight;
  const oversized: PerfIssue[] = [];
  const offscreen: PerfIssue[] = [];
  for (const image of images) {
    if (image.naturalWidth <= 0) continue;
    const entry = imageEntry(image.src, log);
    if (entry === undefined || entry.bodyBytes === undefined || isVector(entry.contentType)) continue;
    const found = locate(entry, { origin: opts.origin, apiOrigins: [] });
    if (found === null) continue;
    const { path, label } = found;
    const base = { url: entry.url, path, selector: image.selector };

    const renderedArea = image.renderedWidth * image.renderedHeight;
    const neededPixels = renderedArea * opts.devicePixelRatio ** 2;
    const naturalArea = image.naturalWidth * image.naturalHeight;
    // by estimate, a file sized for where it is shown is smaller by the share of its pixels that are not needed
    const saved = entry.bodyBytes * (1 - neededPixels / naturalArea);
    const overShown = renderedArea > 0 && naturalArea > thresholds.oversizedImageRatio * neededPixels;
    if (overShown && saved >= MIN_IMAGE_SAVING_BYTES && entry.bodyBytes > thresholds.oversizedImageMinKb * BYTES_PER_KB) {
      const ratio = naturalArea / neededPixels;
      oversized.push({
        ...base,
        ruleId: 'oversized-image',
        severity: 'low',
        target: `oversized-image ${label}`,
        message: `Image ${label} is ${image.naturalWidth}x${image.naturalHeight} but shown at ${image.renderedWidth}x${image.renderedHeight} (${ratio.toFixed(1)} times the pixels needed), ${kb(entry.bodyBytes)} KB`,
        actual: Math.round(ratio * 10) / 10,
        threshold: thresholds.oversizedImageRatio,
        unit: 'ratio',
      });
    }
    if (!image.lazy && image.top > lazyLimit && entry.bodyBytes > thresholds.lazyImageMinKb * BYTES_PER_KB) {
      offscreen.push({
        ...base,
        ruleId: 'lazy-offscreen',
        severity: 'info',
        target: `lazy-offscreen ${label}`,
        message: `Image ${label} starts ${Math.round(image.top)} px down the page and has no loading="lazy"`,
        actual: Math.round(image.top),
        threshold: lazyLimit,
        unit: 'px',
      });
    }
  }
  return [...uniqueByTarget(oversized), ...uniqueByTarget(offscreen)];
}

export interface CoverageFunction {
  ranges: Array<{ startOffset: number; endOffset: number; count: number }>;
}

/**
 * How many of the `sourceLength` offsets of a script no function ran. The ranges are applied in the order given and a
 * later one overwrites an earlier one (V8 lists the whole script first, then the nested functions); an offset no range
 * covers counts as unused.
 */
export function unusedBytes(sourceLength: number, functions: readonly CoverageFunction[]): number {
  const used = new Uint8Array(sourceLength);
  for (const fn of functions) {
    for (const { startOffset, endOffset, count } of fn.ranges) {
      used.fill(count > 0 ? 1 : 0, Math.max(0, startOffset), Math.min(sourceLength, endOffset));
    }
  }
  return sourceLength - used.reduce((sum, flag) => sum + flag, 0);
}

/**
 * `unused-js` over scripts of the page (`url` already redacted): the share of unused bytes must exceed `unusedJsPercent`
 * and the unused bytes themselves `unusedJsMinKb`, so a large framework chunk that is mostly unused on a small page
 * stays silent. Pure.
 */
export function auditUnusedJs(
  scripts: ReadonlyArray<{ url: string; sourceLength: number; unused: number }>,
  opts: { origin: string; apiOrigins?: readonly string[]; thresholds: PerfThresholds },
): PerfIssue[] {
  const { thresholds } = opts;
  const floor = thresholds.unusedJsMinKb * BYTES_PER_KB;
  const own = [opts.origin, ...(opts.apiOrigins ?? [])];
  const issues: PerfIssue[] = [];
  for (const { url, sourceLength, unused } of scripts) {
    // integers on both sides, so exactly 60 percent is not over 60 percent
    if (unused * 100 <= thresholds.unusedJsPercent * sourceLength || unused <= floor) continue;
    // what a third party ships is not the owner's to trim; `large-js` and `heavy-page` still count its size
    if (URL.canParse(url) && !isOwnSite(new URL(url).origin, own)) continue;
    const found = locate({ method: 'GET', url, resourceType: 'script', phase: 'load' }, { origin: opts.origin, apiOrigins: [] });
    if (found === null) continue;
    const percent = Math.round((unused / sourceLength) * 100);
    issues.push({
      ruleId: 'unused-js',
      severity: 'low',
      target: `unused-js ${found.label}`,
      message: `${found.label} is ${percent}% unused on this page (${kb(unused)} KB of ${kb(sourceLength)} KB)`,
      actual: percent,
      threshold: thresholds.unusedJsPercent,
      unit: 'percent',
      url,
      path: found.path,
    });
  }
  return uniqueByTarget(issues);
}

/** At most four decimals, with no trailing zeros: `0.1235`, `0.5`, `0`. */
const fourDecimals = (n: number): number => Math.round(n * 10_000) / 10_000;

/**
 * The budget findings of one page pass, in the order LCP, CLS, transfer, requests. A budget counts only when it is set
 * and the measured value is strictly over it; an LCP the browser did not report is never over. The LCP is compared
 * rounded to a whole millisecond, as the report shows it. Pure. A budget finding is `medium`; whether it gates is the
 * check's decision, not this function's.
 */
export function auditBudgets(budgets: PerfBudgets, measured: BudgetMeasured): PerfIssue[] {
  const issues: PerfIssue[] = [];
  if (budgets.lcpMs !== undefined && measured.lcpMs !== null && Math.round(measured.lcpMs) > budgets.lcpMs) {
    const actual = Math.round(measured.lcpMs);
    issues.push({
      ruleId: 'budget-lcp',
      severity: 'medium',
      target: 'budget:lcpMs',
      message: `LCP ${actual} ms is over the budget of ${budgets.lcpMs} ms`,
      actual,
      threshold: budgets.lcpMs,
      unit: 'ms',
    });
  }
  if (budgets.cls !== undefined && measured.cls > budgets.cls) {
    issues.push({
      ruleId: 'budget-cls',
      severity: 'medium',
      target: 'budget:cls',
      message: `CLS ${fourDecimals(measured.cls)} is over the budget of ${budgets.cls}`,
      actual: measured.cls,
      threshold: budgets.cls,
      unit: 'score',
    });
  }
  if (budgets.transferKb !== undefined && measured.transferBytes > budgets.transferKb * BYTES_PER_KB) {
    issues.push({
      ruleId: 'budget-transfer',
      severity: 'medium',
      target: 'budget:transferKb',
      message: `The page transfers ${kb(measured.transferBytes)} KB, over the budget of ${budgets.transferKb} KB`,
      actual: measured.transferBytes,
      threshold: budgets.transferKb * BYTES_PER_KB,
      unit: 'bytes',
    });
  }
  if (budgets.requests !== undefined && measured.requests > budgets.requests) {
    issues.push({
      ruleId: 'budget-requests',
      severity: 'medium',
      target: 'budget:requests',
      message: `The page makes ${measured.requests} requests, over the budget of ${budgets.requests}`,
      actual: measured.requests,
      threshold: budgets.requests,
      unit: 'count',
    });
  }
  return issues;
}

/**
 * The audits over one page's request log. Pure: an entry that lacks a field an audit needs is skipped. The same rule
 * and target twice gives one issue, the one with the larger `actual`; the order is `PERF_AUDITS`, then target.
 */
export function auditRequests(log: readonly RequestLogEntry[], opts: AuditOptions): PerfIssue[] {
  const located = log.flatMap((entry) => locate(entry, opts) ?? []);
  const skipped: readonly PerfRuleId[] = opts.devServer ? DEV_SERVER_SKIPPED : [];
  const out: PerfIssue[] = [];
  for (const rule of PERF_AUDITS) {
    const audit = AUDITS.find(([id]) => id === rule)?.[1];
    if (!audit || skipped.includes(rule)) continue;
    out.push(...uniqueByTarget(audit(located, log, opts)));
  }
  return out;
}
