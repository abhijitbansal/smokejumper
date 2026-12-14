import type { PerfFindingDetails, RequestLogEntry } from '@smokejumper/core';
import { DEV_SERVER_SKIPPED, PERF_AUDITS, type PerfAuditId, type PerfRuleId, type PerfThresholds } from '@smokejumper/spec';

export interface PerfIssue {
  ruleId: PerfRuleId;
  severity: 'info' | 'low' | 'medium';
  target: string;
  message: string;
  actual: number;
  threshold: number;
  unit: PerfFindingDetails['unit'];
  url?: string;
  /** pathname and search of the resource, for `checks.perf.ignore` globs */
  path?: string;
  selector?: string;
}

export interface AuditOptions {
  origin: string;
  apiOrigins: readonly string[];
  devServer: boolean;
  thresholds: PerfThresholds;
}

const BYTES_PER_KB = 1024;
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
}

function locate(entry: RequestLogEntry, opts: AuditOptions): Located | null {
  let url: URL;
  try {
    url = new URL(entry.url);
  } catch {
    return null;
  }
  const path = url.pathname + url.search;
  return {
    entry,
    url,
    own: url.origin === opts.origin || opts.apiOrigins.includes(url.origin),
    path,
    // another origin names its host, without the scheme: `normalizeTarget` strips a leading `scheme://host`, which
    // would give it the fingerprint of the same path on the page's own origin (D211)
    label: (url.origin === opts.origin ? '' : url.host) + path,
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

const slowApi: Audit = (located, _all, { thresholds }) => {
  const issues: PerfIssue[] = [];
  for (const { entry, own, path, label } of located) {
    if (!own || (entry.resourceType !== 'fetch' && entry.resourceType !== 'xhr')) continue;
    if (entry.failure !== undefined || entry.status === undefined) continue;
    if (entry.ms === undefined || entry.ms <= thresholds.slowApiMs) continue;
    issues.push({
      ruleId: 'slow-api',
      severity: 'low',
      target: `slow-api ${entry.method} ${label}`,
      message: `${entry.method} ${label} took ${entry.ms} ms (over ${thresholds.slowApiMs} ms)`,
      actual: entry.ms,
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
];

const byTarget = (a: PerfIssue, b: PerfIssue): number => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0);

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
    const unique = new Map<string, PerfIssue>();
    for (const issue of audit(located, log, opts)) {
      const seen = unique.get(issue.target);
      if (!seen || issue.actual > seen.actual) unique.set(issue.target, issue);
    }
    out.push(...[...unique.values()].sort(byTarget));
  }
  return out;
}
