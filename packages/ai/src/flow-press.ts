// The one press of a step: a click, a check or an uncheck. Playwright's own click tries again when what it would hit is
// not the element: it stops the events with a listener on `window`, and a page listener that was there first, in the
// capture phase, has heard them and acted by then. So the press is a forced one, which checks nothing and cannot press
// again, and what it would have checked is waited for and read here, right before it.
import { redactAndCut } from '@smokejumper/core';
import type { ElementHandle, Page, Locator as PwLocator } from 'playwright';

const POLL_MS = 100;
/** milliseconds the pointer and the last look have at least, however late in the limit the element became enabled */
const FLOOR_MS = 500;
/** the most characters of what covers an element that an error repeats */
const MAX_COVER_CHARS = 80;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Inside a label, what does, or may do, its own thing on a click instead of the label's. */
export const ACTS = [
  'a, area[href], button, input, select, textarea, summary, details, label, audio, video, iframe, object, embed, [onclick], [tabindex], [contenteditable]',
  ...['button', 'link', 'switch', 'checkbox', 'radio', 'tab', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'combobox', 'slider', 'spinbutton', 'textbox'].map((role) => `[role="${role}"]`),
].join(', ');

/** A point of an element, measured from the top left of its padding box, which is what a click position is measured from. */
export interface Point {
  x: number;
  y: number;
}

/** Where the press goes when it is not to the element itself: a point of the label of a box. */
export interface Aim {
  at: ElementHandle;
  position: Point;
}

export interface Press {
  /** The element the action names: it is what must be enabled. */
  el: PwLocator;
  aim?: Aim;
  /** The limit of the action, and the moment it runs out: one for all of the action's waits before the press. */
  ms: number;
  deadline: number;
  /** milliseconds a page that the press asks for is waited for */
  loadMs: number;
  /** The stop on record for the flow, or null. */
  halted: () => Error | null;
  /** Told right before the press, and throws on a stop: from there on the step has pressed something. */
  sending: () => void;
  /** Gives up a page that is still on its way, so that the one shown can be read. */
  stopLoading: () => Promise<void>;
  input: (at: ElementHandle, options: { force: true; position: Point; timeout: number }) => Promise<void>;
}

/** What the last look before the press found: where to press, or why not now. */
type Look = { position: Point } | { why: 'gone' | 'disabled' | 'hidden' } | { why: 'covered'; by: string };

/**
 * Read in the page: whether `node` is enabled, and whether what lies at the point of the press is the element, something
 * inside it, or its label. With `position`, `node` is the label of `control` and the point is that one.
 */
