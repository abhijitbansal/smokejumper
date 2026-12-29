import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ElementHandle, Frame, JSHandle } from 'playwright';
import { watchFrames } from './frame-wait';
import { bounded, ReadTimeout, stall, type PagePassState } from './page-pass-state';
import { openPicture } from './png-cut';

/**
 * The scroll before the full-page picture: screens down at most, the wait after each, and the longest it takes in all, with
 * what it waits for. 3 s: the steps take 1.5 s at most, so a fade that the last one starts (usually under 1 s) still ends
 * inside it, and a page costs no more than that however many animations it starts.
 */
const SCROLL_MAX_STEPS = 15;
const SCROLL_STEP_MS = 100;
const SCROLL_TIMEOUT_MS = 3000;

/** The tallest page a full-page picture and its slices show; the rest is cut off. */
export const FULL_PAGE_MAX_HEIGHT = 12_000;

/** The slices of a long page: the page from the top down, at a size a model can read. */
const NARROW_WIDTH = 768;
const NARROW_SLICE_HEIGHT = 1200;
const WIDE_SLICE_HEIGHT = 1400;
const SLICE_TIMEOUT_MS = 15_000;

/** A box that scrolls inside the page stands for it when it covers this share of the window and holds this many times its height. */
const SCROLLER_MIN_AREA = 0.5;
const SCROLLER_MIN_RATIO = 1.3;

/** The box of an app shell that scrolls in place of the document; null when the document scrolls. */
export type Scroller = ElementHandle<Element> | null;

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const firstLineOf = (e: unknown): string => (e as Error).message.split('\n')[0] as string;

/**
 * On a page whose document fits the window (one px over at most), the largest visible box that scrolls vertically, covers
 * half of the window or more and holds 1.3 times its height or more: an app shell, not a side list. Null when there is none,
 * and when the read fails: the page is then taken as it is.
 */
