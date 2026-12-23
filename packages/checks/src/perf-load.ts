/**
 * The load time of a page, and the second load that a page with something slow gets before it is reported (D432): one
 * slow moment of a server is neither a slow page nor a slow request.
 */
import type { Page } from 'playwright';
import { hasListedQuery } from '@smokejumper/spec';
import { hashQueryListed, isDestructivePath, isStaticFile, namesMoreThanTheWord, recordRequests, redactForIdentity, type RequestLogEntry } from '@smokejumper/core';
import { evalInPage } from './in-page';
import { isOwnSite } from './own-site';
import type { SecondLoad } from './perf-audits';

/** The extra time a second load may take over the fail limit before it is given up. */
const SECOND_LOAD_MARGIN_MS = 5000;
/** How long any other step of a second load may take, its close among them; and how long it waits to see a slow request asked again. */
const SECOND_STEP_MS = 3000;
/** How often the second load looks whether the slow requests have ended. */
const SECOND_POLL_MS = 100;
/** The share of the first load that the requests the second load did not send may have run, and the two loads still compare. */
const SMALL_SHARE = 0.1;

/** What one load of a page was: its time, the document it ended on and that document's status. */
export interface LoadRead {
  /** `loadEventEnd` of the navigation in whole ms; 0 when the load has not ended */
  loadMs: number;
  document: string;
  status: number;
  /** what the page asked for before the load ended: the address, and how many ms of the load it ran */
  during: Array<{ name: string; ms: number }>;
}

/** Runs in the page. */
function readNavigation(): LoadRead {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const end = navigation?.loadEventEnd ?? 0;
  const during = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter((entry) => entry.startTime < end)
    .slice(0, 1000)
    .map((entry) => ({ name: entry.name, ms: Math.round(Math.max(0, Math.min(entry.responseEnd, end) - entry.startTime)) }));
  return { loadMs: Math.round(end), document: navigation?.name ?? '', status: navigation?.responseStatus ?? 0, during };
}

export const readLoad = (page: Page): Promise<LoadRead> => evalInPage(page, readNavigation, null);

/** A request of the first load that was slow: the second load is asked how long it takes. `untilMs` is how long it is waited for. */
export interface Suspect {
  entry: RequestLogEntry;
  untilMs: number;
}

/** `work`, or a rejection once `SECOND_STEP_MS` is over: a page that blocks its thread after `load` answers nothing. */
async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('the second load did not answer')), SECOND_STEP_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The origin and the path of an address: its query may differ on every load (a session, a time stamp). */
const placeOf = (address: string): string => (URL.canParse(address) ? new URL(address).origin + new URL(address).pathname : address);

/** Whether an address has a parameter of `crawl.excludeQuery`, behind its hash too. */
export const actsByQuery = (address: string, excludeQuery: readonly string[]): boolean =>
  URL.canParse(address) && (hasListedQuery(new URL(address), excludeQuery) || hashQueryListed(new URL(address), excludeQuery));

/** The files that a page does not load for what the address does: a server can answer an image address by acting. */
const INERT_TYPES: ReadonlySet<string> = new Set(['script', 'stylesheet', 'font']);

/**
 * Whether the second load may send a request: it sends only what reads, so no other method, nothing that acts by its query
 * and no sign-out or delete address. One script, style sheet or font at such an address is asked for again: a file whose
 * name holds more than the word, in no folder that is one, as a lazy component called `DeleteDialog.js`.
 */
export function maySend(method: string, address: string, resourceType: string, excludeQuery: readonly string[]): boolean {
  if (!['GET', 'HEAD'].includes(method) || actsByQuery(address, excludeQuery)) return false;
  if (!URL.canParse(address)) return true;
  const { pathname } = new URL(address);
  return !isDestructivePath(pathname) || (INERT_TYPES.has(resourceType) && isStaticFile(resourceType, pathname) && namesMoreThanTheWord(pathname));
}

