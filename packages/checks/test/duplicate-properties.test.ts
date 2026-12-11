import { fc, test } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import { findDuplicateRequests, type DuplicateLogEntry } from '../src/duplicate-requests';

const entry = (t: number): DuplicateLogEntry => ({ t, method: 'GET', url: 'http://x.test/api/poll', bodyHash: '', phase: 'load', headers: {} });
const opts = { windowMs: 1000, allow: [] };

describe('findDuplicateRequests properties', () => {
  // Gaps within +-8% of a base gap are always within 20% of their median (1.08 / 0.92 < 1.2 after rounding),
  // which is the evaluator's definition of polling. The median must be at least 200 ms.
  const polling = fc
    .tuple(fc.integer({ min: 220, max: 3000 }), fc.array(fc.double({ min: -0.08, max: 0.08, noNaN: true }), { minLength: 2, maxLength: 12 }))
    .map(([base, jitters]) => {
      let t = 0;
      return [0, ...jitters.map((j) => (t += Math.round(base * (1 + j))))];
    });

  test.prop([polling], { numRuns: 300 })('never flags requests polled at a roughly fixed interval of 200 ms or more', (times) => {
    expect(findDuplicateRequests(times.map(entry), opts)).toEqual([]);
  });

  test.prop([fc.integer({ min: 0, max: 100_000 }), fc.integer({ min: 0, max: 1000 })], { numRuns: 300 })(
    'always flags exactly two identical requests that are within the window',
    (start, gap) => {
      const groups = findDuplicateRequests([entry(start), entry(start + gap)], opts);
      expect(groups).toHaveLength(1);
      expect(groups[0]!.count).toBe(2);
    },
  );

  test.prop([fc.integer({ min: 0, max: 100_000 }), fc.integer({ min: 1001, max: 60_000 })], { numRuns: 300 })(
    'never flags exactly two identical requests that are further apart than the window',
    (start, gap) => {
      expect(findDuplicateRequests([entry(start), entry(start + gap)], opts)).toEqual([]);
    },
  );
});
