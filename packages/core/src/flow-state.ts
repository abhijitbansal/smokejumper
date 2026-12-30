// The journeys of one spec run one after another in one browser context (D16). What one leaves in the browser, a cookie
// choice or a filled cart, is gone before the next: it starts as a new context would, with the saved sign-in of the spec
// and nothing else, so a server that keeps a cart under its session cookie sees a new visitor too (D648).
import type { Page } from 'playwright';
import { bounded, ReadTimeout } from './page-pass-state';

export interface StartState {
  /**
   * Before a later journey: what a new context holds, with the saved sign-in. What could not be cleared is warned about,
   * after `what` may see it.
   */
  before(what: string): Promise<void>;
  /** Why nothing more may be run or read there: a reset did not end in its time and goes on. Undefined while it may. */
  stuck(): string | undefined;
}

interface Options {
  origin: string;
  specId: string;
  /** the saved sign-in file of the spec, or none */
  storageState: string | undefined;
  ms: number;
  warn: (message: string) => void;
  /** the cookies were replaced, also when the rest of the reset failed: what was learned about the visitor no longer holds */
  wasReset: () => void;
}

/** The first line of an error, and the next one when the first only leads to it with a colon. */
const firstLine = (e: unknown): string => {
  const [first = '', next = ''] = (e as Error).message.split('\n');
  return first.endsWith(':') ? `${first} ${next.trim()}`.trimEnd() : first;
};
const failureOf = (work: Promise<unknown>): Promise<Error | undefined> =>
  work.then(
    () => undefined,
    (e: unknown) => e as Error,
  );

/**
 * Session storage belongs to the tab, which is kept for what listens on it: it is cleared now and again as the document is
 * left, after the page's own handlers. Only a page of the app can reach the one the app wrote: from another page, such as
 * the browser's own error page, this throws.
 */
const clearSessionStorage = (page: Page, origin: string): Promise<void> =>
  page.evaluate((app) => {
    if (location.origin !== app) throw new Error('the journey did not end on a page of the app');
    const clear = (): void => sessionStorage.clear();
    clear();
    addEventListener('pagehide', clear);
    document.addEventListener('visibilitychange', clear);
  }, origin);

/**
 * Puts the tab on `about:blank`; the error when it could not. The browser shows its own error page a moment after a load has
 * failed. When that comes in between, `goto` gives up, but the tab still goes on to `about:blank`: this waits for it. A new
 * `goto` would break off the one under way, and so on without end.
 */
async function leaveDocument(page: Page, ms: number): Promise<Error | undefined> {
  const end = Date.now() + ms;
  const failed = await failureOf(page.goto('about:blank', { timeout: ms }));
  if (failed === undefined || !failed.message.includes('interrupted by another navigation')) return failed;
  const late = await failureOf(page.waitForURL('about:blank', { timeout: Math.max(1, end - Date.now()) }));
  return late === undefined ? undefined : failed;
}

/** Leaves the document of the last journey, clears what it left and puts the saved sign-in in its place. */
async function reset(page: Page, { origin, storageState, ms, wasReset }: Options, appInTab: boolean): Promise<void> {
  // with no page of the app in the tab since it was last cleared, there is no session storage of the app to clear
  const unreached = appInTab ? await failureOf(bounded(clearSessionStorage(page, origin), ms)) : undefined;
  // with the document still open, a reset can hang on its databases and end every journey after it: none is started
  const unleft = await leaveDocument(page, ms);
  if (unleft !== undefined) throw new Error(`the tab could not be left: ${firstLine(unleft)}`);
  try {
    await bounded(page.context().setStorageState(storageState ?? { cookies: [], origins: [] }), ms);
  } finally {
    // the cookies go first: a reset that fails later has replaced them all the same
    wasReset();
  }
  if (unreached !== undefined) throw new Error(`session storage was not cleared: ${unreached.message.replace(/^page\.evaluate: (?:Error: )?/, '')}`);
}

export function startState(page: Page, options: Options): StartState {
  const { origin, specId, ms, warn } = options;
  // the pass loaded the app in this tab before its first journey
  let appInTab = true;
  let stuck: string | undefined;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame() && URL.canParse(frame.url()) && new URL(frame.url()).origin === origin) appInTab = true;
  });
  return {
    stuck: () => stuck,
    async before(what) {
      if (stuck !== undefined) return;
      try {
        await reset(page, options, appInTab);
        appInTab = false;
      } catch (e) {
        // `setStorageState` cannot be told to stop: nothing that needs the browser may run beside it
        if (e instanceof ReadTimeout) {
          stuck = `the browser was not reset within ${ms / 1000} s`;
          warn(`${stuck}, so no more is run or judged there for ${specId}`);
        } else warn(`${what}: ${firstLine(e)}`);
      }
    },
  };
}
