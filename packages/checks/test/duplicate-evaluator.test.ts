import { describe, expect, it } from 'vitest';
import { findDuplicateRequests, type DuplicateLogEntry } from '../src/duplicate-requests';

const entry = (t: number, over: Partial<DuplicateLogEntry> = {}): DuplicateLogEntry => ({
  t,
  method: 'GET',
  url: 'http://x.test/api/cart',
  bodyHash: '',
  phase: 'load',
  headers: {},
  ...over,
});
const opts = { windowMs: 1000, allow: [] };

describe('findDuplicateRequests', () => {
  it('flags two requests within the window', () => {
    const groups = findDuplicateRequests([entry(0), entry(400)], opts);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ method: 'GET', url: 'http://x.test/api/cart', count: 2 });
  });

  it('ignores two requests 1500 ms apart', () => {
    expect(findDuplicateRequests([entry(0), entry(1500)], opts)).toEqual([]);
  });

  it('ignores polling every 300 ms', () => {
    expect(findDuplicateRequests([0, 300, 600, 900, 1200].map((t) => entry(t)), opts)).toEqual([]);
  });

  it('ignores jittered polling within 20 percent of the median', () => {
    expect(findDuplicateRequests([0, 300, 630, 910, 1200].map((t) => entry(t)), opts)).toEqual([]);
  });

  it('still flags a group whose intervals are not regular', () => {
    expect(findDuplicateRequests([0, 100, 700, 2000].map((t) => entry(t)), opts)).toHaveLength(1);
  });

  it('does not treat fast repeats as polling (median under 200 ms)', () => {
    expect(findDuplicateRequests([0, 100, 200, 300].map((t) => entry(t)), opts)).toHaveLength(1);
  });

  it('ignores prefetches by header', () => {
    for (const headers of <Array<Record<string, string>>>[{ purpose: 'prefetch' }, { 'sec-purpose': 'prefetch;prerender' }, { 'next-router-prefetch': '1' }]) {
      expect(findDuplicateRequests([entry(0, { headers }), entry(50, { headers })], opts)).toEqual([]);
    }
  });

  it('ignores a retry after a 5xx or a network failure', () => {
    expect(findDuplicateRequests([entry(0, { status: 503 }), entry(200, { status: 200 })], opts)).toEqual([]);
    expect(findDuplicateRequests([entry(0, { failed: true }), entry(200)], opts)).toEqual([]);
    expect(findDuplicateRequests([entry(0, { status: 404 }), entry(200)], opts)).toHaveLength(1);
  });

  it('groups by method, full URL, body hash and phase', () => {
    expect(findDuplicateRequests([entry(0), entry(10, { method: 'POST' })], opts)).toEqual([]);
    expect(findDuplicateRequests([entry(0), entry(10, { url: 'http://x.test/api/cart?a=1' })], opts)).toEqual([]);
    expect(findDuplicateRequests([entry(0, { bodyHash: 'a' }), entry(10, { bodyHash: 'b' })], opts)).toEqual([]);
    expect(findDuplicateRequests([entry(0), entry(10, { phase: 'flow:x:0' })], opts)).toEqual([]);
  });

  it('keeps an allowed group, marked with the matching suppression', () => {
    const allow = [{ pattern: 'GET /api/cart', reason: 'known' }];
    const groups = findDuplicateRequests([entry(0), entry(50)], { windowMs: 1000, allow });
    expect(groups).toHaveLength(1);
    expect(groups[0]!.suppressedBy).toEqual(allow[0]);
  });

  it('reports one group per distinct request', () => {
    const groups = findDuplicateRequests(
      [entry(0), entry(10), entry(5, { url: 'http://x.test/api/other' }), entry(20, { url: 'http://x.test/api/other' })],
      opts,
    );
    expect(groups.map((g) => g.url).sort()).toEqual(['http://x.test/api/cart', 'http://x.test/api/other']);
  });
});
