import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scrollThrough, takeSlices } from '../src/page-slices';
import type { PagePassState } from '../src/page-pass-state';

/**
 * A page whose reads answer at once, but for the second one, which never does: the seam is `page.evaluate`, and the time is
 * faked, so the 3 s of the scroll pass without a wait.
 */
function hangingPage(): { st: PagePassState; calls: () => number; closed: () => boolean } {
  let calls = 0;
  let closed = false;
  const page = {
    evaluate: () => (++calls === 2 ? new Promise<never>(() => undefined) : Promise.resolve([0, 0])),
    close: async () => void (closed = true),
    // the scroll watches the requests for pages of frames while it runs
    on: () => page,
    off: () => page,
    mainFrame: () => null,
    frames: () => [],
  };
  const st = { page, readMs: 60_000, warnings: [], stalled: false } as unknown as PagePassState;
  return { st, calls: () => calls, closed: () => closed };
}

describe('scrollThrough, the scroll before the full-page picture', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('waits for a read no longer than what is left of its 3 s, goes back to the top and leaves the page open', async () => {
    const { st, calls, closed } = hangingPage();
    let ended = false;
    void scrollThrough(st).then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(2999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe(true);
    // the scroll, the read that hung, and the way back
    expect(calls()).toBe(3);
    expect(closed()).toBe(false);
    expect(st.warnings).toEqual([]);
  });

  it('still waits for the frames of the scrolled part when a read used up the 3 s', async () => {
    const { st } = hangingPage();
    const main = { parentFrame: () => null };
    let waited = 0;
    const element = { evaluate: async () => true };
    const frame = { parentFrame: () => main, frameElement: async () => element, waitForLoadState: async () => void (waited += 1) };
    Object.assign(st.page, { mainFrame: () => main, frames: () => [main, frame] });

    const done = scrollThrough(st);
    await vi.advanceTimersByTimeAsync(10_000);
    await done;

    expect(waited).toBe(1);
  });
});

describe('the slices and the time the run has left', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** Each picture takes `ms` of the faked time. */
  function slowPage(ms: number, msLeft: number): PagePassState {
    const page = { screenshot: async () => void vi.advanceTimersByTime(ms) };
    const input = { width: 1440, key: 'test@1440', runDir: '/run', perf: { deadline: Date.now() + msLeft } };
    return { page, input, warnings: [] } as unknown as PagePassState;
  }

  it('starts no slice with less than the 15 s one may take, says so and says where the slices end', async () => {
    const st = slowPage(8000, 30_000);

    const taken = await takeSlices(st, { width: 1440, height: 6000 }, 6000, '/run/no-picture.png');

    expect(taken).toEqual({ parts: ['screenshots/test@1440-part1.png', 'screenshots/test@1440-part2.png'], end: { at: 2800, of: 6000 } });
    expect(st.warnings).toEqual(['full-page slices stopped after 2: under 15 s of the run is left']);
  });

  it('takes every slice with time to spare', async () => {
    const st = slowPage(8000, 600_000);

    expect((await takeSlices(st, { width: 1440, height: 6000 }, 6000, '/run/no-picture.png')).parts).toHaveLength(5);
    expect(st.warnings).toEqual([]);
  });
});
