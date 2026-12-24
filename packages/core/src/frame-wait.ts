/**
 * The pages of frames that the scroll before the pictures asked for and that are not drawn yet: a frame that loads only when
 * it comes into view was pictured as an empty box. Only frames the caller picks are waited for: one that is hidden or far
 * down is never asked for, and waiting for it was time lost. Pictures (`img`) are waited for by the scroll itself.
 */
import type { Frame, Page, Request } from 'playwright';

/** The longest the pictures wait, after the scroll, for the frames: a frame that does not answer is pictured as it is. */
const FRAME_TIMEOUT_MS = 3000;
const POLL_MS = 100;

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Whether `request` asks for the page of a frame inside the page. */
function isFramePage(page: Page, request: Request): boolean {
  if (!request.isNavigationRequest()) return false;
  try {
    return request.frame() !== page.mainFrame();
  } catch {
    // a navigation that has no frame yet is a new window, not a frame of this page
    return false;
  }
}

/** `work`, or false when it fails or is not done by `until`. */
async function by(until: number, work: Promise<boolean>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((done) => (timer = setTimeout(() => done(false), Math.max(1, until - Date.now()))));
  try {
    return await Promise.race([work.catch(() => false), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The frames of the page itself that `wanted` says are to be drawn: a frame inside one of them loads before it does. */
async function wantedFrames(page: Page, until: number, wanted: (frame: Frame) => Promise<boolean>): Promise<Frame[]> {
  const inside = page.frames().filter((frame) => frame.parentFrame() === page.mainFrame());
  const kept = await Promise.all(inside.map((frame) => by(until, wanted(frame))));
  return inside.filter((_frame, i) => kept[i]);
}

/** Whether `request` is for the page of one of `frames`, or of a frame inside one. */
function isFor(frames: readonly Frame[], request: Request): boolean {
  for (let frame: Frame | null = request.frame(); frame !== null; frame = frame.parentFrame()) if (frames.includes(frame)) return true;
  return false;
}

/**
 * Notes, from now on, the frame pages that are asked for and not yet answered. `drawn` waits for those of the frames
 * `wanted` picks, and for their load, within `FRAME_TIMEOUT_MS` in all; `stop` ends the watch.
 */
export function watchFrames(page: Page): { drawn: (wanted: (frame: Frame) => Promise<boolean>) => Promise<void>; stop: () => void } {
  const asked = new Set<Request>();
  const start = (request: Request): void => void (isFramePage(page, request) && asked.add(request));
  const end = (request: Request): void => void asked.delete(request);
  page.on('request', start).on('requestfinished', end).on('requestfailed', end);
  return {
    drawn: async (wanted) => {
      const until = Date.now() + FRAME_TIMEOUT_MS;
      const frames = await wantedFrames(page, until, wanted);
      const pending = (): boolean => [...asked].some((request) => isFor(frames, request));
      const hadOne = pending();
      while (pending() && Date.now() < until) await wait(POLL_MS);
      await Promise.all(frames.map((frame) => frame.waitForLoadState('load', { timeout: Math.max(1, until - Date.now()) }).catch(() => undefined)));
      // one more step for a frame that has just loaded to be painted
      if (hadOne) await wait(POLL_MS);
    },
    stop: () => void page.off('request', start).off('requestfinished', end).off('requestfailed', end),
  };
}
