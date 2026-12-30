// The journeys of one spec run one after another in one browser context (D16). What one leaves in the browser, a cookie
// choice or a filled cart, is gone before the next: it starts as a new context would, with the saved sign-in of the spec
// and nothing else, so a server that keeps a cart under its session cookie sees a new visitor too (D648). A second attempt
// of a journey and the judge start from what the browser held when that journey, or the first one, started. A spec with a
// saved sign-in is left as it is for those two: a sign-in whose token changes at each use would be lost.
import type { BrowserContext, Page } from 'playwright';
import { bounded, ReadTimeout } from './page-pass-state';

export interface StartState {
  /** Before the first journey: takes what the browser holds, which a second attempt of it and the judge start from. */
  remember(): Promise<void>;
  /**
   * Before a later journey: what a new context holds, with the saved sign-in. False when nothing more may be run or read
   * there: a reset did not end in its time and goes on. What could not be cleared is warned about, after `what` may see it.
   */
  before(what: string): Promise<boolean>;
  /**
   * Back to how journey `index` started, for a second attempt of it; the judge asks for the first (0). Nothing is reset
   * for a spec with a saved sign-in. Answers as `before`.
   */
  back(index: number, what: string): Promise<boolean>;
  /** Why `before` and `back` answer false from now on; undefined while they do not. */
  stuck(): string | undefined;
}

interface Options {
  origin: string;
  specId: string;
  /** the saved sign-in file of the spec, or none */
  storageState: string | undefined;
  ms: number;
  warn: (message: string) => void;
  /** the cookies and storage were replaced: what was learned about the visitor no longer holds */
  wasReset: () => void;
}

/** What a browser context can be set to: a saved sign-in file, or what `storageState` gave. */
type Held = Exclude<Parameters<BrowserContext['setStorageState']>[0], undefined>;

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

/** Leaves the document of the last journey, clears what it left and puts `held` in its place. */
async function reset(page: Page, held: Held, { origin, ms, wasReset }: Options, appInTab: boolean): Promise<void> {
  // with no page of the app in the tab since it was last cleared, there is no session storage of the app to clear
  const unreached = appInTab ? await failureOf(bounded(clearSessionStorage(page, origin), ms)) : undefined;
  // with the document still open, a reset can hang on its databases and end every journey after it: none is started
  const unleft = await failureOf(page.goto('about:blank', { timeout: ms }));
  if (unleft !== undefined) throw new Error(`the tab could not be left: ${firstLine(unleft)}`);
  await bounded(page.context().setStorageState(held), ms);
  wasReset();
  if (unreached !== undefined) throw new Error(`session storage was not cleared: ${unreached.message.replace(/^page\.evaluate: (?:Error: )?/, '')}`);
}

export function startState(page: Page, options: Options): StartState {
  const { origin, specId, storageState, ms, warn } = options;
  // the pass loaded the app in this tab before its first journey
  let appInTab = true;
  let stuck: string | undefined;
  let first: Held | undefined;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame() && URL.canParse(frame.url()) && new URL(frame.url()).origin === origin) appInTab = true;
  });
  const putBack = async (held: Held, what: string): Promise<boolean> => {
    if (stuck !== undefined) return false;
    try {
      await reset(page, held, options, appInTab);
      appInTab = false;
    } catch (e) {
      // `setStorageState` cannot be told to stop: nothing that needs the browser may run beside it
      if (e instanceof ReadTimeout) {
        stuck = `the browser was not reset within ${ms / 1000} s`;
        warn(`${stuck}, so no more is run or judged there for ${specId}`);
      } else warn(`${what}: ${firstLine(e)}`);
    }
    return stuck === undefined;
  };
  const clean: Held = storageState ?? { cookies: [], origins: [] };
  return {
    stuck: () => stuck,
    async remember() {
      if (storageState !== undefined) return;
      try {
        first = await bounded(page.context().storageState({ indexedDB: true }), ms);
      } catch (e) {
        const why = e instanceof ReadTimeout ? `no answer within ${ms / 1000} s` : firstLine(e);
        warn(`what the browser held before the first flow of ${specId} could not be read, so a second attempt of it and the judged page start with what was left: ${why}`);
      }
    },
    before: (what) => putBack(clean, what),
    async back(index, what) {
      const held = index === 0 ? first : clean;
      return storageState === undefined && held !== undefined ? putBack(held, what) : stuck === undefined;
    },
  };
}
