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

  const twins = (): number => [...((target?.getRootNode() as ParentNode | undefined)?.querySelectorAll(target!.localName) ?? [])].filter((e) => e.isEqualNode(target)).length;
  /** No other element of the page was like the target when the guard was armed: one that is like it later is the same, drawn anew. */
  let alone = false;
  const isTarget = (e: Element): boolean => e === target || (alone && target?.isConnected === false && e.isEqualNode(target));
  /** `path` is what was hit and all that holds it, from the inside out. */
  const judge = (path: Element[]): Hit => {
    // the label takes the press for its box, unless what was hit does its own thing on a click
    const through = path.findIndex((e) => e === box || labels.includes(e));
    const byLabel = through !== -1 && !path.slice(0, through).some((e) => e.matches(acts)) && !path.slice(through + 1).some((e) => e.matches('a[href], area[href]'));
    if (byLabel || (control === null && path.some(isTarget))) return [target, box].some((e) => e?.matches(':disabled')) ? 'disabled' : 'element';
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
      if (element !== null && !element.isConnected) return 'gone';
      const seen = element === null || point === null ? 'element' : look(point);
      if (typeof seen === 'object' && !anyway) return seen;
      alone = twins() === 1;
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
  private readonly others = new Map<Frame, Guard | null>();
  private constructor(
    private readonly page: Page,
    private readonly own: Guard,
    private readonly frame: Frame | null,
    private readonly holdsFrame: boolean,
  ) {}

  static async on(page: Page, at: ElementHandle, control: ElementHandle | null, point: Point | null): Promise<Guards> {
    const own = await at.evaluateHandle(guardPress, { control, acts: ACTS, at: point });
    const alone = page.frames().length === 1;
    return new Guards(page, own, alone ? page.mainFrame() : await at.ownerFrame(), !alone && (await own.evaluate((g) => g.holdsFrame)));
  }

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
    this.others.set(frame, null);
    const made = (async (): Promise<Guard> => {
      const nothing: JSHandle<null> = await frame.evaluateHandle(() => null);
      const guard = await nothing.evaluateHandle(guardPress, { control: null, acts: ACTS, at: null });
      await guard.evaluate((g) => g.arm(true));
      return guard;
    })();
    try {
      this.others.set(frame, await inTime(FRAME_MS, made));
    } catch {
      made.then(disarm, () => undefined);
    }
  }

  /** What the press hit, or null when nothing of it was heard. */
  async hit(): Promise<Hit | null> {
    const own = await this.own.evaluate((g) => g.hit());
    if (own !== null) return own;
    if (this.holdsFrame) return 'element';
    const heard = await Promise.all([...this.others.values()].map((guard) => guard?.evaluate((g) => g.hit()).catch(() => null)));
    return heard.find((hit) => hit != null) ?? null;
  }

  off(): void {
    for (const guard of [this.own, ...this.others.values()]) if (guard !== null) disarm(guard);
  }
}
