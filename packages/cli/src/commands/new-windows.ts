import type { BrowserContext, CDPSession, Frame, Page, Request } from 'playwright';

/** How often the browser is asked again for the windows it has. */
const POLL_MS = 25;

/** The frame of a request; null for the first one of a new window, until the window shows a page. */
export function frameOf(request: Request): Frame | null {
  try {
    return request.frame();
  } catch {
    return null;
  }
}

/** The addresses of the windows beside the one of `session`, as the browser lists them: empty until a window shows a page. */
async function addressesBeside(session: CDPSession): Promise<string[]> {
  const { targetInfo: own } = await session.send('Target.getTargetInfo');
  const { targetInfos } = await session.send('Target.getTargets');
  return targetInfos.filter((t) => t.type === 'page' && t.browserContextId === own.browserContextId && t.targetId !== own.targetId).map((t) => t.url);
}

export interface NewWindows {
  /** Waits until it is known where each window goes that `page` has opened, or `isDone`; `ms` at most. Gives the addresses listed last. */
  settle(page: Page, ms: number, isDone: () => boolean): Promise<string[]>;
}

/**
 * Hears where the new windows of a context go. The browser lists a window before the script that opened it goes on, and tells of its
 * request and of its page on its own time, so the list says what is still to be heard (D693).
 */
export function watchNewWindows(context: BrowserContext, own: () => Page | undefined): NewWindows {
  /** The first request of each chain of redirects that a new window made for a document. */
  const chains = new Set<Request>();
  const answered = new Set<Request>();
  context.on('request', (request) => {
    if (request.redirectedFrom() === null && request.resourceType() === 'document' && frameOf(request)?.page() !== own()) chains.add(request);
  });
  context.on('response', (response) => answered.add(response.request()));
  context.on('requestfailed', (request) => answered.add(request));
  const isOver = (chain: Request): boolean => {
    let last = chain;
    for (let next = last.redirectedTo(); next !== null; next = last.redirectedTo()) last = next;
    return answered.has(last);
  };
  /** The windows that show nothing and asked for something: no page came of it yet, or one with no address, as of a download. */
  const showingNothing = (): number => {
    const windows = new Set<Page | Request>();
    for (const chain of chains) {
      const page = frameOf(chain)?.page();
      // one window may ask more than once
      if (page === undefined) windows.add(chain);
      else if (!page.isClosed() && page.url() === '') windows.add(page);
    }
    return windows.size;
  };
  const isKnown = (page: Page, addresses: readonly string[]): boolean => {
    const shown = addresses.filter((address) => address !== '').length;
    const pages = context.pages().filter((one) => one !== page && one.url() !== '').length;
    // the pages first: until the page of a window is told of, its request would be taken for the one of a window that shows nothing
    return pages >= shown && showingNothing() >= addresses.length - shown && [...chains].every(isOver);
  };
  return {
    settle: async (page, ms, isDone) => {
      const session = await context.newCDPSession(page);
      const end = Date.now() + ms;
      let addresses = await addressesBeside(session);
      while (!isDone() && !isKnown(page, addresses) && Date.now() < end) {
        await new Promise((done) => setTimeout(done, POLL_MS));
        addresses = await addressesBeside(session);
      }
      return addresses;
    },
  };
}
