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
  t: number;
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

function isPolling(times: number[]): boolean {
  if (times.length < 3) return false;
  const gaps = times.slice(1).map((t, i) => t - (times[i] as number));
  const m = median(gaps);
  return m >= 200 && gaps.every((g) => Math.abs(g - m) <= m * 0.2);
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
    if (isPolling(times)) continue;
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
  private readonly log: DuplicateLogEntry[] = [];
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
    const entries = new Map<PwRequest, DuplicateLogEntry>();
    page.on('request', (req) => {
      const type = req.resourceType();
      if (type !== 'fetch' && type !== 'xhr') return;
      if (!this.counts(req.url())) return;
      const entry: DuplicateLogEntry = {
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
      if (e) e.status = res.status();
    });
    page.on('requestfailed', (req) => {
      const e = entries.get(req);
      if (e) e.failed = true;
    });
  }

  async collect(): Promise<void> {}

  async evaluate(): Promise<RawFinding[]> {
    const t0 = this.log[0]?.t ?? 0;
    return findDuplicateRequests(this.log, { windowMs: 1000, allow: [...this.ctx.suppressions] }).map((g): RawFinding => {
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
