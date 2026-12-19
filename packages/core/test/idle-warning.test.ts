import { describe, expect, it } from 'vitest';
import { idleWarning } from '../src/timeouts';

describe('idleWarning', () => {
  it.each([
    [10_000, '10'],
    [5000, '5'],
    [1500, '1.5'],
    [300, '0.3'],
    [1234, '1.2'],
  ])('writes %i ms as %s s, with at most one decimal', (ms, seconds) => {
    expect(idleWarning('http://x/a', ms)).toBe(`http://x/a was still loading after ${seconds} s; it was measured while busy`);
  });
});
