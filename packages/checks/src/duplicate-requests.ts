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
  /** when the request was sent, in ms, as near as is known (see `sentTimes`) */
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
  /** the first request of the redirect chain this one is a hop of; absent: a request of its own */
  chain?: unknown;
  /** which document of the tab sent it, counted from the first: a page that is loaded again asks for its data again */
  document?: number;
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

/** Two calls closer than this are no even poll. Only a schedule of five calls or more can show them as a late poll and the next one (D636). */
const MIN_POLL_GAP_MS = 100;
/** How much later than the browser sent it this process may hear of a poll, at most: one interval, and never more than this. */
const LATE_MS = 1000;
/** Answers to a navigation that leave the page where it is: no content, or go elsewhere. A 304 is a new document. */
const NO_DOCUMENT_STATUS: ReadonlySet<number> = new Set([204, 205, 301, 302, 303, 307, 308]);

function isPolling(entries: readonly DuplicateLogEntry[]): boolean {
  if (entries.length < 3) return false;
  const gaps = entries.slice(1).map((e, i) => {
    const before = entries[i] as DuplicateLogEntry;
    return { ms: e.t - before.t, known: e.heardOnly !== true && before.heardOnly !== true };
  });
  if (gaps.some((g) => g.ms < MIN_POLL_GAP_MS)) return false;
  // two gaps between requests the browser timed show a schedule; with fewer, no request is excused for being heard late
  const known = gaps.filter((g) => g.known);
  const scheduled = known.length >= 2;
  const interval = median((scheduled ? known : gaps).map((g) => g.ms));
  if (interval < 200) return false;
  const allowance = scheduled ? Math.min(LATE_MS, interval) : 0;
  let previous = (entries[0] as DuplicateLogEntry).t;
  return entries.slice(1).every((e) => {
    const due = previous + interval;
    const at = e.heardOnly === true && e.t > due && e.t - due <= allowance ? due : e.t;
    const regular = Math.abs(at - previous - interval) <= interval * 0.2;
    previous = at;
    return regular;
  });
}

/** How many calls must be on time before the others may be late; always more than half of them. */
const MIN_ON_TIME = 4;
/** How far from its turn a call on time may be, as a share of the interval. */
const ON_TIME = 0.1;
/** How early a call may be, as a share of the interval: a timer never fires early, but the call taken as on time may itself be a little late. */
const EARLY = 0.05;
/** Of how many calls at the start and at the end of the log each pair is asked for the interval. */
const PAIRED_CALLS = 6;

/**
 * The intervals the calls may stand on: what each pair of calls gives when every turn between them has one call. The median gap
 * is not among them for certain: late calls move it off the interval (322 ms for a poll of 300 ms, measured).
 */
function possibleIntervals(times: readonly number[]): number[] {
  const last = times.length - 1;
  const asked = times.map((_, i) => i).filter((i) => i < PAIRED_CALLS || i > last - PAIRED_CALLS);
  const intervals = asked.flatMap((from) => asked.filter((to) => to > from).map((to) => ((times[to] as number) - (times[from] as number)) / (to - from)));
  return [...new Set(intervals)].filter((interval) => interval >= 200);
}

/**
 * Whether the calls stand on one schedule with exactly one for each turn, more than half of them on time and the rest late (D547,
 * D552). A page that is busy sends a poll late and the next one on time again, so the two gaps around it are uneven and even close
 * together. A timer never fires early, and a second call of one turn makes the calls after it early, however regular they are.
 */
function isOnSchedule(entries: readonly DuplicateLogEntry[]): boolean {
  if (entries.length <= MIN_ON_TIME) return false;
  const enough = Math.max(MIN_ON_TIME, Math.floor(entries.length / 2) + 1);
  const holds = (interval: number, start: number): boolean => {
    const late = entries.map((e, i) => (e.t - start) / interval - i);
    // the first call is not excused: a page that asks twice as it opens, and polls from then on, looks the same
    if (!late.every((share, i) => share >= -EARLY && share < (i === 0 ? 0.2 : 0.9))) return false;
    return entries.filter((e, i) => e.heardOnly !== true && Math.abs(late[i] as number) <= ON_TIME).length >= enough;
  };
  // any of the first calls may be a late one, so each is tried as the one that is on time
  return possibleIntervals(entries.map((e) => e.t)).some((interval) =>
    entries.slice(0, PAIRED_CALLS).some((anchor, at) => holds(interval, anchor.t - at * interval)),
  );
}