function look(node: Node, { control, position, acts }: { control: Node | null; position: Point | null; acts: string }): Look {
  const at = node as HTMLElement;
  if (!at.isConnected) return { why: 'gone' };
  // enabled is asked of the control a press works, as Playwright finds it
  const near = at.matches('input, textarea, select') ? at : (at.closest<HTMLElement>('button, [role="button"], [role="checkbox"], [role="radio"]') ?? at);
  const interactive = 'a, input, textarea, button, select, [role="link"], [role="button"], [role="checkbox"], [role="radio"]';
  const box = (control as HTMLElement | null) ?? (near.matches(interactive) ? near : (near.closest('label')?.control ?? near));
  const said = box.closest('[aria-disabled="true" i], [aria-disabled="false" i]')?.getAttribute('aria-disabled')?.toLowerCase();
  if (box.matches(':disabled') || (said === 'true' && box.matches('a[href], area[href], button, input, select, textarea, option, [role]'))) return { why: 'disabled' };
  /** The middle of the first part of the element that is in the window: a link can be written over two lines. */
  const middle = (): Point | null => {
    for (const rect of at.getClientRects()) {
      const left = Math.max(rect.left, 0);
      const right = Math.min(rect.right, window.innerWidth);
      const top = Math.max(rect.top, 0);
      const bottom = Math.min(rect.bottom, window.innerHeight);
      if (right > left && bottom > top && (right - left) * (bottom - top) > 0.99) return { x: (left + right) / 2, y: (top + bottom) / 2 };
    }
    return null;
  };
  let inWindow = position === null ? middle() : null;
  if (position === null && inWindow === null) {
    at.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    inWindow = middle();
  }
  const frame = at.getBoundingClientRect();
  const style = getComputedStyle(at);
  const origin = { x: frame.x + Number.parseFloat(style.borderLeftWidth), y: frame.y + Number.parseFloat(style.borderTopWidth) };
  const point = position === null ? inWindow : { x: origin.x + position.x, y: origin.y + position.y };
  if (point === null || style.visibility !== 'visible') return { why: 'hidden' };
  let hit = document.elementFromPoint(point.x, point.y);
  for (;;) {
    const inner = hit?.shadowRoot?.elementFromPoint(point.x, point.y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  /** What was hit and all that holds it, through slots and shadow hosts. */
  const chain: Element[] = [];
  for (let e: Element | null = hit; e; e = e.assignedSlot ?? e.parentElement ?? (e.getRootNode() as ShadowRoot).host ?? null) chain.push(e);
  const found = { position: { x: point.x - origin.x, y: point.y - origin.y } };
  const target = at.matches('input, textarea, select') || at.isContentEditable ? at : (at.closest('button, [role="button"], a, [role="link"]') ?? at);
  if (position === null && chain.includes(target)) return found;
  // the label takes the press for its box, unless what was hit does its own thing on a click
  const labels: Element[] = [...((box as HTMLInputElement).labels ?? [])];
  const through = chain.findIndex((e) => e === box || labels.includes(e));
  const taken = through !== -1 && !chain.slice(0, through).some((e) => e.matches(acts)) && !chain.slice(through + 1).some((e) => e.matches('a[href], area[href]'));
  if (taken) return found;
  const names = ['id', 'class'].flatMap((name) => (hit?.getAttribute(name) ? [` ${name}="${hit.getAttribute(name)}"`] : []));
  return { why: 'covered', by: hit === null ? '' : `<${hit.tagName.toLowerCase()}${names.join('')}>` };
}

/** What Playwright's log says lay over the element, when a wait for the pointer ran out of time. */
const coverInLog = (message: string): string | undefined => /(<[^\n]*?) intercepts pointer events/.exec(message)?.[1];
const coveredBy = (by: string | undefined): string => (by ? `stayed covered by ${redactAndCut(by, MAX_COVER_CHARS)}` : 'stayed hidden, covered or moving');

/** The element was taken out of the page, or the page was left, while it was asked about. */
const detached = (e: unknown): boolean => e instanceof Error && /not attached to the DOM|context was destroyed/i.test(e.message);

/**
 * Waits until the element can take the press, within the one limit, and returns where to make it; throws when that does
 * not come. It presses nothing, so what fails here has not been sent. The pointer goes there once: what comes up over the
 * element afterwards is waited out, or not.
 */
async function ready({ el, aim, ms, deadline: limit, halted }: Press): Promise<{ at: ElementHandle; position: Point }> {
  let deadline = limit;
  let why = 'was gone';
  // Playwright reads a limit of 0 as no limit
  const left = (): number => Math.max(1, deadline - Date.now());
  /** Nothing is waited for past this moment, however often the page draws the element anew. */
  const last = limit + FLOOR_MS;
  const asked = <T>(work: Promise<T>): Promise<T> => inTime(Math.max(1, last - Date.now()), work);
  const stop = (): void => {
    const stopped = halted();
    if (stopped !== null) throw stopped;
  };
  const notPressed = (cause?: unknown): Error => new Error(`Timeout ${ms}ms exceeded: the element ${why}, so it was not pressed`, { cause });
  try {
    for (;;) {
      stop();
      why = 'was gone';
      const named = await el.elementHandle({ timeout: left() });
      const at = aim?.at ?? named;
      try {
        why = 'stayed disabled';
        // asked here, not waited for by Playwright, which asks only twice a second after a moment
        while (!(await asked(named.isEnabled()))) {
          stop();
          if (Date.now() >= deadline) throw notPressed();
          await sleep(Math.min(POLL_MS, left()));
        }
        deadline = Math.max(deadline, Math.min(Date.now() + FLOOR_MS, last));
        why = coveredBy(undefined);
        await at.hover({ ...(aim ? { position: aim.position } : {}), timeout: left() });
        for (;;) {
          stop();
          const seen = await asked(at.evaluate(look, { control: aim ? named : null, position: aim?.position ?? null, acts: ACTS }));
          if ('position' in seen) return { at, position: seen.position };
          if (seen.why === 'gone') break;
          why = seen.why === 'covered' ? coveredBy(seen.by) : seen.why === 'disabled' ? 'stayed disabled' : 'stayed hidden';
          if (Date.now() >= deadline) throw notPressed();
          await sleep(Math.min(POLL_MS, left()));
        }
      } catch (e) {
        // the page drew the element anew: the one it shows now is taken
        if (!detached(e)) throw e;
      }
      why = 'was gone';
      if (Date.now() >= deadline) throw notPressed();
      await sleep(Math.min(POLL_MS, left()));
    }
  } catch (e) {
    // Playwright's own words hold what was left of the limit, which differs from run to run
    if (!(e instanceof Error && e.name === 'TimeoutError')) throw e;
    const by = coverInLog(e.message);
    if (by !== undefined) why = coveredBy(by);
    throw notPressed(e);
  }
}

/** What `work` gives, or a timeout: an element handle sets no time limit of its own, and a busy page answers nothing. */
async function inTime<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`no answer in ${ms}ms`), { name: 'TimeoutError' })), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Playwright's words for a click whose events were made and whose new page it was still waiting for. */
const pressedAndWaiting = (e: unknown): boolean => e instanceof Error && e.name === 'TimeoutError' && e.message.includes('click action done');

/**
 * Chromium answers nothing about the shown page while another is on its way, and the questions of an expectation have no
 * time limit of their own: the load is given up, as with the stop button of a browser.
 */
export async function stopLoading(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Page.stopLoading');
  } finally {
    await session.detach();
  }
}

/**
 * Waits for the press, and for the page it asks for, which Playwright waits for too. A stop ends the wait. A page that
 * does not come in time fails no press that was made: the expectation decides.
 */
async function delivered(press: Promise<void>, { halted, stopLoading: giveUp }: Press): Promise<void> {
  const over = press.then(
    () => true,
    async (e: unknown) => {
      if (!pressedAndWaiting(e)) throw e;
      await giveUp();
      return true;
    },
  );
  over.catch(() => undefined); // what a stop leaves behind may still fail later: that is no news
  while (!(await Promise.race([over, sleep(POLL_MS).then(() => false)]))) {
    const stop = halted();
    if (stop !== null) throw stop;
  }
}

/** Waits until the element can be pressed, and presses it once: no part of this tries the press again. */
export async function pressOnce(press: Press): Promise<void> {
  const { at, position } = await ready(press);
  // nothing waits between the last look, the stop read in `sending`, and the press
  press.sending();
  await delivered(press.input(at, { force: true, position, timeout: press.loadMs }), press);
}
