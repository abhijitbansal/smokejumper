import { fc, test } from '@fast-check/vitest';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { ActionCache, Budget, cacheKey, type CacheEntry, type Reservation } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

describe('Budget properties', () => {
  // Estimates are multiples of 0.25, so every sum is exact in floating point.
  const op = fc.oneof(
    fc.record({ kind: fc.constant('reserve' as const), quarters: fc.integer({ min: 0, max: 12 }) }),
    fc.record({ kind: fc.constant('settle' as const), pick: fc.nat(20) }),
    fc.record({ kind: fc.constant('release' as const), pick: fc.nat(20) }),
  );

  test.prop([fc.integer({ min: 0, max: 40 }), fc.array(op, { maxLength: 60 })], { numRuns: 300 })(
    'spent plus reserved never exceeds the maximum when each call costs exactly its estimate',
    (maxQuarters, ops) => {
      const max = maxQuarters / 4;
      const budget = new Budget({ maxUsd: max, deadline: Number.POSITIVE_INFINITY });
      const open: Array<{ r: Reservation; usd: number }> = [];
      for (const o of ops) {
        if (o.kind === 'reserve') {
          const usd = o.quarters / 4;
          const r = budget.reserve(usd);
          if (r) open.push({ r, usd });
        } else if (open.length > 0) {
          const [{ r, usd }] = open.splice(o.pick % open.length, 1) as [{ r: Reservation; usd: number }];
          if (o.kind === 'settle') r.settle(usd);
          else r.release();
        }
        expect(budget.spentUsd + budget.reservedUsd).toBeLessThanOrEqual(max);
        expect(budget.reservedUsd).toBe(open.reduce((sum, x) => sum + x.usd, 0));
      }
    },
  );
});

describe('ActionCache properties', () => {
  const text = fc.string({ minLength: 1, maxLength: 20 });
  const stepEntry = (flowId: string, stepIndex: number, stepText: string, actionName: string, route: string): CacheEntry => ({
    key: cacheKey(route, flowId, stepIndex, stepText),
    flowId,
    stepIndex,
    stepText,
    kind: 'step',
    actions: [{ kind: 'click', target: { role: 'button', name: actionName } }],
    resolvedBy: 'rules',
    updatedAt: '2026-12-03T10:00:00.000Z',
  });
  const entries = fc.uniqueArray(
    fc.tuple(fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,8}$/), fc.nat(9), text, text),
    { minLength: 1, maxLength: 6, selector: ([flow, i, step]) => `${flow}\u0000${i}\u0000${step}` },
  );

  test.prop([fc.stringMatching(/^\/[a-z0-9/]{0,12}$/), entries], { numRuns: 40 })(
    'saving and loading returns every entry unchanged, and a second save writes nothing',
    async (route, tuples) => {
      const dir = join(await makeTempDir('sj-prop-'), 'cache');
      const cache = await ActionCache.load(dir, 'spec', route);
      const written = tuples.map(([flow, i, step, name]) => stepEntry(flow, i, step, name, route));
      for (const e of written) cache.set(e);
      expect(await cache.save()).toBe(true);
      const loaded = await ActionCache.load(dir, 'spec', route);
      expect(loaded.warnings).toEqual([]);
      for (const e of written) expect(loaded.get(e.key)).toEqual(e);
      expect(await loaded.save()).toBe(false);
      expect(await cache.save()).toBe(false);
    },
  );
});
