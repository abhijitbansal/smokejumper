import type { Page, Request as PwRequest } from 'playwright';
import { matchesPathGlobs } from '@smokejumper/spec';
import { capText, redactForIdentity, redactText } from './redact';

/** The most characters of a URL or a header value that the log keeps: a page chooses both, and the log is one string. */
const MAX_LOGGED_CHARS = 10_000;
/**
 * Redacted, then cut: `capText` does both, in that order. A text that the cut will shorten goes through `scrub` (the run's known
 * secrets) first, so the cut cannot split a known value and leave its start; a shorter one is left whole for the scrub at write time.
 * The path keeps what `redactText` would mask there: the checks tell one request from another by this text, and
 * `requestLogText` masks it when the log is written.
 */
const logged = (text: string, scrub?: (text: string) => string): string =>
  capText(scrub !== undefined && text.length > MAX_LOGGED_CHARS ? scrub(text) : text, MAX_LOGGED_CHARS, redactForIdentity);

export interface RequestTiming {
  dnsMs: number | null;
  connectMs: number | null;
  ttfbMs: number | null;
  downloadMs: number | null;
}

export interface RequestLogEntry {
  method: string;
  url: string;
  status?: number;
  resourceType: string;
  failure?: string;
  phase: string;
  ms?: number;
  /** response header bytes plus encoded body bytes */
  transferBytes?: number;
  /** encoded body bytes (`sizes().responseBodySize`) */
  bodyBytes?: number;
  contentType?: string;
  contentEncoding?: string;
  cacheControl?: string;
  /** Resource Timing: transferSize 0 and decodedBodySize above 0 (memory or disk cache) */
  fromCache?: boolean;
  timing?: RequestTiming;
  /** Resource Timing; page passes only */
  initiatorType?: string;
  renderBlocking?: boolean;
  /** Set by `settle` on a request that has neither finished nor failed: the milliseconds since it started. */
  pendingMs?: number;
}

/**
 * A request that is meant to stay open: a WebSocket, an `EventSource`, or a response with the content type
 * `text/event-stream`. The owner's list of known streams: any other request that stays open is only "still pending".
 */
export function isStream(entry: RequestLogEntry): boolean {
  if (entry.resourceType === 'websocket' || entry.resourceType === 'eventsource') return true;
  return (entry.contentType ?? '').trim().toLowerCase().startsWith('text/event-stream');
}

/**
 * Whether the pathname of `url` (the query is not looked at) matches a glob of `perf.longRequests`, in any letter case.
 * A URL that cannot be read matches nothing.
 */
export function isLongRequest(url: string, longRequests: readonly string[]): boolean {
  if (longRequests.length === 0) return false;
  try {
    return matchesPathGlobs(longRequests, new URL(url).pathname, { nocase: true });
  } catch {
    return false;
  }
}

/**
 * The text of a request log file: two spaces, a newline at the end. The address and the failure of each entry (the two free-text
 * fields) are redacted, and with `scrub` (`RunDeps.scrubSaved`) scrubbed first; the whole is written after, so a value is replaced
 * before JSON escapes it. No other field goes through it: `resourceType`, `contentType` and the rest are words that code reads.
 * The entries in memory are not changed.
 */
export function requestLogText(entries: readonly RequestLogEntry[], scrub?: (text: string) => string): string {
  const safe = (text: string): string => redactText(scrub ? scrub(text) : text);
  return `${JSON.stringify(entries.map((entry) => scrubFreeText(entry, safe)), null, 2)}\n`;
}

function scrubFreeText(entry: RequestLogEntry, scrub: (text: string) => string): RequestLogEntry {
  return { ...entry, url: scrub(entry.url), ...(entry.failure === undefined ? {} : { failure: scrub(entry.failure) }) };
}

/** Every key a request log entry may hold, in the order the docs list them. */
export const REQUEST_LOG_KEYS: readonly (keyof RequestLogEntry)[] = [
  'method',
  'url',
  'status',
  'resourceType',
  'failure',
  'phase',
  'ms',
  'transferBytes',
  'bodyBytes',
  'contentType',
  'contentEncoding',
  'cacheControl',
  'fromCache',
  'timing',
  'initiatorType',
  'renderBlocking',
  'pendingMs',
];

