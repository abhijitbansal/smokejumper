// The guard of one press, in the page: it says whether the pointer is on the element, and it keeps a press that hits
// something else from the page. Playwright's click has the same check, and presses again after it.
import type { ElementHandle, Frame, JSHandle, Page } from 'playwright';

const POLL_MS = 100;
/** milliseconds another frame of the page is given to answer: one that is still loading answers nothing */
const FRAME_MS = 300;

/** Inside a label, what does, or may do, its own thing on a click instead of the label's. */
export const ACTS = [
  'a, area[href], button, input, select, textarea, summary, details, label, audio, video, iframe, object, embed, [onclick], [tabindex], [contenteditable]',
  ...['button', 'link', 'switch', 'checkbox', 'radio', 'tab', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'combobox', 'slider', 'spinbutton', 'textbox'].map((role) => `[role="${role}"]`),
].join(', ');

export interface Point {
  x: number;
  y: number;
}

/**
 * What `work` gives. After `ms`, or on a stop, the wait ends with an error; `work` goes on, and what becomes of it is no
 * news. A question to a page sets no time limit of its own, and a busy page answers nothing.
 */
export async function inTime<T>(ms: number, work: Promise<T>, halted: () => Error | null = () => null): Promise<T> {
  work.catch(() => undefined);
  const end = Date.now() + ms;
  let timer: ReturnType<typeof setInterval> | undefined;
  const over = new Promise<never>((_resolve, reject) => {
    timer = setInterval(() => {
      const stop = halted();
      if (stop !== null) reject(stop);
      else if (Date.now() >= end) reject(Object.assign(new Error(`the page gave no answer in ${ms}ms`), { name: 'TimeoutError' }));
    }, Math.min(ms, POLL_MS));
  });
  try {
    return await Promise.race([work, over]);
  } finally {
    clearInterval(timer);
  }
}

/** What a press hit: the element, or what is named; `disabled` is the element, which takes no press. */
export type Hit = 'element' | 'disabled' | { other: string };
/** No guard heard the press: a listener of the page took it first, or it went to a frame that has no guard. */
export type Unheard = 'unheard' | 'unwatched';

/**
 * Made in a frame of the page. `node` is what the press is for, the label of `control` when there is one, and null in a
 * frame that holds neither. Once armed, it lets the press through when its first event is for `node`, and else keeps every
 * event of that press from the page. It touches no event that a script made.
 */