export async function findScroller(st: PagePassState): Promise<Scroller> {
  try {
    const found = await bounded(
      st.page.evaluateHandle(
        ({ area, ratio }) => {
          if (document.documentElement.scrollHeight > window.innerHeight + 1) return null;
          let best: Element | null = null;
          let covered = window.innerWidth * window.innerHeight * area;
          for (const box of document.querySelectorAll('body, body *')) {
            if (box.clientHeight === 0 || box.scrollHeight < box.clientHeight * ratio) continue;
            if (!['auto', 'scroll'].includes(getComputedStyle(box).overflowY) || !box.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
            const r = box.getBoundingClientRect();
            const shown = Math.max(0, Math.min(r.right, window.innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
            // of two that cover the same, the first in the page: the outer one
            if (shown > covered || (best === null && shown >= covered)) [best, covered] = [box, shown];
          }
          return best;
        },
        { area: SCROLLER_MIN_AREA, ratio: SCROLLER_MIN_RATIO },
      ),
      st.readMs,
    );
    return found.asElement() as Scroller;
  } catch (e) {
    if (e instanceof ReadTimeout) await stall(st, 'the box that scrolls');
    else if (!st.stalled) st.warnings.push(`the box that scrolls could not be looked for: ${firstLineOf(e)}`);
    return null;
  }
}

/** Puts the box, or the document, `step` of its own heights down. */
const scrollToStep = (st: PagePassState, box: Scroller, step: number): Promise<void> =>
  st.page.evaluate(
    ({ node, n }) => (node ?? window).scrollTo({ top: n * (node ? node.clientHeight : window.innerHeight), left: 0, behavior: 'instant' }),
    { node: box, n: step },
  );

/** Where the box, or the document, is shown down to, and how far its content goes. */
const reachOf = (st: PagePassState, box: Scroller): Promise<number[]> =>
  st.page.evaluate(
    (node) => (node ? [node.scrollTop + node.clientHeight, node.scrollHeight] : [window.scrollY + window.innerHeight, document.documentElement.scrollHeight]),
    box,
  );

/**
 * Scrolls down screen by screen so that lazy pictures and content that appears on scroll are there for the pictures, waits
 * for the pictures it passed and, with `forFrames`, for the frames of the scrolled part (`watchFrames`), goes back to
 * the top, also when a step fails, and waits for the animations that the scroll started. The caps are Node's: a page that grows as it
 * is scrolled has no end. Each read is bounded by what is left of the 3 s and by the read limit (the frames have a limit of their own); a page that gives no answer
 * within the read limit is closed, as by any other read.
 */
export async function scrollThrough(st: PagePassState, box: Scroller = null, forFrames = true): Promise<void> {
  const until = Date.now() + SCROLL_TIMEOUT_MS;
  // whether the running read was given less than the read limit: then no answer says the time is up, not that the page is stuck
  let cut = false;
  const read = <T>(work: Promise<T>): Promise<T> => {
    const left = Math.max(1, until - Date.now());
    cut = left < st.readMs;
    return bounded(work, cut ? left : st.readMs);
  };
  const tried = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (e) {
      if (e instanceof ReadTimeout) {
        if (!cut) await stall(st, 'the scroll before the full-page picture');
      } else if (!st.stalled) st.warnings.push(`scroll before the full-page picture failed: ${firstLineOf(e)}`);
    }
  };
  const frames = watchFrames(st.page);
  let reached = 0;
  await tried(async () => {
    for (let step = 1; step <= SCROLL_MAX_STEPS && Date.now() < until; step++) {
      await read(scrollToStep(st, box, step));
      await wait(SCROLL_STEP_MS);
      const at = await read(reachOf(st, box));
      reached = Number(at[0]);
      if (!(reached < Number(at[1]))) break;
    }
    while (Date.now() < until && (await pendingPictures(st, box, reached, read)) > 0) await wait(SCROLL_STEP_MS);
  });
  // also after a scroll that used up its time: the frames it asked for have a time of their own
  try {
    if (forFrames && !st.stalled) await frames.drawn((frame) => inScrolledPart(box, frame, reached));
  } finally {
    frames.stop();
    await backToTop(st, box);
  }
  // after the way back, which can start some of its own: those the scroll started have run on in the meantime
  if (!st.stalled) await tried(() => animationsEnded(st, until, read));
}

/**
 * Waits until no CSS animation or transition is running that can still end before `until`: an endless, a paused, a
 * scroll-driven or a longer one is pictured as it is. One step first, because the last scroll may only now start one.
 */
async function animationsEnded(st: PagePassState, until: number, read: <T>(work: Promise<T>) => Promise<T>): Promise<void> {
  while (Date.now() < until) {
    await wait(SCROLL_STEP_MS);
    const left = until - Date.now();
    if (left <= 0) return;
    const running = await read(
      st.page.evaluate(
        (ms) => [
          document.getAnimations().filter((animation) => {
            if (animation.playState !== 'running' || animation.timeline !== document.timeline) return false;
            const at = Number(animation.currentTime ?? 0);
            const end = Number(animation.effect?.getComputedTiming().endTime);
            const rate = animation.playbackRate;
            // at a rate of 0 it stands still and ends never
            return rate !== 0 && (rate > 0 ? (end - at) / rate : at / -rate) <= ms;
          }).length,
        ],
        left,
      ),
    );
    if (!(Number(running[0]) > 0)) return;
  }
}

/** Whether the element of `frame` is shown, above `reached` in the box or the document. */
async function inScrolledPart(box: Scroller, frame: Frame, reached: number): Promise<boolean> {
  const element = await frame.frameElement();
  return element.evaluate(
    (held, { scroller, bottom }) => {
      const node = held as Element;
      const at = node.getBoundingClientRect();
      const offset = scroller ? scroller.scrollTop - scroller.getBoundingClientRect().top : window.scrollY;
      // a frame for tracking or sign-in often stands off the page to the left or above it, or is fully see-through
      const onPage = at.right + window.scrollX > 0 && at.bottom + offset > 0;
      return node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && at.width > 1 && at.height > 1 && onPage && at.top + offset < bottom;
    },
    { scroller: box, bottom: reached },
  );
}

/** The way back, with the read limit of its own: the time of the scroll may be up. */
async function backToTop(st: PagePassState, box: Scroller): Promise<void> {
  if (st.stalled) return;
  try {
    await bounded(scrollToStep(st, box, 0), st.readMs);
  } catch (e) {
    if (e instanceof ReadTimeout) await stall(st, 'the scroll before the full-page picture');
    else if (!st.stalled) st.warnings.push(`could not scroll back to the top: ${firstLineOf(e)}`);
  }
}

/** The elements `drawSkipped` changed, with the value and the priority of their own style before it. */
type Drawn = JSHandle<Array<[HTMLElement, string, string]>>;

/**
 * Has the browser draw what `content-visibility: auto` leaves out while it is out of view: in a picture of the whole page
 * nearly everything is, and the reader saw empty boxes. What the page hides with `hidden` stays hidden. Gives back what
 * `undraw` needs, and nothing when the page could not be asked: its pictures are then taken as it is.
 */
export async function drawSkipped(st: PagePassState): Promise<Drawn | undefined> {
  try {
    return await bounded(
      st.page.evaluateHandle(() => {
        const changed: Array<[HTMLElement, string, string]> = [];
        for (const node of document.querySelectorAll<HTMLElement>('body, body *')) {
          if (node.style === undefined || getComputedStyle(node).contentVisibility !== 'auto') continue;
          changed.push([node, node.style.getPropertyValue('content-visibility'), node.style.getPropertyPriority('content-visibility')]);
          node.style.setProperty('content-visibility', 'visible', 'important');
        }
        return changed;
      }),
      st.readMs,
    );
  } catch (e) {
    if (e instanceof ReadTimeout) await stall(st, 'what the page draws only in view');
    else if (!st.stalled) st.warnings.push(`what the page draws only in view may be blank in its full-page picture: ${firstLineOf(e)}`);
    return undefined;
  }
}

/** Whether `drawSkipped` found a block to draw, so that the page may be laid out in another way than before. */
export async function hasDrawn(st: PagePassState, drawn: Drawn | undefined): Promise<boolean> {
  if (drawn === undefined || st.stalled) return false;
  try {
    return (await bounded(drawn.evaluate((changed) => changed.length), st.readMs)) > 0;
  } catch (e) {
    // a page that moved on is told by the caller, as for `undraw`
    if (e instanceof ReadTimeout) await stall(st, 'what the page draws only in view');
    return false;
  }
}

/** Gives the elements their own style back, so that what is read later finds the page as it was. */
export async function undraw(st: PagePassState, drawn: Drawn | undefined): Promise<void> {
  if (drawn === undefined || st.stalled) return;
  try {
    await bounded(
      drawn.evaluate((changed) => {
        for (const [node, value, priority] of changed) {
          if (value === '') node.style.removeProperty('content-visibility');
          else node.style.setProperty('content-visibility', value, priority);
          if (node.getAttribute('style') === '') node.removeAttribute('style');
        }
      }),
      st.readMs,
    );
  } catch (e) {
    // a page that moved on has none of these elements any more; the caller says where it went
    if (e instanceof ReadTimeout) await stall(st, 'what the page draws only in view');
  }
}

/** The pictures that are drawn above `reached`, in the box or the document, and have not finished loading. */
async function pendingPictures(st: PagePassState, box: Scroller, reached: number, read: <T>(work: Promise<T>) => Promise<T>): Promise<number> {
  const found = await read(
    st.page.evaluate(
      ({ node, bottom }) => {
        const offset = node ? node.scrollTop - node.getBoundingClientRect().top : window.scrollY;
        return [
          Array.from((node ?? document).querySelectorAll('img')).filter((i) => !i.complete && i.getClientRects().length > 0 && i.getBoundingClientRect().top + offset < bottom)
            .length,
        ];
      },
      { node: box, bottom: reached },
    ),
  );
  return Number(found[0]);
}

/** The slices of a pass and, when they stop short of the page, the px they reach and the height of the page or the box. */
export interface Slices {
  parts: string[];
  end?: { at: number; of: number };
}

export const sliceHeightOf = (st: PagePassState): number => (st.input.width < NARROW_WIDTH ? NARROW_SLICE_HEIGHT : WIDE_SLICE_HEIGHT);

const withEnd = (parts: string[], at: number, of: number): Slices => (parts.length > 0 && at < of ? { parts, end: { at, of } } : { parts });

/**
 * What `capture.hide` leaves out of a picture: a style of the picture alone, so no check sees it. A rule for each selector:
 * one that the browser cannot read then drops itself only.
 */
export const hiddenIn = (st: PagePassState): { style?: string } =>
  st.input.hide === undefined || st.input.hide.length === 0 ? {} : { style: st.input.hide.map((selector) => `${selector} { visibility: hidden !important; }`).join('\n') };

/** As many slices as reach the end of the whole-page picture: 10 of 1,200 px, 9 of 1,400 px (D534). */
const mostSlices = (st: PagePassState): number => Math.ceil(FULL_PAGE_MAX_HEIGHT / sliceHeightOf(st));

/**
 * The slices of a run go to `screenshots/<key>-part<n>.png`; this takes them in turn until `take` returns false or throws,
 * at most `mostSlices`, a box's like a page's: the count bounds the time of the pass and the pictures an agent is asked
 * to read. None is started with less of the run left than one may take.
 */
async function slices(st: PagePassState, take: (n: number, path: string) => Promise<boolean>): Promise<string[]> {
  const parts: string[] = [];
  const most = mostSlices(st);
  const deadline = st.input.perf?.deadline;
  for (let n = 1; n <= most; n++) {
    if (deadline !== undefined && deadline - Date.now() < SLICE_TIMEOUT_MS) {
      st.warnings.push(`full-page slices stopped after ${parts.length}: under ${SLICE_TIMEOUT_MS / 1000} s of the run is left`);
      break;
    }
    const rel = `screenshots/${st.input.key}-part${n}.png`;
    try {
      if (!(await take(n, join(st.input.runDir, rel)))) break;
    } catch (e) {
      st.warnings.push(`full-page slice failed: ${firstLineOf(e)}`);
      break;
    }
    parts.push(rel);
  }
  return parts;
}

/**
 * The slices of the page from the top, as high as the width of the pass asks, and relative to the run folder. No slice is
 * empty: a short page gives fewer. A slice that fails ends the list with a warning; the ones before it stay. `doc` is what
 * is pictured of a page `pageHeight` px high. They are cut out of the full picture at `full`; one that cannot be cut, which
 * no browser of today writes, has the page pictured again for each.
 */
export async function takeSlices(st: PagePassState, doc: { width: number; height: number }, pageHeight: number, full: string): Promise<Slices> {
  const sliceHeight = sliceHeightOf(st);
  const picture = await readFile(full).then(openPicture).catch(() => undefined);
  const whole = picture?.width === doc.width && picture.height === doc.height ? picture : undefined;
  const parts = await slices(st, async (n, path) => {
    const y = (n - 1) * sliceHeight;
    if (y >= doc.height) return false;
    if (whole !== undefined) {
      await writeFile(path, await whole.cut(y, Math.min(sliceHeight, doc.height - y)));
      return true;
    }
    await st.page.screenshot({
      path,
      fullPage: true,
      scale: 'css',
      clip: { x: 0, y, width: doc.width, height: Math.min(sliceHeight, doc.height - y) },
      timeout: SLICE_TIMEOUT_MS,
      ...hiddenIn(st),
    });
    return true;
  });
  return withEnd(parts, Math.min(parts.length * sliceHeight, doc.height), pageHeight);
}

/** The slices of a box that scrolls inside the page: the window as it stands, one height of the box apart, and back to the top. */
export async function takeScrollerSlices(st: PagePassState, box: NonNullable<Scroller>): Promise<Slices> {
  // how far down the box the pictures taken so far reach, and how high the box's content is
  let reached = 0;
  let of = 0;
  const parts = await slices(st, async (n, path) => {
    const [top, height, shown] = await bounded(
      box.evaluate((node, step) => {
        node.scrollTo({ top: step * node.clientHeight, behavior: 'instant' });
        return [step * node.clientHeight, node.scrollHeight, node.clientHeight];
      }, n - 1),
      st.readMs,
    ) as [number, number, number];
    if (top >= height) return false;
    await wait(SCROLL_STEP_MS);
    await st.page.screenshot({ path, scale: 'css', timeout: SLICE_TIMEOUT_MS, ...hiddenIn(st) });
    [reached, of] = [Math.min(top + shown, height), height];
    return true;
  });
  await backToTop(st, box);
  return withEnd(parts, reached, of);
}
