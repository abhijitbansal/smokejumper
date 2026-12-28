import { isHashPage, redactText, type Finding, type PageResult, type RequestLogEntry } from '@smokejumper/core';
import { requestOutcome, type RequestOutcome } from '@smokejumper/report';
import { pagePatterns } from './patterns';
import { ANALYZE, type CallRef, type PageStats, type StatusMix } from './types';

const MAX_THIRD_PARTY_HOSTS = 5;
const SHARE_DECIMALS = 10_000;
const TIMING_KEYS = ['dnsMs', 'connectMs', 'ttfbMs', 'downloadMs'] as const;
const VITAL_KEYS = { lcpMs: 'lcpMs', cls: 'cls', inpMs: 'inpMs', ttfbMs: 'ttfbMs' } as const;

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const STRING_KEYS = ['method', 'url', 'resourceType', 'phase', 'failure', 'contentType', 'contentEncoding', 'cacheControl', 'initiatorType'] as const;
const NUMBER_KEYS = ['status', 'ms', 'transferBytes', 'bodyBytes'] as const;
const BOOLEAN_KEYS = ['fromCache', 'renderBlocking'] as const;

function parseTiming(v: unknown): RequestLogEntry['timing'] | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<string, number | null> = {};
  for (const k of TIMING_KEYS) {
    const x = v[k];
    if (x !== null && !isNum(x)) return undefined;
    out[k] = x;
  }
  return out as unknown as RequestLogEntry['timing'];
}

/**
 * Reads one request log file as input, not output: an item is copied key by key (by allowlist and by type), so a header,
 * a cookie or any other key a hand-edited file carries never gets through, and a URL is redacted again.
 * `null` when the value is not a list.
 */
export function parseRequestLog(raw: unknown): { entries: RequestLogEntry[]; dropped: number } | null {
  if (!Array.isArray(raw)) return null;
  const entries: RequestLogEntry[] = [];
  let dropped = 0;
  for (const item of raw) {
    if (!isObj(item) || typeof item.method !== 'string' || typeof item.url !== 'string' || typeof item.resourceType !== 'string') {
      dropped++;
      continue;
    }
    const out: Obj = {};
    for (const k of STRING_KEYS) if (typeof item[k] === 'string') out[k] = item[k];
    for (const k of NUMBER_KEYS) if (isNum(item[k])) out[k] = item[k];
    for (const k of BOOLEAN_KEYS) if (typeof item[k] === 'boolean') out[k] = item[k];
    const timing = parseTiming(item.timing);
    if (timing) out.timing = timing;
    // Free text that pack.md prints (the failure, the method) is redacted like the URL.
    for (const k of ['url', 'method', 'failure', 'resourceType'] as const) if (typeof out[k] === 'string') out[k] = redactText(out[k]);
    // `phase` is absent from an item that lacks it; nothing in `analyze` reads it.
    entries.push(out as unknown as RequestLogEntry);
  }
  return { entries, dropped };
}

/** `pathname + search` of a network call on the page's origin, `host + pathname + search` on another (D211); `null` for a URL that does not parse or is no http(s) call. */
export function callPath(url: string, pageOrigin: string, opts?: { query?: boolean }): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const tail = opts?.query === false ? u.pathname : u.pathname + u.search;
  return u.origin === pageOrigin ? tail : u.host + tail;
}

/** A log entry, and whether it is the request of a page that did not load (`markUnloaded`). */
type Entry = RequestLogEntry & { pageDidNotLoad?: true };

interface Call {
  entry: Entry;
  path: string;
  pathNoQuery: string;
  host: string;
  thirdParty: boolean;
}

/**
 * The browser stops the request for a page that answers with a download: the log has an abort, and the run has a `page` finding
 * that the page did not load. Such a document request is a failure, not a cancelled request. A page that did not load has no
 * frames, so every aborted document request of its pass is the page's own, through redirects too.
 */