/** The entries of the second load that ask what `suspect` asked: the same address, or else the same path with another query. */
function askedAgain({ entry }: Suspect, seen: readonly RequestLogEntry[]): RequestLogEntry[] {
  const sameMethod = seen.filter((one) => one.method === entry.method);
  const exact = sameMethod.filter((one) => one.url === entry.url);
  return exact.length > 0 ? exact : sameMethod.filter((one) => placeOf(one.url) === placeOf(entry.url));
}

/**
 * Waits until every suspect has ended or has been open for its own time, counted from when it was asked; one that is not
 * asked at all is waited for only `SECOND_STEP_MS`. Never past `mostMs` after the load began.
 */
async function waitForSuspects(
  suspects: readonly Suspect[],
  seen: readonly RequestLogEntry[],
  openFor: (one: RequestLogEntry) => number,
  started: number,
  mostMs: number,
): Promise<void> {
  const open = (suspect: Suspect): boolean => {
    const again = askedAgain(suspect, seen);
    if (again.length === 0) return Date.now() - started < SECOND_STEP_MS;
    return again.some((one) => one.ms === undefined && one.failure === undefined && openFor(one) <= suspect.untilMs);
  };
  while (Date.now() - started < mostMs && suspects.some(open)) await new Promise((resolve) => setTimeout(resolve, SECOND_POLL_MS));
}

/**
 * What the second load saw of one suspect: how long the slowest such request took, or had been open. Undefined when the
 * load says nothing about it: it did not ask, the request failed, the answer had another status, or a request that is still
 * open has not been waited for that long, which says nothing about its being quicker.
 */
function timeAgain(suspect: Suspect, seen: readonly RequestLogEntry[], openFor: (one: RequestLogEntry) => number): number | undefined {
  const matched = askedAgain(suspect, seen).filter(
    (one) => one.failure === undefined && (one.status === undefined || suspect.entry.status === undefined || one.status === suspect.entry.status),
  );
  if (matched.length === 0) return undefined;
  const slowest = Math.max(...matched.map((one) => one.ms ?? openFor(one)));
  const unsettled = matched.some((one) => one.ms === undefined && openFor(one) <= suspect.untilMs);
  return unsettled && slowest <= suspect.untilMs ? undefined : slowest;
}

/** What the second load asked, by `placeOf`: all of it, what it sent, and the methods it refused to send. */
interface AskedAgain {
  asked: Set<string>;
  sent: Set<string>;
  refused: Map<string, Set<string>>;
}

/** What the two loads are compared by, beside what each one measured. */
export interface FirstLoadContext {
  /** the page's origin: its other hosts are the site's own too, and no setting decides here */
  origin: string;
  /** the request log of the first load, which says the method of each request */
  log: readonly RequestLogEntry[];
}

/** How long the first load's requests of these methods at this place took; endless when its log names none, or one with no end. */
function loggedMs(log: readonly RequestLogEntry[], methods: ReadonlySet<string>, place: string): number {
  const logged = placeOf(redactForIdentity(place));
  const found = log.filter((one) => methods.has(one.method) && placeOf(one.url) === logged);
  return found.length === 0 ? Infinity : found.reduce((sum, one) => sum + (one.ms ?? Infinity), 0);
}

/**
 * Whether the second load sent enough of what the first one waited for to be a measure of it. Once it has refused
 * anything, what it refused counts together with what it did not ask of the site's own, and of a site that it asked
 * nothing at all: a refused request may be what asks for those, however quick it was itself. Another address of another
 * site that it did ask says nothing, as an ad's that is another on every load.
 */
