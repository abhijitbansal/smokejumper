/**
 * The pages of frames that the scroll before the pictures asked for and that are not drawn yet: a frame that loads only when
 * it comes into view was pictured as an empty box. Pictures (`img`) are waited for by the scroll itself.
 */
import type { Page, Request } from 'playwright';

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

/** Every frame of the page has fired its `load`, or the time until `until` is up; a frame that was removed counts as done. */
async function framesLoaded(page: Page, until: number): Promise<void> {
  const loads = page
    .frames()
    .filter((frame) => frame !== page.mainFrame())
    .map((frame) => frame.waitForLoadState('load', { timeout: Math.max(1, until - Date.now()) }).catch(() => undefined));
  await Promise.all(loads);
}

/**
 * Notes, from now on, the frame pages that are asked for and not yet answered. `drawn` waits for them and for every frame's
 * load, within `FRAME_TIMEOUT_MS` in all; `stop` ends the watch.
 */
export function watchFrames(page: Page): { drawn: () => Promise<void>; stop: () => void } {
  const asked = new Set<Request>();
  const start = (request: Request): void => void (isFramePage(page, request) && asked.add(request));
  const end = (request: Request): void => void asked.delete(request);
  page.on('request', start).on('requestfinished', end).on('requestfailed', end);
  return {
    drawn: async () => {
      const until = Date.now() + FRAME_TIMEOUT_MS;
      const hadOne = asked.size > 0;
      while (asked.size > 0 && Date.now() < until) await wait(POLL_MS);
      await framesLoaded(page, until);
      // one more step for a frame that has just loaded to be painted
      if (hadOne) await wait(POLL_MS);
    },
    stop: () => void page.off('request', start).off('requestfinished', end).off('requestfailed', end),
  };
}
