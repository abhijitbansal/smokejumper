/**
 * The load time of a page, and the second load that a page over the fail limit gets before it may fail a run (D432): one
 * slow moment of a server is not a slow page.
 */
import type { Page } from 'playwright';
import { evalInPage } from './in-page';
import type { SecondLoad } from './perf-audits';

/** The extra time a second load may take over the fail limit before it is given up. */
const SECOND_LOAD_MARGIN_MS = 5000;
/** How long any other step of a second load may take, its close among them. */
const SECOND_STEP_MS = 3000;

/** What one load of a page was: its time, the document it ended on and that document's status. */
export interface LoadRead {
  /** `loadEventEnd` of the navigation in whole ms; 0 when the load has not ended */
  loadMs: number;
  document: string;
  status: number;
  /** the addresses of what the page asked for before the load ended */
  during: string[];
}

/** Runs in the page. */
function readNavigation(): LoadRead {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  const end = navigation?.loadEventEnd ?? 0;
  const during = performance.getEntriesByType('resource').filter((entry) => entry.startTime < end);
  return { loadMs: Math.round(end), document: navigation?.name ?? '', status: navigation?.responseStatus ?? 0, during: during.slice(0, 1000).map((entry) => entry.name) };
}

export const readLoad = (page: Page): Promise<LoadRead> => evalInPage(page, readNavigation, null);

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

/**
 * Loads `url` once more, in a page of its own in the same context: the same sign-in, guards and headers. The request log
 * and the listeners of the pass belong to its own page, so nothing of this load reaches them. It sends nothing but GET and
 * HEAD and opens no window: what the page writes when it loads was written once already. An error page or another document
 * is no second measure of this one, however quick it is.
 */
export async function loadAgain(page: Page, url: string, first: LoadRead, slowFailMs: number): Promise<SecondLoad> {
  let second: Page | undefined;
  try {
    second = await bounded(page.context().newPage());
    // a route also turns the browser's cache off for this page: from a warm cache a heavy page would look quick
    await bounded(second.route('**/*', (route) => (['GET', 'HEAD'].includes(route.request().method()) ? route.fallback() : route.abort())));
    await bounded(second.addInitScript(() => void (window.open = () => null)));
    await second.goto(url, { waitUntil: 'load', timeout: slowFailMs + SECOND_LOAD_MARGIN_MS });
    const read = await bounded(readLoad(second));
    if (placeOf(read.document) !== placeOf(first.document) || read.status !== first.status) return { failed: 'gave another page' };
    return read.loadMs > 0 ? { ms: read.loadMs } : { failed: 'failed' };
  } catch {
    return { failed: 'failed' };
  } finally {
    if (second) await bounded(second.close()).catch(() => undefined);
  }
}
