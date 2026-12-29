// The journeys of one spec run one after another in one browser context (D16). What one leaves in the browser, a cookie
// choice or a filled cart, is gone before the next: it starts as a new context would, with the saved sign-in of the spec
// and nothing else, so a server that keeps a cart under its session cookie sees a new visitor too (D648).
import type { Page } from 'playwright';
import { bounded } from './page-pass-state';

/**
 * Leaves the document of the last journey and puts the browser back to `storageState` (a saved sign-in file), or to
 * nothing. Session storage belongs to the tab, which is kept for what listens on it: it is cleared now and again as the
 * document is left, after the page's own handlers. Only a page of the app (`origin`) can reach the one the app wrote: after a
 * journey that ended on another page, such as the browser's own error page, it is not cleared, and that is said.
 */
export async function restoreStartState(page: Page, { origin, storageState, ms }: { origin: string; storageState: string | undefined; ms: number }): Promise<void> {
  // a tab whose session storage cannot be reached does not keep the rest from being cleared; it is said afterwards
  const unreached = await bounded(
    page.evaluate((app) => {
      if (location.origin !== app) throw new Error('the journey did not end on a page of the app');
      const clear = (): void => sessionStorage.clear();
      clear();
      addEventListener('pagehide', clear);
      document.addEventListener('visibilitychange', clear);
    }, origin),
    ms,
  ).then(
    () => undefined,
    (e: unknown) => e as Error,
  );
  await page.goto('about:blank', { timeout: ms });
  await bounded(page.context().setStorageState(storageState ?? { cookies: [], origins: [] }), ms);
  if (unreached !== undefined) throw new Error(`session storage was not cleared: ${unreached.message.replace(/^page\.evaluate: (?:Error: )?/, '')}`);
}