function markUnloaded(page: PageResult, log: readonly RequestLogEntry[], findings: readonly Finding[]): readonly Entry[] {
  const unloaded = findings.some(
    (f) => f.source === 'page' && f.details?.kind === 'unreachable' && f.route === page.route && f.viewports.includes(page.viewport) && (f.url === page.url || (f.urls ?? []).includes(page.url)),
  );
  if (!unloaded) return log;
  return log.map((e): Entry => (e.resourceType === 'document' && e.failure?.includes('ERR_ABORTED') === true ? { ...e, pageDidNotLoad: true } : e));
}

function toCalls(log: readonly Entry[], pageOrigin: string): Call[] {
  const calls: Call[] = [];
  for (const entry of log) {
    const path = callPath(entry.url, pageOrigin);
    const pathNoQuery = callPath(entry.url, pageOrigin, { query: false });
    if (path === null || pathNoQuery === null) continue;
    const u = new URL(entry.url);
    calls.push({ entry, path, pathNoQuery, host: u.host, thirdParty: u.origin !== pageOrigin });
  }
  return calls;
}

function toRef({ entry, path }: Call): CallRef {
  const ref: CallRef = { method: entry.method, path, resourceType: entry.resourceType };
  if (entry.status !== undefined) ref.status = entry.status;
  if (entry.failure !== undefined) ref.failure = entry.failure;
  if (entry.ms !== undefined) ref.ms = entry.ms;
  if (entry.transferBytes !== undefined) ref.transferBytes = entry.transferBytes;
  if (entry.contentType !== undefined) ref.contentType = entry.contentType;
  if (entry.contentEncoding !== undefined) ref.contentEncoding = entry.contentEncoding;
  if (entry.cacheControl !== undefined) ref.cacheControl = entry.cacheControl;
  if (entry.fromCache !== undefined) ref.fromCache = entry.fromCache;
  if (entry.pageDidNotLoad === true) ref.pageDidNotLoad = true;
  return ref;
}

const byPathThenMethod = (a: CallRef, b: CallRef): number => cmp(a.path, b.path) || cmp(a.method, b.method);

const withOutcome = (calls: readonly Call[], outcome: RequestOutcome): CallRef[] =>
  calls.filter((c) => requestOutcome(c.entry) === outcome).map(toRef).sort(byPathThenMethod);

function topBy(calls: readonly Call[], field: 'ms' | 'transferBytes'): CallRef[] {
  return calls
    .filter((c) => c.entry[field] !== undefined)
    .map(toRef)
    .sort((a, b) => (b[field] as number) - (a[field] as number) || byPathThenMethod(a, b))
    .slice(0, ANALYZE.topCalls);
}

function statusClass(e: Entry): keyof StatusMix {
  if (requestOutcome(e) === 'cancelled') return 'cancelled';
  if (e.failure !== undefined) return 'failed';
  const s = e.status;
  if (s === undefined) return 'other';
  if (s >= 200 && s < 300) return '2xx';
  if (s >= 300 && s < 400) return '3xx';
  if (s >= 400 && s < 500) return '4xx';
  if (s >= 500 && s < 600) return '5xx';
  return 'other';
}

function groupCount(keys: Iterable<{ method: string; path: string }>): Map<string, { method: string; path: string; count: number }> {
  const groups = new Map<string, { method: string; path: string; count: number }>();
  for (const k of keys) {
    const id = `${k.method}\u0000${k.path}`;
    const g = groups.get(id);
    if (g) g.count++;
    else groups.set(id, { method: k.method, path: k.path, count: 1 });
  }
  return groups;
}

const byCountThenPath = (a: { count: number; path: string; method: string }, b: { count: number; path: string; method: string }): number =>
  b.count - a.count || cmp(a.path, b.path) || cmp(a.method, b.method);

