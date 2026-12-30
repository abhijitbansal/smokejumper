// The journeys of one spec run one after another in one browser context (D16). What one leaves in the browser, a cookie
// choice or a filled cart, is gone before the next, before a second attempt and before the page is judged: each starts as a
// new context would, with the saved sign-in of the spec and nothing else, so a server that keeps a cart under its session
// cookie sees a new visitor too (D648).
import type { Page } from 'playwright';
import { bounded, ReadTimeout } from './page-pass-state';

export interface StartState {
  /**
   * Puts the browser back to how a journey starts. False when nothing more may be run or read there: the reset did not end
   * in its time and goes on. What could not be cleared is warned about, after `what` may see it.
   */
  restore(what: string): Promise<boolean>;
  /** Why `restore` answers false from now on; undefined while it does not. */
  stuck(): string | undefined;
}

interface Options {
  origin: string;
  /** the saved sign-in file of the spec, or none */
  storageState: string | undefined;
  ms: number;
  warn: (message: string) => void;
}

const firstLine = (e: unknown): string => (e as Error).message.split('\n')[0] as string;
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

/** Leaves the document of the last journey and clears what it left. Every part is tried, whatever failed before it. */
async function reset(page: Page, { origin, storageState, ms }: Options, appInTab: boolean): Promise<void> {
  // with no page of the app in the tab since it was last cleared, there is no session storage of the app to clear
  const unreached = appInTab ? await failureOf(bounded(clearSessionStorage(page, origin), ms)) : undefined;
  const unleft = await failureOf(page.goto('about:blank', { timeout: ms }));
  await bounded(page.context().setStorageState(storageState ?? { cookies: [], origins: [] }), ms);
  if (unleft !== undefined) throw new Error(`the tab could not be left: ${firstLine(unleft)}`);
  if (unreached !== undefined) throw new Error(`session storage was not cleared: ${unreached.message.replace(/^page\.evaluate: (?:Error: )?/, '')}`);
}

export function startState(page: Page, options: Options): StartState {
  const { origin, ms, warn } = options;
  // the pass loaded the app in this tab before its first journey
  let appInTab = true;
  let stuck: string | undefined;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame() && URL.canParse(frame.url()) && new URL(frame.url()).origin === origin) appInTab = true;
  });
  return {
    stuck: () => stuck,
    async restore(what) {
      if (stuck !== undefined) return false;
      try {
        await reset(page, options, appInTab);
        appInTab = false;
      } catch (e) {
        // `setStorageState` cannot be told to stop: nothing that needs the browser may run beside it
        if (e instanceof ReadTimeout) stuck = `the browser was not reset within ${ms / 1000} s after the flow before it`;
        else warn(`${what}: ${firstLine(e)}`);
      }
      return stuck === undefined;
    },
  };
}