/** The only response headers read. `set-cookie`, `cookie` and `authorization` are never stored (D178). */
export const KEPT_RESPONSE_HEADERS = ['content-type', 'content-encoding', 'cache-control'] as const;

const HEADER_FIELD = {
  'content-type': 'contentType',
  'content-encoding': 'contentEncoding',
  'cache-control': 'cacheControl',
} as const satisfies Record<(typeof KEPT_RESPONSE_HEADERS)[number], keyof RequestLogEntry>;

/** One `performance.getEntriesByType('resource')` entry, reduced to the fields the join reads. */
export interface ResourceTimingSample {
  name: string;
  initiatorType: string;
  renderBlockingStatus?: string;
  transferSize: number;
  decodedBodySize: number;
  startTime: number;
}

/**
 * Longest `settle` waits for the size and header reads, and longest the page may take to answer the Resource Timing read before
 * the join is skipped: a read that never answers (Playwright can hang `sizes()`, a stalled page answers nothing) is abandoned.
 */
export const READ_SETTLE_MS = 5000;

/** How much longer than the limit `settlePending` lets a request stay pending, so one that ends just past the limit is seen to end. */
export const PENDING_MARGIN_MS = 1000;

/**
 * How long `settlePending` keeps waiting for a request whose response has started. The browser reports a request finished
 * only when the page has read its body, so an answered request that nobody reads (a fire-and-forget `fetch`, a framework
 * prefetch) never ends; one that is read ends within moments of its answer.
 */
const RESPONSE_GRACE_MS = 1000;

function phaseMs(start: number, end: number): number | null {
  if (start < 0 || end < 0 || end - start < 0) return null;
  return Math.round(end - start);
}

/** Chromium reports a phase it did not measure as -1; such a phase, or a negative span, is `null`. */
export function timingFrom(t: {
  domainLookupStart: number;
  domainLookupEnd: number;
  connectStart: number;
  connectEnd: number;
  requestStart: number;
  responseStart: number;
  responseEnd: number;
}): RequestTiming {
  return {
    dnsMs: phaseMs(t.domainLookupStart, t.domainLookupEnd),
    connectMs: phaseMs(t.connectStart, t.connectEnd),
    ttfbMs: phaseMs(t.requestStart, t.responseStart),
    downloadMs: phaseMs(t.responseStart, t.responseEnd),
  };
}

/**
 * The k-th request of a raw URL pairs with the k-th Resource Timing sample of that URL in start order. A request with no
 * sample left is `undefined`.
 */
export function pairResourceTiming(
  rawUrls: readonly string[],
  samples: readonly ResourceTimingSample[],
): Array<Pick<RequestLogEntry, 'initiatorType' | 'renderBlocking' | 'fromCache'> | undefined> {
  const byUrl = new Map<string, ResourceTimingSample[]>();
  for (const sample of [...samples].sort((a, b) => a.startTime - b.startTime)) {
    const list = byUrl.get(sample.name);
    if (list) list.push(sample);
    else byUrl.set(sample.name, [sample]);
  }
  const used = new Map<string, number>();
  return rawUrls.map((url) => {
    const k = used.get(url) ?? 0;
    used.set(url, k + 1);
    const sample = byUrl.get(url)?.[k];
    if (!sample) return undefined;
    return {
      initiatorType: sample.initiatorType,
      renderBlocking: sample.renderBlockingStatus === 'blocking',
      fromCache: sample.transferSize === 0 && sample.decodedBodySize > 0,
    };
  });
}

export interface RequestRecorder {
  readonly entries: RequestLogEntry[];
  /** Waits up to `readMs` of the recorder (`READ_SETTLE_MS` by default) for every pending read of sizes, timing and headers, then abandons the rest; never rejects. */
  settle(): Promise<void>;
  /**
   * Resolves when every request that is pending at the call, is not a stream and is not named by `ignore`, has finished,
   * failed, turned out to be a stream (its response started with the stream content type), been pending for more than
   * `limitMs + PENDING_MARGIN_MS`, or been answered for more than `RESPONSE_GRACE_MS` without finishing. A request that
   * starts after the call is not waited for, and a stream never is. Only the requests open at the call get a `pendingMs`
   * from the next `settle`: one that started later is judged only if it finished.
   */
  settlePending(limitMs: number, ignore?: (entry: RequestLogEntry) => boolean): Promise<void>;
  /** Joins Resource Timing onto the entries (page passes only); never rejects, and leaves the fields out when the page cannot be read. */
  attachResourceTiming(page: Page): Promise<void>;
}

