// A step has one time limit to become ready for its press: the wait for an enabled element and the wait for the pointer
// share it, so a step is not given the limit once for each.
import type { Locator } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readyForPress } from '../src/flow-ready';

/** An element that is enabled from `enabledAfterMs` on; `limits` holds the time each hover was given. */
function fakeElement(enabledAfterMs: number): { el: Locator; limits: number[] } {
  const start = Date.now();
  const limits: number[] = [];
  const el = {
    isEnabled: async () => Date.now() - start >= enabledAfterMs,
    hover: async ({ timeout }: { timeout: number }) => void limits.push(timeout),
  };
  return { el: el as unknown as Locator, limits };
}

describe('the wait for an element to take a press', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('leaves the pointer only what the wait for an enabled element did not use', async () => {
    const { el, limits } = fakeElement(600);
    const ready = readyForPress(el, 2000);
    await vi.advanceTimersByTimeAsync(600);
    await ready;
    expect(limits).toEqual([1400, 1400]);
  });

  it('gives up on an element that stays disabled inside the limit, and points at nothing', async () => {
    const { el, limits } = fakeElement(Number.POSITIVE_INFINITY);
    const failed = expect(readyForPress(el, 2000)).rejects.toThrow('Timeout 2000ms exceeded: the element stayed disabled, so it was not pressed');
    await vi.advanceTimersByTimeAsync(2000);
    await failed;
    expect(limits).toEqual([]);
  });
});