/**
 * The log with the best time known for each send. This process hears of a request at or after the send, late and unevenly on a
 * loaded computer: an even poll looked like a duplicate. The browser's own time is the start on the network, which is later than
 * the send when a run holds requests (a sign-in, HTTP access, a flow). Both are on the clock of this computer and neither can be
 * too early, so the earlier one is taken. A request with no answer has only the time it was heard.
 */
export function sentTimes(log: ReadonlyArray<DuplicateLogEntry & { sentAt?: number }>): DuplicateLogEntry[] {
  return log.map(({ sentAt, ...e }) => (sentAt === undefined ? { ...e, heardOnly: true } : { ...e, t: Math.min(e.t, sentAt) }));
}

/** The hops of one redirect chain are one request (D458): the first says when it was sent, the last how it ended. */
function oneOfEachChain(entries: readonly DuplicateLogEntry[]): DuplicateLogEntry[] {
  const requests = new Map<unknown, DuplicateLogEntry>();
  for (const e of entries) {
    const id = e.chain ?? e;
    const first = requests.get(id);
    if (first === undefined) {
      requests.set(id, e);
      continue;
    }
    const { status: _status, failed: _failed, ...sent } = first;
    requests.set(id, { ...sent, ...(e.status === undefined ? {} : { status: e.status }), ...(e.failed === true ? { failed: true } : {}) });
  }
  return [...requests.values()];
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
    const key = [e.document ?? 0, e.phase, e.method, e.url, e.bodyHash].join('\u0000');
    const list = groups.get(key);
    if (list) list.push(e);
    else groups.set(key, [e]);
  }
  const out: DuplicateGroup[] = [];
  for (const hops of groups.values()) {
    const entries = oneOfEachChain(hops);
    const kept = entries.filter((e, i) => {
      const prev = entries[i - 1];
      return !(prev && ((prev.status !== undefined && prev.status >= 500) || prev.failed));
    });
    if (kept.length < 2) continue;
    const times = kept.map((e) => e.t);
    if (isPolling(kept) || isOnSchedule(kept)) continue;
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
  /** `document` of an entry is here the number of `answered` when its request was sent */
  private readonly log: Array<DuplicateLogEntry & { sentAt?: number }> = [];
  /** The navigations of the tab that were answered with a document, in order, and those of them that brought none after all. */
  private readonly answered: PwRequest[] = [];
  private readonly broughtNone = new Set<PwRequest>();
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
    // A new document of the tab counts when the server answers for it: until then the old page is still there and what it
    // asks is its own. A history change in the page is no request, so it starts none.
    page.on('request', (req) => {
      const type = req.resourceType();
      if (type !== 'fetch' && type !== 'xhr') return;
      if (!this.counts(req.url())) return;
      // walked to the start: a hop to an origin that is not counted is part of the chain too
      let chain = req;
      for (let from = req.redirectedFrom(); from !== null; from = from.redirectedFrom()) chain = from;
      const entry: DuplicateLogEntry & { sentAt?: number } = {
        chain,
        document: entries.get(chain)?.document ?? this.answered.length,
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
      const sent = res.request();
      if (sent.resourceType() === 'document' && sent.isNavigationRequest() && sent.frame() === page.mainFrame() && !NO_DOCUMENT_STATUS.has(res.status())) {
        this.answered.push(sent);
      }
      const e = entries.get(res.request());
      if (!e) return;
      e.status = res.status();
      const sentAt = res.request().timing().startTime;
      if (sentAt > 0) e.sentAt = Math.round(sentAt);
    });
    page.on('requestfailed', (req) => {
      this.broughtNone.add(req);
      const e = entries.get(req);
      if (e) e.failed = true;
    });
    // an answer that is saved as a file replaces no page
    page.on('download', (download) => {
      const sent = [...this.answered].reverse().find((req) => req.url() === download.url());
      if (sent !== undefined) this.broughtNone.add(sent);
    });
  }

  /** How many documents the tab had when a request was sent: known only now, as a navigation can come to nothing late. */
  private documentsAt(answeredThen: number): number {
    return this.answered.slice(0, answeredThen).filter((req) => !this.broughtNone.has(req)).length;
  }

  async collect(): Promise<void> {}

  async evaluate(): Promise<RawFinding[]> {
    const log = sentTimes(this.log).map((e) => ({ ...e, document: this.documentsAt(e.document ?? 0) }));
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
