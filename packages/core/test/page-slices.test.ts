import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scrollThrough } from '../src/page-slices';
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
});
