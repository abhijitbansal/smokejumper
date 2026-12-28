import { fc, test } from '@fast-check/vitest';
import { describe, expect } from 'vitest';
import { findDuplicateRequests, sentTimes, type DuplicateLogEntry } from '../src/duplicate-requests';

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

  // No pattern of the other calls, and no missing answer, may hide two calls made at the same moment. A busy page can send a late
  // poll and the next one 49 ms apart (measured, D636), so further apart than this the other calls may show a schedule.
  const call = fc.record({ t: fc.integer({ min: 0, max: 6000 }), heardOnly: fc.boolean() });
  const pairAmong = (others: Array<{ t: number; heardOnly: boolean }>, at: number, gap: number, first: boolean, second: boolean): DuplicateLogEntry[] =>
    [...others, { t: at, heardOnly: first }, { t: at + gap, heardOnly: second }].map(({ t, heardOnly }) => ({ ...entry(t), heardOnly }));

  test.prop([fc.array(call, { maxLength: 8 }), fc.integer({ min: 0, max: 6000 }), fc.integer({ min: 0, max: 9 }), fc.boolean(), fc.boolean()], { numRuns: 1000 })(
    'always flags two identical requests less than 10 ms apart, whatever else the page called',
    (others, at, gap, first, second) => {
      expect(findDuplicateRequests(pairAmong(others, at, gap, first, second), opts)).toHaveLength(1);
    },
  );

  test.prop([fc.array(call, { maxLength: 2 }), fc.integer({ min: 0, max: 6000 }), fc.integer({ min: 0, max: 99 }), fc.boolean(), fc.boolean()], { numRuns: 1000 })(
    'always flags two identical requests less than 100 ms apart when four calls or fewer show no schedule',
    (others, at, gap, first, second) => {
      expect(findDuplicateRequests(pairAmong(others, at, gap, first, second), opts)).toHaveLength(1);
    },
  );

  // D385: GitHub's runners heard a poll late and unevenly, and reported it. Every request here was sent on the schedule and was answered, so the browser
  // timed each one: however late this process heard of each (0 to 5 s, a different lateness for each), the sent times decide, and they are even.
  const answeredPoll = fc
    .record({
      interval: fc.integer({ min: 200, max: 3000 }),
      start: fc.integer({ min: 0, max: 100_000 }),
      late: fc.array(fc.integer({ min: 0, max: 5000 }), { minLength: 3, maxLength: 12 }),
    })
    .map(({ interval, start, late }) =>
      late.map((lateness, i): DuplicateLogEntry & { sentAt: number } => {
        const sentAt = start + i * interval;
        return { ...entry(sentAt + lateness), sentAt, status: 200 };
      }),
    );

  test.prop([answeredPoll], { numRuns: 1000 })('never flags an even poll of which every request was answered, whatever the lateness of each one heard', (log) => {
    expect(findDuplicateRequests(sentTimes(log), opts)).toEqual([]);
  });

  test.prop([fc.integer({ min: 0, max: 100_000 }), fc.integer({ min: 1001, max: 60_000 })], { numRuns: 300 })(
    'never flags exactly two identical requests that are further apart than the window',
    (start, gap) => {
      expect(findDuplicateRequests([entry(start), entry(start + gap)], opts)).toEqual([]);
    },
  );

  // One second call must not hide in a poll by being read as a poll with a slightly shorter interval. Late in a turn it cannot
  // be told from the next call, sent early by a timer that is not exact, so the property stops at 60 percent of the turn.
  test.prop([fc.integer({ min: 200, max: 2000 }), fc.integer({ min: 5, max: 20 }), fc.nat(), fc.double({ min: 0, max: 0.6, noNaN: true })], { numRuns: 1000 })(
    'always flags a second call in one turn of an even poll',
    (interval, polls, pick, share) => {
      const times = Array.from({ length: polls }, (_, i) => i * interval);
      const second = (pick % polls) * interval + Math.floor(share * interval);
      expect(findDuplicateRequests([...times, second].map(entry), { ...opts, windowMs: interval })).toHaveLength(1);
    },
  );
});