async function readResourceTiming(page: Page, limitMs: number): Promise<ResourceTimingSample[]> {
  const read = page.evaluate(() =>
    performance.getEntriesByType('resource').map((e) => {
      const r = e as PerformanceResourceTiming & { renderBlockingStatus?: string };
      return {
        name: r.name,
        initiatorType: r.initiatorType,
        renderBlockingStatus: r.renderBlockingStatus,
        transferSize: r.transferSize,
        decodedBodySize: r.decodedBodySize,
        startTime: r.startTime,
      };
    }),
  );
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('resource timing read timed out')), limitMs);
  });
  try {
    return await Promise.race([read, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** One request the recorder has seen: its log entry, when it started, and when its response did. */
interface TrackedRequest {
  entry: RequestLogEntry;
  t0: number;
  responseAt?: number;
}

/** What one recorder keeps between its listeners and its reads. */
interface RecorderState {
  log: RequestLogEntry[];
  /** The raw URL of `log[i]`, in memory only: Resource Timing names carry the credential the log redacts. */
  rawUrls: string[];
  entries: Map<PwRequest, TrackedRequest>;
  /** The requests that were open when `settlePending` was last called: only those get a `pendingMs` (a later one is judged only if it finished). */
  waitedFor: Set<RequestLogEntry> | undefined;
  pending: Set<Promise<void>>;
  /** Called whenever a request changes state, so a `settlePending` re-reads what is still open. */
  watchers: Set<() => void>;
}

/** Reads that can fail (page closed, request gone) leave their fields out and never reject. */
function track(st: RecorderState, work: Promise<void>): void {
  const done: Promise<void> = work.catch(() => undefined).finally(() => st.pending.delete(done));
  st.pending.add(done);
}

async function readFinished(req: PwRequest, entry: RequestLogEntry): Promise<void> {
  try {
    entry.timing = timingFrom(req.timing());
  } catch {
    // no timing for this request
  }
  try {
    const sizes = await req.sizes();
    if (sizes.responseBodySize >= 0) entry.bodyBytes = sizes.responseBodySize;
    if (sizes.responseBodySize >= 0 && sizes.responseHeadersSize >= 0) {
      entry.transferBytes = sizes.responseHeadersSize + sizes.responseBodySize;
    }
  } catch {
    // sizes() rejects when the page closed first: the fields stay out
  }
}

function notify(st: RecorderState): void {
  for (const watcher of [...st.watchers]) watcher();
}

const isOpen = (entry: RequestLogEntry): boolean => entry.ms === undefined && entry.failure === undefined;

/** The page's request events, in the order the recorder listens to them. */
function listen(page: Page, st: RecorderState, phase: () => string, scrub?: (text: string) => string): void {
  page.on('request', (req) => {
    const entry: RequestLogEntry = {
      method: req.method(),
      // the request log is a run artifact people upload: a credential in a URL must not reach it (D178)
      url: logged(req.url(), scrub),
      resourceType: req.resourceType(),
      phase: phase(),
    };
    st.entries.set(req, { entry, t0: Date.now() });
    st.log.push(entry);
    st.rawUrls.push(req.url());
  });
  // the headers are read here, when the response starts, so a response that never ends (a stream) still has its content type
  page.on('response', (res) => {
    const e = st.entries.get(res.request());
    if (!e) return;
    e.entry.status = res.status();
    e.responseAt ??= Date.now();
    const headers = res.headers();
    for (const name of KEPT_RESPONSE_HEADERS) {
      const value = headers[name];
      if (value !== undefined) e.entry[HEADER_FIELD[name]] = logged(value);
    }
    notify(st);
  });
  page.on('requestfinished', (req) => {
    const e = st.entries.get(req);
    if (!e) return;
    e.entry.ms = Date.now() - e.t0;
    delete e.entry.pendingMs;
    track(st, readFinished(req, e.entry));
    notify(st);
  });
  page.on('requestfailed', (req) => {
    const e = st.entries.get(req);
    if (e) {
      e.entry.failure = logged(req.failure()?.errorText ?? 'failed', scrub);
      e.entry.ms = Date.now() - e.t0;
      delete e.entry.pendingMs;
      notify(st);
    }
  });
  page.on('close', () => notify(st));
}

async function settlePending(st: RecorderState, page: Page, limitMs: number, ignore?: (entry: RequestLogEntry) => boolean): Promise<void> {
  const budgetMs = limitMs + PENDING_MARGIN_MS;
  const open = [...st.entries.values()].filter(({ entry }) => isOpen(entry));
  st.waitedFor = new Set(open.map(({ entry }) => entry));
  const watched = open.filter(({ entry }) => !isStream(entry) && ignore?.(entry) !== true);
  if (watched.length === 0) return;
  /** When this request stops being waited for: its own limit, or a moment after its answer if that comes sooner. */
  const deadlineOf = ({ t0, responseAt }: { t0: number; responseAt?: number }): number =>
    Math.min(t0 + budgetMs, responseAt === undefined ? Infinity : responseAt + RESPONSE_GRACE_MS);
  await new Promise<void>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const check = (): void => {
      clearTimeout(timer);
      const now = Date.now();
      const waiting = watched.filter((w) => isOpen(w.entry) && !isStream(w.entry) && now < deadlineOf(w));
      if (waiting.length === 0 || page.isClosed()) {
        st.watchers.delete(check);
        resolve();
        return;
      }
      timer = setTimeout(check, Math.min(...waiting.map(deadlineOf)) - now);
    };
    st.watchers.add(check);
    check();
  });
}

async function settle(st: RecorderState, limitMs: number): Promise<void> {
  const now = Date.now();
  for (const { entry, t0 } of st.entries.values()) {
    if (isOpen(entry) && (st.waitedFor === undefined || st.waitedFor.has(entry))) entry.pendingMs = now - t0;
  }
  let timer: NodeJS.Timeout | undefined;
  const drained = (async () => {
    while (st.pending.size > 0) await Promise.allSettled([...st.pending]);
    return true;
  })();
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), limitMs);
  });
  const finished = await Promise.race([drained, expired]);
  clearTimeout(timer);
  // a read that never answered must not make the next settle wait again; its fields stay out
  if (!finished) st.pending.clear();
}