function nearDuplicates(calls: readonly Call[]): PageStats['nearDuplicates'] {
  const groups = new Map<string, { method: string; path: string; count: number; queries: Set<string> }>();
  for (const c of calls) {
    const id = `${c.entry.method}\u0000${c.pathNoQuery}`;
    let g = groups.get(id);
    if (!g) {
      g = { method: c.entry.method, path: c.pathNoQuery, count: 0, queries: new Set() };
      groups.set(id, g);
    }
    g.count++;
    g.queries.add(c.path);
  }
  return [...groups.values()]
    .filter((g) => g.queries.size >= 2)
    .map((g) => ({ method: g.method, path: g.path, count: g.count, queries: g.queries.size }))
    .sort(byCountThenPath)
    .slice(0, ANALYZE.topCalls);
}

/**
 * How long a call took once its connection was open. The first call to a host pays for the lookup and the handshake, and the
 * later ones do not: held against them it would read as a slow endpoint. A phase that was not measured counts as none.
 */
function answerMs({ ms, timing }: Entry): number | undefined {
  return ms === undefined ? undefined : Math.max(0, ms - (timing?.dnsMs ?? 0) - (timing?.connectMs ?? 0));
}

function endpoints(calls: readonly Call[]): PageStats['endpoints'] {
  const groups = new Map<string, { calls: number; maxMs: number | null }>();
  for (const c of calls) {
    if (c.entry.resourceType !== 'fetch' && c.entry.resourceType !== 'xhr') continue;
    const id = `${c.entry.method} ${c.pathNoQuery}`;
    const g = groups.get(id) ?? { calls: 0, maxMs: null };
    g.calls++;
    // a cancelled request, such as a prefetch the browser dropped, took no time that anyone waited for
    const ms = requestOutcome(c.entry) === 'cancelled' ? undefined : answerMs(c.entry);
    if (ms !== undefined && (g.maxMs === null || ms > g.maxMs)) g.maxMs = ms;
    groups.set(id, g);
  }
  return [...groups].map(([endpoint, g]) => ({ endpoint, ...g })).sort((a, b) => cmp(a.endpoint, b.endpoint));
}

function thirdParty(calls: readonly Call[], total: number | null): PageStats['thirdParty'] {
  const outside = calls.filter((c) => c.thirdParty);
  const byHost = new Map<string, { requests: number; transferBytes: number }>();
  let bytes = 0;
  for (const c of outside) {
    const h = byHost.get(c.host) ?? { requests: 0, transferBytes: 0 };
    h.requests++;
    h.transferBytes += c.entry.transferBytes ?? 0;
    bytes += c.entry.transferBytes ?? 0;
    byHost.set(c.host, h);
  }
  const hosts = [...byHost]
    .map(([host, h]) => ({ host, ...h }))
    .sort((a, b) => b.transferBytes - a.transferBytes || b.requests - a.requests || cmp(a.host, b.host))
    .slice(0, MAX_THIRD_PARTY_HOSTS);
  const transferBytes = total === null ? null : bytes;
  const share = transferBytes === null || total === 0 ? null : Math.round((transferBytes / (total as number)) * SHARE_DECIMALS) / SHARE_DECIMALS;
  return { requests: outside.length, transferBytes, share, hosts };
}

