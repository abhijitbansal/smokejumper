import type { Page } from 'playwright';

/**
 * Waits `ms`, or until the page closes. A timer of our own: for each wait of its own Playwright takes a picture of the page
 * for the trace, before and after, and a page whose script never ends holds each of them for 3 s.
 */
export function pause(page: Page, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      page.off('close', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    page.on('close', done);
  });
}