async function attachResourceTiming(st: RecorderState, target: Page, limitMs: number): Promise<void> {
  const { log } = st;
  try {
    const samples = await readResourceTiming(target, limitMs);
    // only a request that finished has a Resource Timing entry: pairing the others would shift every later request of
    // the same URL onto the wrong sample
    const finished = log.map((_entry, i) => i).filter((i) => log[i]?.ms !== undefined && log[i]?.failure === undefined);
    const paired = pairResourceTiming(finished.map((i) => st.rawUrls[i] as string), samples);
    paired.forEach((joined, k) => {
      const entry = log[finished[k] as number];
      if (!joined || !entry) return;
      // the read runs in the page's own world, so the text is the page's to choose, and need not be there
      const { initiatorType, ...facts } = joined;
      Object.assign(entry, facts, typeof initiatorType === 'string' ? { initiatorType: logged(initiatorType) } : {});
    });
  } catch {
    // page closed, crashed or navigating: the three joined fields stay out
  }
}

/**
 * Records the requests of `page`. `scrub` (`RunDeps.scrubSaved`) takes the run's known secrets out of an address or a failure that the
 * cut would shorten, before the cut; the rest of the entries are scrubbed when the log is written (`requestLogText`).
 */
export function recordRequests(page: Page, phase: () => string = () => 'load', scrub?: (text: string) => string, readMs = READ_SETTLE_MS): RequestRecorder {
  const st: RecorderState = { log: [], rawUrls: [], entries: new Map(), waitedFor: undefined, pending: new Set(), watchers: new Set() };
  listen(page, st, phase, scrub);
  return {
    entries: st.log,
    settlePending: (limitMs, ignore) => settlePending(st, page, limitMs, ignore),
    settle: () => settle(st, readMs),
    attachResourceTiming: (target) => attachResourceTiming(st, target, readMs),
  };
}
