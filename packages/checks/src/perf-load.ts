/**
 * The load time of a page, and the second load that a page over the fail limit gets before it may fail a run (D432): one
 * slow moment of a server is not a slow page.
 */
import type { Page } from 'playwright';
import { evalInPage } from './in-page';
import type { SecondLoad } from './perf-audits';

/** The extra time a second load may take over the fail limit before it is given up. */
const SECOND_LOAD_MARGIN_MS = 5000;

/** What one load of a page was: its time, the document it ended on and that document's status. */
export interface LoadRead {
  /** `loadEventEnd` of the navigation in whole ms; 0 when the load has not ended */
  loadMs: number;
  document: string;
  status: number;
}

/** Runs in the page. */
function readNavigation(): LoadRead {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  return { loadMs: Math.round(navigation?.loadEventEnd ?? 0), document: navigation?.name ?? '', status: navigation?.responseStatus ?? 0 };
}

export const readLoad = (page: Page): Promise<LoadRead> => evalInPage(page, readNavigation, null);

/**
 * Loads `url` once more, in a page of its own in the same context: the same sign-in, guards and headers. The request log
 * and the listeners of the pass belong to its own page, so nothing of this load reaches them. An error page or another
 * document is no second measure of this one, however quick it is.
 */
export async function loadAgain(page: Page, url: string, first: LoadRead, slowFailMs: number): Promise<SecondLoad> {
  let second: Page | undefined;
  try {
    second = await page.context().newPage();
    // a route turns the browser's cache off for this page: from a warm cache a heavy page would look quick
    await second.route('**/*', (route) => route.fallback());
    await second.goto(url, { waitUntil: 'load', timeout: slowFailMs + SECOND_LOAD_MARGIN_MS });
    const read = await readLoad(second);
    if (read.document !== first.document || read.status !== first.status) return { failed: 'gave another page' };
    return read.loadMs > 0 ? { ms: read.loadMs } : { failed: 'failed' };
  } catch {
    return { failed: 'failed' };
  } finally {
    await second?.close().catch(() => undefined);
  }
}