function guardPress(node: Node | null, { control, acts, at }: { control: Node | null; acts: string; at: Point | null }) {
  const EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick'];
  const element = (node instanceof Element || node === null ? node : node.parentElement) as HTMLElement | null;
  // a text in a button is pressed by pressing the button, as Playwright's hover takes it
  const own = element === null || element.matches('input, textarea, select') || element.isContentEditable;
  const target = own ? element : (element.closest('button, [role="button"], a, [role="link"]') ?? element);
  const box = (control ?? element) as HTMLInputElement | null;
  const labels: Element[] = [...(box?.labels ?? [])];
  let point = at;
  let hit: Hit | null = null;
  /** The press is over, or is not made: the guard is never armed again. */
  let over = false;

  const twinsIn = (root: ParentNode): number =>
    [...root.querySelectorAll('*')].reduce((sum, e) => sum + Number(e.localName === target?.localName && e.isEqualNode(target)) + (e.shadowRoot ? twinsIn(e.shadowRoot) : 0), 0);
  /** No other element of the page was like the target when the guard was armed: one that is like it later is the same, drawn anew. */
  let alone = false;
  const isTarget = (e: Element): boolean => e === target || (alone && target?.isConnected === false && e.isEqualNode(target));
  const words = (e: Element): string => (e.getAttribute('aria-label') ?? (e as HTMLElement).innerText ?? e.textContent ?? '').replace(/\s+/g, ' ').trim();
  const isText = (n: Node): boolean => n.nodeType === 3 && n.textContent!.trim() !== '';
  /** Whether `e` is all that the component `host` draws itself: no other text, picture, control or filled slot beside it. */
  const isAllOf = (e: Element, host: Element): boolean => {
    const root = e.getRootNode() as ShadowRoot;
    const beside = (n: ParentNode & Node): boolean =>
      [...n.childNodes].some(isText) ||
      (n instanceof Element && !n.contains(e) && n.matches(`${acts}, img, svg`)) ||
      (n instanceof HTMLSlotElement && n.assignedNodes().some((given) => given.nodeType === 1 || isText(given)));
    return root.host === host && ![root, ...root.querySelectorAll(':not(style, script)')].some((n) => !e.contains(n) && beside(n));
  };
  /** Another control inside the one that is named takes the press for itself. One of the same words, the control of a label and all that a component draws are a part of it. */
  const isAnother = (e: Element, named: Element): boolean =>
    e.matches(acts) && e !== (named as HTMLLabelElement).control && !isAllOf(e, named) && (words(e) === '' || words(e) !== words(named));
  const isIn = (path: Element[]): boolean => {
    const at = path.findIndex(isTarget);
    return at !== -1 && !(path[at]!.matches(acts) && path.slice(0, at).some((e) => isAnother(e, path[at]!)));
  };
  /** `path` is what was hit and all that holds it, from the inside out. */
  const judge = (path: Element[]): Hit => {
    // the label takes the press for its box, unless what was hit does its own thing on a click
    const through = path.findIndex((e) => e === box || labels.includes(e));
    const byLabel = through !== -1 && !path.slice(0, through).some((e) => e.matches(acts)) && !path.slice(through + 1).some((e) => e.matches('a[href], area[href]'));
    if (byLabel || (control === null && isIn(path))) return [target, box].some((e) => e?.matches(':disabled')) ? 'disabled' : 'element';
    const first = path[0];
    // what holds the element covers nothing: the element is hidden, moved or gone
    if (first === undefined || (element !== null && (!element.isConnected || first.contains(element)))) return { other: '' };
    const names = ['id', 'class'].flatMap((name) => (first.getAttribute(name) ? [` ${name}="${first.getAttribute(name)}"`] : []));
    return { other: `<${first.tagName.toLowerCase()}${names.join('')}>` };
  };
  const look = ({ x, y }: Point): Hit => {
    let found = document.elementFromPoint(x, y);
    // words put into a slot belong to the host for the page, and to what holds the slot for the shadow root
    for (let root = found?.shadowRoot; root; root = found?.shadowRoot) {
      const inner = root.elementsFromPoint(x, y).find((e) => (root as ShadowRoot).contains(e));
      if (inner === undefined) break;
      found = inner;
    }
    const path: Element[] = [];
    for (let e = found; e; e = e.assignedSlot ?? e.parentElement ?? (e.getRootNode() as ShadowRoot).host ?? null) path.push(e);
    return judge(path);
  };
  const onMove = (event: PointerEvent): void => {
    if (event.isTrusted) point = { x: event.clientX, y: event.clientY };
  };
  const onPress = (event: Event): void => {
    if (!event.isTrusted) return;
    hit ??= judge(event.composedPath().filter((e): e is Element => e instanceof Element));
    // what comes of the press from here on is the page's
    if (hit === 'element') return off();
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  function off(): void {
    over = true;
    window.removeEventListener('pointermove', onMove, true);
    for (const type of EVENTS) window.removeEventListener(type, onPress, true);
  }
  window.addEventListener('pointermove', onMove, true);

  return {
    /** Something else than this frame can hear a press of `node`: a frame in it. */
    holdsFrame: element !== null && (element.matches('iframe, frame, object, embed') || element.querySelector('iframe, frame, object, embed') !== null),
    where: () => point,
    /** Arms the guard when the pointer is on the element with nothing between, or `anyway`; else says what it is on. */
    arm(anyway: boolean): 'armed' | 'gone' | { other: string } {
      if (over || (element !== null && !element.isConnected)) return 'gone';
      const seen = element === null || point === null ? 'element' : look(point);
      if (typeof seen === 'object' && !anyway) return seen;
      alone = target !== null && twinsIn(document) === 1;
      for (const type of EVENTS) window.addEventListener(type, onPress, true);
      return 'armed';
    },
    off,
    hit: () => hit,
  };
}
type Guard = JSHandle<ReturnType<typeof guardPress>>;

const disarm = (guard: Guard): void => void guard.evaluate((g) => g.off()).catch(() => undefined);

/** The guards of one press: in the frame of its element, and in every other frame, which a press can go to as well. */
export class Guards {
  /** By frame, for the document it holds now; one that is not armed did not answer. */
  private readonly others = new Map<Frame, { guard?: Guard; armed?: true }>();
  private over = false;
  private constructor(
    private readonly page: Page,
    private readonly own: Guard,
    private readonly frame: Frame | null,
    private readonly holdsFrame: boolean,
  ) {
    page.on('framenavigated', this.onNavigated);
  }

  static async on(page: Page, at: ElementHandle, control: ElementHandle | null, point: Point | null): Promise<Guards> {
    const own = await at.evaluateHandle(guardPress, { control, acts: ACTS, at: point });
    const alone = page.frames().length === 1;
    return new Guards(page, own, alone ? page.mainFrame() : await at.ownerFrame(), !alone && (await own.evaluate((g) => g.holdsFrame)));
  }

  /** The guard went with the document; the next look makes another. A new place in the same document counts as well. */
  private readonly onNavigated = (frame: Frame): void => {
    const guard = this.others.get(frame)?.guard;
    if (guard) disarm(guard);
    this.others.delete(frame);
  };

  /** Where the pointer is in the frame of the element, or null when it is not known. */
  where(): Promise<Point | null> {
    return this.own.evaluate((g) => g.where()).catch(() => null);
  }

  async arm(anyway: boolean): Promise<'armed' | 'gone' | { other: string }> {
    if (!this.holdsFrame) await Promise.all(this.page.frames().map((frame) => this.armOther(frame)));
    return this.own.evaluate((g, any) => g.arm(any), anyway);
  }

  private async armOther(frame: Frame): Promise<void> {
    if (frame === this.frame || this.others.has(frame)) return;
    const other: { guard?: Guard; armed?: true } = {};
    this.others.set(frame, other);
    const made = (async (): Promise<void> => {
      const nothing: JSHandle<null> = await frame.evaluateHandle(() => null);
      const guard = await nothing.evaluateHandle(guardPress, { control: null, acts: ACTS, at: null });
      // the press can be over by now, and the frame can hold another document
      if (this.over || this.others.get(frame) !== other) return disarm(guard);
      other.guard = guard;
      await guard.evaluate((g) => g.arm(true));
      other.armed = true;
    })();
    await inTime(FRAME_MS, made).catch(() => undefined);
  }

  async hit(): Promise<Hit | Unheard> {
    const own = await this.own.evaluate((g) => g.hit());
    if (own !== null) return own;
    if (this.holdsFrame) return 'element';
    const heard = await Promise.all(this.page.frames().map((frame) => (frame === this.frame ? null : this.heardIn(frame))));
    return heard.find((hit) => hit !== null && hit !== 'unwatched') ?? (heard.includes('unwatched') ? 'unwatched' : 'unheard');
  }

  private async heardIn(frame: Frame): Promise<Hit | 'unwatched' | null> {
    const { guard, armed } = this.others.get(frame) ?? {};
    if (!guard || !armed) return 'unwatched';
    return inTime(FRAME_MS, guard.evaluate((g) => g.hit())).catch(() => 'unwatched' as const);
  }

  /** Nothing of the guards is left in the page, also of one that is still being made. */
  off(): void {
    this.over = true;
    this.page.off('framenavigated', this.onNavigated);
    disarm(this.own);
    for (const { guard } of this.others.values()) if (guard) disarm(guard);
  }
}
