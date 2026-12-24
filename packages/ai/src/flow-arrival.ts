// The page that a press asks for: whether one is on its way, and the wait until it is there and loaded. A slow answer is
// not a failed press.
import type { Frame, Page, Request, Response as PwResponse } from 'playwright';

const POLL_MS = 50;
/** milliseconds a page is given to load the rest, such as images, once its document is there */
const REST_MS = 5000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface Arrival {
  /**
   * Waits for the page that was asked for since the last call, until it is loaded, and says whether one came. With none
   * asked for it returns after `graceMs`: a form or a timer asks a moment after the press. A stop of the flow ends the
   * wait, and the caller reads it. `limitMs` is for a caller with less time than a page load.
   */
  come(graceMs: number, limitMs?: number): Promise<boolean>;
  /** Stops listening. */
  close(): void;
}

/**
 * Chromium answers nothing about the shown page while another is on its way, and the questions of an expectation have no
 * time limit of their own: the load is given up, as with the stop button of a browser.
 */
async function stopLoading(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Page.stopLoading');
  } catch (e) {
    // the tab goes to another document in this moment: the load that was to be given up is over
    if (!String(e).includes('Not attached to an active page')) throw e;
  } finally {
    await session.detach();
  }
}

/** Whether `request` asks for another page in the place of this one. */
function asksForPage(request: Request, page: Page): boolean {
  if (!request.isNavigationRequest()) return false;
  try {
    return request.frame() === page.mainFrame();
  } catch {
    return false; // the first request of a new tab has no frame yet
  }
}

/** Listens for the page that a press asks for, from before the press on. `loadMs` is how long one is waited for. */
export function watchArrival(page: Page, loadMs: number, halted: () => Error | null): Arrival {
  let asked: Request | null = null;
  /** The server answered `asked`: what the frame goes to next is that page, not a place in the old one. */
  let answered = false;
  let came = false;
  let loaded = true;
  /** when the document of the page that came was there, or null */
  let readyAt: number | null = null;
  const onRequest = (request: Request): void => {
    if (!asksForPage(request, page)) return;
    asked = request;
    answered = false;
  };
  const onResponse = (response: PwResponse): void => {
    if (response.request() !== asked) return;
    answered = true;
    if (response.status() === 204 || response.status() === 205) asked = null; // the browser stays where it is
  };
  // a download, an address of another program, a navigation that a guard stopped
  const onFailed = (request: Request): void => void (asked = request === asked ? null : asked);
  const onNavigated = (frame: Frame): void => {
    if (frame !== page.mainFrame() || asked === null || !answered) return;
    asked = null;
    came = true;
    loaded = false;
    readyAt = null;
  };
  const onReady = (): void => void (readyAt = Date.now());
  const onLoad = (): void => void (loaded = true);
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  page.on('framenavigated', onNavigated);
  page.on('domcontentloaded', onReady);
  page.on('load', onLoad);

  return {
    async come(graceMs, limitMs = loadMs) {
      const start = Date.now();
      for (;;) {
        const spent = Date.now() - start;
        const enough = loaded || (readyAt !== null && Date.now() - readyAt >= REST_MS);
        const there = asked === null && enough && (came || spent >= graceMs);
        if (there || page.isClosed() || halted() !== null || spent >= limitMs) break;
        await sleep(POLL_MS);
      }
      if (asked !== null && !page.isClosed() && halted() === null) await stopLoading(page);
      // a page that was given up, or that never says it is loaded, is not waited for again
      const result = came;
      asked = null;
      came = false;
      loaded = true;
      return result;
    },
    close() {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onFailed);
      page.off('framenavigated', onNavigated);
      page.off('domcontentloaded', onReady);
      page.off('load', onLoad);
    },
  };
}
