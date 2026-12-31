/**
 * A scan that a slow machine takes a minute for, on a fake clock. How long a check may take is the page pass's to say: it asks
 * whether the page still answers (page-pass-stall.browser.test.ts in packages/core). The scan itself runs in a11y.browser.test.ts.
 */
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { a11y } from '../src/a11y';

const SCAN_MS = 60_000;
const violation = { id: 'image-alt', impact: 'critical', help: 'Images must have alternative text', helpUrl: 'https://example.test/image-alt', nodes: [{ selector: '#hero', html: '<img id="hero">', suppressedIdx: -1 }] };

describe('a11y, a scan on a slow machine', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('reports what the scan found when it takes a minute', async () => {
    let asked = 0;
    // the first answer is that axe is in the page, the second is the scan
    const evaluate = async () => (++asked === 1 ? undefined : new Promise((resolve) => setTimeout(() => resolve([violation]), SCAN_MS)));
    const session = a11y.create({ suppressions: [] } as unknown as CheckContext);
    const outcome = session.collect({ evaluate } as unknown as Page).then(
      () => 'finished',
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(SCAN_MS);
    expect(await outcome).toBe('finished');
    expect((await session.evaluate()).map((f) => f.target)).toEqual(['image-alt #hero']);
  });
});
