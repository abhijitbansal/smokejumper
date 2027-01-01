// The one press of a step: a click, a check or an uncheck. Playwright's own click tries again when what it would hit is
// not the element, and a page listener on `window` in the capture phase may have acted by then. So Playwright only moves
// the pointer there (`hover`, which makes all its checks and presses nothing), the mouse button goes down and up where the
// pointer is, and a guard in the page keeps a press that hits something else from it.
import { redactAndCut } from '@smokejumper/core';
import type { ElementHandle, Page, Locator as PwLocator } from 'playwright';
import type { Arrival } from './flow-arrival';
import { Guards, inTime, type Hit, type Point } from './flow-guard';

const POLL_MS = 100;
/** milliseconds the pointer and the last look have at least, however late in the limit the element became enabled */
const FLOOR_MS = 500;
/** milliseconds a cover is given to go before the pointer is moved again; twice as many each time */
const PATIENCE_MS = 500;
/** milliseconds the page is given to say what the press hit: a page that was left says nothing */
const VERDICT_MS = 1000;
/** milliseconds a press that asked for no page at once is given to do so */
const GRACE_MS = 100;
/** the most characters of what covers an element that an error repeats */
const MAX_COVER_CHARS = 80;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Where the press goes when it is not to the element itself: a point of the label of a box, from its padding box. */
export interface Aim {
  at: ElementHandle;
  position: Point;
}

export interface Press {
  page: Page;
  /** The element the action names: it is what must be enabled. */
  el: PwLocator;
  aim?: Aim;
  /** The limit of the action, and the moment it runs out: one for all of the action's waits before the press. */
  ms: number;
  deadline: number;
  /** milliseconds the page is given to take the press */
  loadMs: number;
  /** The stop on record for the flow, or null. */
  halted: () => Error | null;
  /** Told right before the press, and throws on a stop: from there on the step has pressed something. */
  sending: () => void;
  /** Told when the press was kept from the page after all. */
  withheld: () => void;
  /** Hears of the page that the press asks for. */
  arrival: Arrival;
}

/** What Playwright's log says lay over the element, when a wait for the pointer ran out of time. */
const coverInLog = (message: string): string | undefined => /(<[^\n]*?) intercepts pointer events/.exec(message)?.[1];
const named = (by: string): string => redactAndCut(by, MAX_COVER_CHARS);
const coveredBy = (by: string | undefined): string => (by ? `stayed covered by ${named(by)}` : 'stayed hidden, covered or moving');

/** The element was taken out of the page, or the page was left, while it was asked about. */
const detached = (e: unknown): boolean => e instanceof Error && /not attached to the DOM|context was destroyed/i.test(e.message);

/**
 * The way to the press, within the one limit. It presses nothing, so what fails here has not been sent.
 */
class Approach {
  private why = 'was gone';
  private deadline: number;
  /** Nothing is waited for past this moment, however often the page draws the element anew. */
  private readonly last: number;
  /** Where the pointer rests on the element, or null when it has to be moved there. */
  private point: Point | null = null;
  private moves = 0;
  private patience = PATIENCE_MS;

  constructor(private readonly press: Press) {
    this.deadline = press.deadline;
    this.last = press.deadline + FLOOR_MS;
  }

  /** Waits until the pointer is on the element with nothing between; the guards of the press it returns are armed. */
  async ready(): Promise<Guards> {
    try {
      for (;;) {
        this.why = 'was gone';
        const guards = await this.attempt((await this.press.el.elementHandle({ timeout: this.left() })) as ElementHandle);
        if (guards !== null) return guards;
        this.why = 'was gone';
        await this.pause(this.deadline);
      }
    } catch (e) {
      // Playwright's own words hold what was left of the limit, which differs from run to run
      if (!(e instanceof Error && e.name === 'TimeoutError')) throw e;
      const by = coverInLog(e.message);
      if (by !== undefined) this.why = coveredBy(by);
      throw new Error(`Timeout ${this.press.ms}ms exceeded: the element ${this.why}, so it was not pressed`, { cause: e });
    }
  }

  /** One round with the element the page shows now; null when the page drew it anew. */
  private async attempt(box: ElementHandle): Promise<Guards | null> {
    const { page, aim } = this.press;
    const making = Guards.on(page, aim?.at ?? box, aim ? box : null, this.point);
    let armed = false;
    try {
      const guards = await this.asked(making);
      await this.enabled(box);
      let seen = await this.pointed(box, guards);
      while (seen === 'not yet') {
        this.point = null;
        this.patience *= 2;
        await this.pause(this.deadline);
        seen = await this.pointed(box, guards);
      }
      this.point = await guards.where();
      armed = seen === 'armed';
      return armed ? guards : null;
    } catch (e) {
      // the page drew the element anew: the pointer may well rest on the one it shows now
      if (!detached(e)) throw e;
      this.point = await making.then((guards) => this.asked(guards.where())).catch(() => null);
      return null;
    } finally {
      if (!armed) making.then((guards) => guards.off(), () => undefined);
    }
  }

