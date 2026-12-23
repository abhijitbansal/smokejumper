import { join } from 'node:path';
import { bounded, ReadTimeout, stall, type PagePassState } from './page-pass-state';

/** The scroll before the full-page picture: screens down at most, the wait after each, and the longest it takes in all. */
const SCROLL_MAX_STEPS = 15;
const SCROLL_STEP_MS = 100;
const SCROLL_TIMEOUT_MS = 3000;

/** The slices of a long page (the first screens of it, at a size a model can read). */
const SLICE_COUNT = 3;
const NARROW_WIDTH = 768;
const NARROW_SLICE_HEIGHT = 1200;
const WIDE_SLICE_HEIGHT = 1400;
const SLICE_TIMEOUT_MS = 15_000;

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * Scrolls down screen by screen so that lazy pictures and content that appears on scroll are there for the full-page
 * picture, waits for the pictures it passed, and goes back to the top. The caps are Node's: a page that grows as it is
 * scrolled has no end. Each read is bounded, and a page that stops answering is closed, as by any other read.
 */
export async function scrollThrough(st: PagePassState): Promise<void> {
  const until = Date.now() + SCROLL_TIMEOUT_MS;
  try {
    let reached = 0;
    for (let step = 1; step <= SCROLL_MAX_STEPS && Date.now() < until; step++) {
      await bounded(st.page.evaluate((n) => window.scrollTo({ top: n * window.innerHeight, left: 0, behavior: 'instant' }), step), st.readMs);
      await wait(SCROLL_STEP_MS);
      const at = await bounded(
        st.page.evaluate(() => [window.scrollY + window.innerHeight, document.documentElement.scrollHeight]),
        st.readMs,
      );
      reached = Number(at[0]);
      if (!(reached < Number(at[1]))) break;
    }
    while (Date.now() < until && (await pendingPictures(st, reached)) > 0) await wait(SCROLL_STEP_MS);
    await bounded(st.page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' })), st.readMs);
  } catch (e) {
    if (e instanceof ReadTimeout) await stall(st, 'the scroll before the full-page picture');
    else if (!st.stalled) st.warnings.push(`scroll before the full-page picture failed: ${(e as Error).message.split('\n')[0]}`);
  }
}

/** The pictures of the page that are drawn above `reached` and have not finished loading. */
async function pendingPictures(st: PagePassState, reached: number): Promise<number> {
  const found = await bounded(
    st.page.evaluate(
      (bottom) => [Array.from(document.images).filter((i) => !i.complete && i.getClientRects().length > 0 && i.getBoundingClientRect().top + window.scrollY < bottom).length],
      reached,
    ),
    st.readMs,
  );
  return Number(found[0]);
}

/**
 * The first slices of the page from the top, as high as the width of the pass asks, and relative to the run folder. No
 * slice is empty: a short page gives fewer. A slice that fails ends the list with a warning; the ones before it stay.
 */
export async function takeSlices(st: PagePassState, doc: { width: number; height: number }): Promise<string[]> {
  const { input } = st;
  const sliceHeight = input.width < NARROW_WIDTH ? NARROW_SLICE_HEIGHT : WIDE_SLICE_HEIGHT;
  const parts: string[] = [];
  for (let n = 1; n <= SLICE_COUNT; n++) {
    const y = (n - 1) * sliceHeight;
    if (y >= doc.height) break;
    const rel = `screenshots/${input.key}-part${n}.png`;
    try {
      await st.page.screenshot({
        path: join(input.runDir, rel),
        fullPage: true,
        scale: 'css',
        clip: { x: 0, y, width: doc.width, height: Math.min(sliceHeight, doc.height - y) },
        timeout: SLICE_TIMEOUT_MS,
      });
    } catch (e) {
      st.warnings.push(`full-page slice failed: ${(e as Error).message.split('\n')[0]}`);
      break;
    }
    parts.push(rel);
  }
  return parts;
}