function perfAudits(page: PageResult, findings: readonly Finding[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const f of findings) {
    if (f.source !== 'perf' || f.status === 'suppressed' || f.route !== page.route || !f.viewports.includes(page.viewport)) continue;
    const ruleId = f.details?.ruleId;
    if (typeof ruleId !== 'string') continue;
    counts.set(ruleId, (counts.get(ruleId) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort(([a], [b]) => cmp(a, b)));
}

/** The statuses that send a call on. A 304 answers it, so it is no redirect. */
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function pageOriginOf(url: string): { origin: string; path: string | null } {
  try {
    const u = new URL(url);
    // a hash page is a page of its own (D452): its hash is part of which page this is
    return { origin: u.origin, path: u.pathname + u.search + (isHashPage(u) ? u.hash : '') };
  } catch {
    return { origin: '', path: null };
  }
}

/**
 * The identity of a page pass across two runs: route, path and width (the base URL may differ between two runs of one group).
 * The same text `comparePages` matches `PageStats` by, so a page of a report can be told apart before its log is opened.
 */
export const passId = (page: Pick<PageResult, 'route' | 'url' | 'viewport'>): string =>
  `${page.route}\n${pageOriginOf(page.url).path ?? page.route}\n${page.viewport}`;

/** `problemCalls`: how many failed and how many cancelled calls are listed; the counts are always whole. */
export interface PageStatsOptions {
  problemCalls?: number;
}

/** The statistics of one page pass from its (already parsed) request log and the run's findings. Pure. */
export function buildPageStats(page: PageResult, log: readonly RequestLogEntry[], findings: readonly Finding[], options: PageStatsOptions = {}): PageStats {
  const problemCalls = options.problemCalls ?? ANALYZE.topCalls;
  const { origin, path } = pageOriginOf(page.url);
  const calls = toCalls(markUnloaded(page, log, findings), origin);
  const sized = calls.filter((c) => c.entry.transferBytes !== undefined);
  const transferBytes = sized.length === 0 ? null : sized.reduce((sum, c) => sum + (c.entry.transferBytes as number), 0);

  const statusMix: StatusMix = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, failed: 0, cancelled: 0, other: 0 };
  for (const c of calls) statusMix[statusClass(c.entry)]++;

  const failedAll = withOutcome(calls, 'failed');
  const cancelledAll = withOutcome(calls, 'cancelled');

  // a redirect and the answer it leads to are one call of the page: a redirect of an address to itself read as a second one
  const asked = calls.filter((c) => !REDIRECTS.has(c.entry.status ?? 0));
  const duplicates = [...groupCount(asked.map((c) => ({ method: c.entry.method, path: c.path }))).values()]
    .filter((g) => g.count >= 2)
    .sort(byCountThenPath)
    .slice(0, ANALYZE.topCalls);

  const requestLog = page.requestLog ?? '';
  const vitals = Object.fromEntries(
    Object.entries(VITAL_KEYS).map(([out, key]) => [out, isNum(page.metrics[key]) ? page.metrics[key] : null]),
  ) as PageStats['vitals'];

  const stats: PageStats = {
    key: requestLog ? (requestLog.split('/').pop() as string).replace(/\.json$/, '') : `${page.route}@${page.viewport}`,
    route: page.route,
    url: page.url,
    path: path ?? page.route,
    viewport: page.viewport,
    requestLog,
    requests: calls.length,
    transferBytes,
    unsizedRequests: calls.length - sized.length,
    thirdParty: thirdParty(calls, transferBytes),
    statusMix,
    failedCount: failedAll.length,
    failed: failedAll.slice(0, problemCalls),
    cancelledCount: cancelledAll.length,
    cancelled: cancelledAll.slice(0, problemCalls),
    slowest: topBy(calls, 'ms'),
    largest: topBy(calls, 'transferBytes'),
    duplicates,
    nearDuplicates: nearDuplicates(asked),
    endpoints: endpoints(calls),
    vitals,
    perfAudits: perfAudits(page, findings),
  };
  if (page.status === null) stats.didNotLoad = true;
  const patterns = pagePatterns(calls, page.url, vitals.lcpMs);
  if (patterns.length > 0) stats.patterns = patterns;
  if (page.specId !== undefined) stats.specId = page.specId;
  if (page.screenshot !== undefined) stats.screenshot = page.screenshot;
  if (page.screenshotFull !== undefined) stats.screenshotFull = page.screenshotFull;
  if (page.lighthouse) stats.lighthouse = { formFactor: page.lighthouse.formFactor, ...page.lighthouse.scores };
  return stats;
}
