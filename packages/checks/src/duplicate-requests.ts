import { createHash } from 'node:crypto';
import type { Page, Request as PwRequest } from 'playwright';
import {
  matchesRequestPattern,
  parseRequestPattern,
  type ParsedRequestPattern,
  type Suppression,
} from '@smokejumper/spec';
import type { CheckContext, CheckPlugin, CheckSession, RawFinding } from '@smokejumper/core';

export interface DuplicateLogEntry {
  /** when the request was sent, in ms: the browser's own time (see `sentTimes`), or when this process heard of it */
  t: number;
  /** `t` is when this process heard of the request, which can be later than the browser sent it */
  heardOnly?: boolean;
  method: string;
  url: string;
  bodyHash: string;
  phase: string;
  headers: Record<string, string>;
  status?: number;
  failed?: boolean;
}

export interface DuplicateGroup {
  method: string;
  url: string;
  phase: string;
  count: number;
  times: number[];
  status?: number;
  suppressedBy?: Suppression;
}

function isPrefetch(h: Record<string, string>): boolean {
  const get = (name: string): string => (h[name] ?? '').toLowerCase();
  return get('purpose') === 'prefetch' || get('sec-purpose').includes('prefetch') || get('next-router-prefetch') === '1';
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

function isPolling(entries: readonly DuplicateLogEntry[]): boolean {
  if (entries.length < 3) return false;
  const gaps = entries.slice(1).map((e, i) => ({ ms: e.t - (entries[i] as DuplicateLogEntry).t, late: e.heardOnly === true }));
  const m = median(gaps.map((g) => g.ms));
  // a request only heard of may have been sent earlier, so its gap may read long; a short gap still counts against polling
  return m >= 200 && gaps.every((g) => m - g.ms <= m * 0.2 && (g.late || g.ms - m <= m * 0.2));
}

/**
 * The log with the time the browser sent each request in place of the time this process heard of it. On a loaded computer the two
 * are hundreds of ms apart and not evenly so: an even poll looked like a duplicate. A request with no answer has no browser time
 * and keeps the time it was heard, moved by the smallest difference seen between the two clocks (a remote browser has its own).
 */
export function sentTimes(log: ReadonlyArray<DuplicateLogEntry & { sentAt?: number }>): DuplicateLogEntry[] {
  const lags = log.flatMap((e) => (e.sentAt === undefined ? [] : [e.t - e.sentAt]));
  if (lags.length === 0) return [...log];
  const offset = lags.reduce((least, lag) => Math.min(least, lag));
  return log.map(({ sentAt, ...e }) => (sentAt === undefined ? { ...e, t: e.t - offset, heardOnly: true } : { ...e, t: sentAt }));
}

export function findDuplicateRequests(
  log: DuplicateLogEntry[],
  opts: { windowMs: number; allow: Suppression[] },
): DuplicateGroup[] {
  const patterns: Array<{ suppression: Suppression; parsed: ParsedRequestPattern }> = [];
  for (const suppression of opts.allow) {
    try {
      patterns.push({ suppression, parsed: parseRequestPattern(suppression.pattern) });
    } catch {
      // rejected when the spec is parsed
    }
  }
  const groups = new Map<string, DuplicateLogEntry[]>();
  for (const e of [...log].sort((a, b) => a.t - b.t)) {
    if (isPrefetch(e.headers)) continue;
    const key = [e.phase, e.method, e.url, e.bodyHash].join('\u0000');
    const list = groups.get(key);
    if (list) list.push(e);
    else groups.set(key, [e]);
  }
  const out: DuplicateGroup[] = [];
  for (const entries of groups.values()) {
    const kept = entries.filter((e, i) => {
      const prev = entries[i - 1];
      return !(prev && ((prev.status !== undefined && prev.status >= 500) || prev.failed));
    });
    if (kept.length < 2) continue;
    const times = kept.map((e) => e.t);
    if (isPolling(kept)) continue;
    const close = times.some((t, i) => i > 0 && t - (times[i - 1] as number) <= opts.windowMs);
    if (!close) continue;
    const first = kept[0] as DuplicateLogEntry;
    const last = kept[kept.length - 1] as DuplicateLogEntry;
    const group: DuplicateGroup = { method: first.method, url: first.url, phase: first.phase, count: kept.length, times };
    if (last.status !== undefined) group.status = last.status;
    const match = patterns.find((p) =>
      matchesRequestPattern(p.parsed, {
        method: first.method,
        url: first.url,
        ...(last.status !== undefined ? { status: last.status } : {}),
      }),
    );
    if (match) group.suppressedBy = match.suppression;
    out.push(group);
  }
  return out;
}

class DuplicateRequestsSession implements CheckSession {
  private readonly log: Array<DuplicateLogEntry & { sentAt?: number }> = [];
  constructor(private readonly ctx: CheckContext) {}

  /**
   * Only the app's own requests count: the page's origin and `apiOrigins` (D154). A third party's beacon or
   * analytics call is not the app's defect and the app cannot dedupe it; `crossOrigin: true` counts every origin.
   */
  private counts(url: string): boolean {
    if (this.ctx.duplicateCrossOrigin === true) return true;
    const origin = new URL(url).origin;
    return origin === this.ctx.origin || (this.ctx.apiOrigins ?? []).includes(origin);
  }

  async setup(page: Page): Promise<void> {
    const entries = new Map<PwRequest, DuplicateLogEntry & { sentAt?: number }>();
    page.on('request', (req) => {
      const type = req.resourceType();
      if (type !== 'fetch' && type !== 'xhr') return;
      if (!this.counts(req.url())) return;
      const entry: DuplicateLogEntry & { sentAt?: number } = {
        t: Date.now(),
        method: req.method(),
        url: req.url(),
        bodyHash: createHash('sha1').update(req.postDataBuffer() ?? '').digest('hex'),
        phase: this.ctx.phase(),
        headers: req.headers(),
      };
      entries.set(req, entry);
      this.log.push(entry);
    });
    page.on('response', (res) => {
      const e = entries.get(res.request());
      if (!e) return;
      e.status = res.status();
      const sentAt = res.request().timing().startTime;
      if (sentAt > 0) e.sentAt = Math.round(sentAt);
    });
    page.on('requestfailed', (req) => {
      const e = entries.get(req);
      if (e) e.failed = true;
    });
  }

  async collect(): Promise<void> {}

  async evaluate(): Promise<RawFinding[]> {
    const log = sentTimes(this.log);
    const t0 = log.reduce((first, e) => Math.min(first, e.t), Infinity);
    return findDuplicateRequests(log, { windowMs: 1000, allow: [...this.ctx.suppressions] }).map((g): RawFinding => {
      const u = new URL(g.url);
      const own = u.origin === this.ctx.origin;
      const path = (own ? '' : u.origin) + u.pathname + u.search;
      // a request to another origin names its host, without the scheme: `normalizeTarget` strips a leading
      // `scheme://host`, which would give it the fingerprint of the same path on the page's own origin (D211)
      const targetPath = (own ? '' : u.host) + u.pathname + u.search;
      const finding: RawFinding = {
        checkId: 'duplicate-requests',
        severity: 'medium',
        gating: !this.ctx.devServer && g.suppressedBy === undefined,
        message: `${g.method} ${path} was requested ${g.count} times within ${Math.round((g.times[g.times.length - 1] as number) - (g.times[0] as number))} ms`,
        target: `${g.method} ${targetPath}`,
        request: { method: g.method, url: g.url, ...(g.status !== undefined ? { status: g.status } : {}) },
        details: { count: g.count, phase: g.phase, devServer: this.ctx.devServer, atMs: g.times.map((t) => t - t0) },
      };
      if (g.suppressedBy) finding.suppressedBy = g.suppressedBy;
      return finding;
    });
  }
}

export const duplicateRequests: CheckPlugin = {
  id: 'duplicate-requests',
  listener: true,
  create: (ctx) => new DuplicateRequestsSession(ctx),
};