function isComparable(first: LoadRead, { asked, sent, refused }: AskedAgain, { origin, log }: FirstLoadContext): boolean {
  if (refused.size === 0) return true;
  const askedOrigins = [...asked].filter((one) => URL.canParse(one)).map((one) => new URL(one).origin);
  const counts = (at: string): boolean => isOwnSite(at, [origin]) || !isOwnSite(at, askedOrigins);
  const during = new Map<string, number>();
  for (const one of first.during) during.set(placeOf(one.name), (during.get(placeOf(one.name)) ?? 0) + one.ms);
  let missed = 0;
  for (const [place, ms] of during) {
    const methods = refused.get(place);
    // an address that was also sent was asked with two methods: the refused one took what the log says it took
    if (methods) missed += sent.has(place) ? Math.min(ms, loggedMs(log, methods, place)) : ms;
    else if (!asked.has(place) && URL.canParse(place) && counts(new URL(place).origin)) missed += ms;
  }
  return missed <= SMALL_SHARE * first.loadMs;
}

/**
 * Loads `url` once more, in a page of its own in the same context: the same sign-in, guards and headers. The request log
 * and the listeners of the pass belong to its own page, so nothing of this load reaches them. It sends only what `maySend`
 * allows, connects no WebSocket of the page or its frames and stubs `window.open`: what the page writes when it loads was
 * written once already. A worker keeps a real WebSocket, and a new tab opened by a form or a link has no guard. An error
 * page or another document is no second measure of this one, however quick it is, and neither is a load that did not send
 * what the first one waited for.
 */
export async function loadAgain(
  page: Page,
  url: string,
  first: LoadRead,
  slowFailMs: number,
  excludeQuery: readonly string[],
  suspects: readonly Suspect[],
  context: FirstLoadContext,
): Promise<SecondLoad> {
  const mostMs = slowFailMs + SECOND_LOAD_MARGIN_MS;
  let second: Page | undefined;
  try {
    second = await bounded(page.context().newPage());
    const recorder = recordRequests(second);
    // the recorder listens first, so its newest entry is the request just asked
    const startedAt = new Map<RequestLogEntry, number>();
    second.on('request', () => {
      const newest = recorder.entries.at(-1);
      if (newest) startedAt.set(newest, Date.now());
    });
    const openFor = (one: RequestLogEntry): number => Date.now() - (startedAt.get(one) ?? Date.now());
    // the addresses as the page asked for them, as `first.during` has them: the request log redacts its own
    const again: AskedAgain = { asked: new Set(), sent: new Set(), refused: new Map() };
    second.on('request', (request) => void again.asked.add(placeOf(request.url())));
    // a route also turns the browser's cache off for this page: from a warm cache a heavy page would look quick
    await bounded(
      second.route('**/*', (route) => {
        const request = route.request();
        const place = placeOf(request.url());
        if (maySend(request.method(), request.url(), request.resourceType(), excludeQuery)) {
          again.sent.add(place);
          return route.fallback();
        }
        again.refused.set(place, (again.refused.get(place) ?? new Set()).add(request.method()));
        return route.abort();
      }),
    );
    // a socket is no request that a route sees: handled and never connected, so it sends nothing
    await bounded(second.routeWebSocket(() => true, () => undefined));
    await bounded(second.addInitScript(() => void (window.open = () => null)));
    const started = Date.now();
    await second.goto(url, { waitUntil: 'load', timeout: mostMs });
    const read = await bounded(readLoad(second));
    if (placeOf(read.document) !== placeOf(first.document) || read.status !== first.status) return { failed: 'gave another page' };
    if (read.loadMs <= 0) return { failed: 'failed' };
    await waitForSuspects(suspects, recorder.entries, openFor, started, mostMs);
    if (!isComparable(first, again, context)) return { failed: 'could not be compared' };
    const requests = new Map<RequestLogEntry, number>();
    for (const suspect of suspects) {
      const ms = timeAgain(suspect, recorder.entries, openFor);
      if (ms !== undefined) requests.set(suspect.entry, ms);
    }
    return { ms: read.loadMs, requests };
  } catch {
    return { failed: 'failed' };
  } finally {
    if (second) await bounded(second.close()).catch(() => undefined);
  }
}
