// Whether an element can take the one press of a step, learned without sending one. A click that Playwright only tries
// sends the real input and stops the events with a listener on `window`: a page whose own listener was there first, in the
// capture phase, hears them and acts, and the step then clicks a second time. A hover presses nothing.
import type { ElementHandle, Locator as PwLocator } from 'playwright';

const POLL_MS = 100;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Where the press goes when it is not to the element itself: a point of the label of a box. */
export interface Aim {
  at: ElementHandle;
  position: { x: number; y: number };
}

/**
 * Waits until `el` is enabled and it, or `aim`, is visible, still and the element under the pointer, all within the one
 * limit of `ms` from `since`; throws when that does not come. It presses nothing, so what fails here has not been sent.
 */
export async function readyForPress(el: PwLocator, ms: number, aim?: Aim, since = Date.now()): Promise<void> {
  const deadline = since + ms;
  // Playwright reads a limit of 0 as no limit
  const left = (): number => Math.max(1, deadline - Date.now());
  const point = (): Promise<void> => (aim === undefined ? el.hover({ timeout: left() }) : aim.at.hover({ position: aim.position, timeout: left() }));
  const notPressed = (why: string): Error => new Error(`Timeout ${ms}ms exceeded: the element ${why}, so it was not pressed`);
  try {
    while (!(await el.isEnabled({ timeout: left() }))) {
      // said before the last moment, where the question itself would run out of time and lose the reason
      if (Date.now() + POLL_MS >= deadline) throw notPressed('stayed disabled');
      await sleep(POLL_MS);
    }
    await point();
    // once more, with what the pointer brought up in place: a tooltip or a menu can lie over the element now
    await point();
  } catch (e) {
    // Playwright's own words hold what was left of the limit, which differs from run to run
    if (e instanceof Error && e.name === 'TimeoutError') throw notPressed('stayed hidden, covered or moving, or was gone');
    throw e;
  }
}
