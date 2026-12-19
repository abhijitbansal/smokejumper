// A check browser for the unit tests of `auth`: its visit of baseURL never ends until the browser is closed, and then it
// fails the way Playwright's does when the browser goes away under it.
import type { Browser } from 'playwright';

export interface HangingCheck {
  log: { visiting: boolean; closed: number };
  launch: () => Promise<Browser>;
}

/**
 * `isConnected` stays true on purpose: whether the command saves after a signal must depend on the signal, and not on
 * the check noticing that its browser went away (that has its own test).
 */
export function hangingCheck(): HangingCheck {
  const log = { visiting: false, closed: 0 };
  let release = (): void => {};
  const page = {
    goto: () =>
      new Promise<never>((_, reject) => {
        log.visiting = true;
        release = () => reject(new Error('Target page, context or browser has been closed'));
      }),
  };
  const browser = {
    newContext: async () => ({ route: async () => {}, newPage: async () => page, close: async () => {} }),
    close: async () => {
      log.closed += 1;
      release();
    },
    isConnected: () => true,
  } as unknown as Browser;
  return { log, launch: async () => browser };
}