  /** Asked here, not waited for by Playwright, which asks only twice a second after a moment. */
  private async enabled(box: ElementHandle): Promise<void> {
    this.why = 'stayed disabled';
    while (!(await this.asked(box.isEnabled()))) await this.pause(this.deadline);
    this.deadline = Math.max(this.deadline, Math.min(Date.now() + FLOOR_MS, this.last));
    this.why = coveredBy(undefined);
  }

  /**
   * Moves the pointer to the element, unless it is there, and asks for a while whether it is on it, moving nothing. The
   * look decides about waiting only: when the pointer reached the element twice and the time is out, the guard decides.
   */
  private async pointed(box: ElementHandle, guards: Guards): Promise<'armed' | 'gone' | 'not yet'> {
    const { aim } = this.press;
    if (this.point === null) {
      await this.asked((aim?.at ?? box).hover({ ...(aim ? { position: aim.position } : {}), timeout: this.left() }));
      this.moves += 1;
    }
    const until = Math.min(Date.now() + this.patience, this.deadline);
    for (;;) {
      const late = Date.now() >= until;
      if (!(await this.asked(box.isEnabled()))) this.why = 'stayed disabled';
      else {
        const seen = await this.asked(guards.arm(late && until >= this.deadline && this.moves > 1));
        if (typeof seen === 'string') return seen;
        this.why = coveredBy(seen.other);
      }
      if (late) return 'not yet';
      await this.rest(until);
    }
  }

  // Playwright reads a limit of 0 as no limit
  private left(): number {
    return Math.max(1, this.deadline - Date.now());
  }

  private asked<T>(work: Promise<T>): Promise<T> {
    return inTime(Math.max(1, this.last - Date.now()), work, this.press.halted);
  }

  /** A short wait, no longer than until `end`; a stop, or a time that is out, ends the way. */
  private async pause(end: number): Promise<void> {
    if (Date.now() >= end && this.press.halted() === null) throw Object.assign(new Error('the time is out'), { name: 'TimeoutError' });
    await this.rest(end);
  }

  /**
   * A short wait, no longer than until `end`; only a stop ends the way. An answer of the page can come after the end of a
   * round of looks: that is the time for one more look, and the limit of the step is not out (D699).
   */
  private async rest(end: number): Promise<void> {
    const stop = this.press.halted();
    if (stop !== null) throw stop;
    await sleep(Math.max(1, Math.min(POLL_MS, end - Date.now())));
  }
}

/** Why a press was kept from the page. */
function whyWithheld(hit: Hit): string {
  const was = hit === 'disabled' ? 'disabled' : hit !== 'element' && hit.other ? `covered by ${named(hit.other)}` : 'hidden, moved or gone';
  return `the element was ${was} at the moment of the press, so it was not pressed`;
}

/**
 * Waits until the element can be pressed, presses once, and waits for the page that the press asks for; no part of this
 * tries the press again. Returns whether the page was left. Throws when the press hit something else, and nothing of it
 * reached the page.
 */
export async function pressOnce(press: Press): Promise<boolean> {
  const { page, halted } = press;
  const guards = await new Approach(press).ready();
  try {
    // nothing waits between the last look, the stop read in `sending`, and the press
    press.sending();
    // both at once, as a click of Playwright: a timer of the page hardly has the time to bring something
    // under the pointer between them, and the button never stays down
    await inTime(press.loadMs, Promise.all([page.mouse.down(), page.mouse.up()]), halted);
    // a page that does not say was left, or is busy with the press: in doubt it was made. So it was when nothing was heard
    // though every frame is watched: a listener of the page itself took the press first
    const hit = await inTime(VERDICT_MS, guards.hit(), halted).catch(() => 'element' as const);
    if (hit !== 'element' && hit !== 'unheard' && halted() === null) {
      // what no guard kept from the page may have acted, so nothing is tried after it
      if (hit === 'unwatched') throw new Error('the press may have gone to a frame of the page that could not be watched');
      press.withheld();
      throw new Error(whyWithheld(hit));
    }
  } finally {
    guards.off();
  }
  const left = await press.arrival.come(GRACE_MS);
  const stop = halted();
  if (stop !== null) throw stop;
  return left;
}
