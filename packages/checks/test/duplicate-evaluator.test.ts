import { describe, expect, it } from 'vitest';
import { findDuplicateRequests, sentTimes, type DuplicateLogEntry } from '../src/duplicate-requests';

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

describe('sentTimes', () => {
  const heard = (t: number, sentAt?: number) => ({ ...entry(t), ...(sentAt === undefined ? {} : { sentAt }) });
  const times = (log: DuplicateLogEntry[]) => log.map((e) => e.t);

  it('puts the time the browser sent a request in place of the time it was heard', () => {
    // sent every 300 ms, heard in bunches
    const log = [heard(5, 0), heard(610, 300), heard(620, 600), heard(1210, 900)];
    expect(times(sentTimes(log))).toEqual([0, 300, 600, 900]);
    expect(findDuplicateRequests(sentTimes(log), opts)).toEqual([]);
    // control: the times it was heard at are a duplicate
    expect(findDuplicateRequests(log, opts)).toHaveLength(1);
  });

  it('still finds two requests that were sent together and heard far apart', () => {
    const log = [heard(0, 0), heard(1500, 4)];
    expect(findDuplicateRequests(sentTimes(log), opts)).toMatchObject([{ count: 2, times: [0, 4] }]);
  });

  it('takes the time it was heard when that is earlier: a run that holds a request starts it on the network late', () => {
    // two calls at once in a signed-in run: one released at once, the other 1200 ms later
    const log = [heard(0, 10), heard(4, 1210)];
    expect(findDuplicateRequests(sentTimes(log), opts)).toMatchObject([{ count: 2, times: [0, 4] }]);
  });

  it('two hanging requests keep the times they were heard at and are still a duplicate', () => {
    const log = [heard(0), heard(3)];
    expect(times(sentTimes(log))).toEqual([0, 3]);
    expect(findDuplicateRequests(sentTimes(log), opts)).toHaveLength(1);
  });

  it('a last poll with no answer that was heard late does not make a poll irregular, and one heard early does', () => {
    const polled = [heard(0, 0), heard(300, 300), heard(600, 600)];
    expect(findDuplicateRequests(sentTimes([...polled, heard(1150)]), opts)).toEqual([]);
    expect(findDuplicateRequests(sentTimes([...polled, heard(650)]), opts)).toHaveLength(1);
  });

  it('a poll with no answer in the middle, heard late, does not make the poll after it irregular', () => {
    expect(findDuplicateRequests(sentTimes([heard(0, 0), heard(300, 300), heard(600, 600), heard(1100), heard(1200, 1200)]), opts)).toEqual([]);
  });

  it('a request held for 6 s does not hide a pair elsewhere on the page', () => {
    const other = { ...heard(20, 6100), url: 'http://x.test/api/other' };
    expect(findDuplicateRequests(sentTimes([heard(0, 10), heard(4, 1210), other]), opts)).toMatchObject([{ count: 2, times: [0, 4] }]);
  });

  it.each([
    ['none answered', [heard(0), heard(600), heard(605)]],
    ['two answered are no schedule yet, and the third is late', [heard(0, 0), heard(500, 500), heard(1450)]],
    ['none answered, 100 ms apart', [heard(0), heard(500), heard(600)]],
    ['the second not answered', [heard(0, 0), heard(500), heard(600, 600)]],
    ['a pair after a pair, the second not answered', [heard(0, 0), heard(300, 300), heard(1500), heard(1800)]],
  ])('three or four calls that are no poll are reported: %s', (_name, log) => {
    expect(findDuplicateRequests(sentTimes(log), opts)).toHaveLength(1);
  });

  it('a poll with no answer may be heard one interval late, and not a millisecond more', () => {
    const polled = [heard(0, 0), heard(300, 300), heard(600, 600)];
    expect(findDuplicateRequests(sentTimes([...polled, heard(1200)]), opts)).toEqual([]);
    expect(findDuplicateRequests(sentTimes([...polled, heard(1201)]), opts)).toHaveLength(1);
  });

  it('a poll slower than one a second may be heard 1 s late, and not a millisecond more', () => {
    const polled = [heard(0, 0), heard(3000, 3000), heard(6000, 6000)];
    expect(findDuplicateRequests(sentTimes([...polled, heard(10_000), heard(12_000, 12_000)]), opts)).toEqual([]);
    expect(findDuplicateRequests(sentTimes([...polled, heard(10_001), heard(10_901)]), opts)).toHaveLength(1);
  });

  it('two close pairs are no poll when the second pair has no answer: 4.4 s is more than a busy computer explains', () => {
    const pairs = [heard(0, 0), heard(300, 300), heard(5000), heard(5300)];
    expect(findDuplicateRequests(sentTimes(pairs), opts)).toHaveLength(1);
  });
});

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

  // measured in Chromium: `setInterval` of 300 ms on a page whose own thread is busy for 80, 120, 200 and 250 ms now and then
  it.each([
    ['80 ms', [0, 299, 599, 898, 1259, 1500, 1799]],
    ['120 ms', [0, 297, 598, 928, 1296, 1496, 1798]],
    ['200 ms, once', [0, 293, 743, 892, 1193, 1493, 1794]],
    ['250 ms', [0, 298, 847, 896, 1201, 1746, 1796]],
    // the same page, its work started 60, 160, 20 and 100 ms after the poll: the late calls move the median gap off the interval
    ['200 ms, 60 ms after the poll', [0, 332, 702, 1072, 1200, 1500, 1812]],
    ['200 ms, 160 ms after the poll', [0, 432, 601, 900, 1200, 1542, 1912]],
    ['250 ms, 20 ms after the poll', [0, 340, 710, 1080, 1200, 1499, 1820]],
    ['250 ms, 100 ms after the poll', [0, 422, 792, 899, 1199, 1531, 1901]],
  ])('ignores a poll that a busy page sends late, when the next one is back on the schedule: busy for %s', (_busy, times) => {
    expect(findDuplicateRequests(times.map((t) => entry(t)), opts)).toEqual([]);
  });

  it.each([
    ['a second call at the start of a poll', [0, 10, 300, 600, 900, 1200, 1500]],
    ['a second call a little before the poll began', [0, 50, 350, 650, 950, 1250]],
    ['a second call in the middle of a poll', [0, 300, 600, 750, 900, 1200, 1500]],
    ['two polls of one address, 200 ms apart', [0, 200, 600, 800, 1200, 1400, 1800]],
    ['too few calls to show a schedule', [0, 300, 700, 900]],
    ['most calls off the schedule', [0, 300, 750, 1080, 1400, 1650, 1800]],
    ['two polls of one address, 200 ms apart, half of the calls on one schedule', [0, 200, 600, 800, 1200, 1400, 1800, 2000]],
    ['a second call right after a late poll', [0, 300, 700, 710, 900, 1200, 1500, 1800]],
  ])('still flags %s', (_what, times) => {
    expect(findDuplicateRequests(times.map((t) => entry(t)), opts)).toHaveLength(1);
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

  describe('boundaries', () => {
    const at = (times: number[], over: Partial<DuplicateLogEntry> = {}) => times.map((t) => entry(t, over));

    it('three requests at a fixed interval of exactly 200 ms are polling, 199 ms are not', () => {
      expect(findDuplicateRequests(at([0, 200, 400]), opts)).toEqual([]);
      expect(findDuplicateRequests(at([0, 199, 398]), opts)).toHaveLength(1);
    });

    it('two requests are never polling, however regular', () => {
      expect(findDuplicateRequests(at([0, 300]), opts)).toHaveLength(1);
    });

    it('a gap exactly 20 percent from the median is still polling, one millisecond more is not', () => {
      // gaps 300, 300, 360: median 300, 360 is +20%
      expect(findDuplicateRequests(at([0, 300, 600, 960]), opts)).toEqual([]);
      expect(findDuplicateRequests(at([0, 300, 600, 961]), opts)).toHaveLength(1);
      // gaps 240, 300, 300: 240 is -20%
      expect(findDuplicateRequests(at([0, 240, 540, 840]), opts)).toEqual([]);
      expect(findDuplicateRequests(at([0, 239, 539, 839]), opts)).toHaveLength(1);
    });

    it('uses the mean of the two middle gaps as the median for an even number of gaps', () => {
      // gaps 250, 250, 350, 350: median 300, all within 20%? 250 is -16.7%, 350 is +16.7% => polling
      expect(findDuplicateRequests(at([0, 250, 500, 850, 1200]), opts)).toEqual([]);
    });

    it('sorts an out-of-order log before looking at gaps', () => {
      expect(findDuplicateRequests(at([5000, 0, 200, 400, 600]), opts)).toHaveLength(1);
    });

    it('a 5xx status of 500 or more makes the next request a retry, 499 does not', () => {
      expect(findDuplicateRequests([entry(0, { status: 500 }), entry(100)], opts)).toEqual([]);
      expect(findDuplicateRequests([entry(0, { status: 499 }), entry(100)], opts)).toHaveLength(1);
      expect(findDuplicateRequests([entry(0, { failed: false }), entry(100)], opts)).toHaveLength(1);
    });

    it('a retry is dropped but a third request after two close ones is still counted', () => {
      const groups = findDuplicateRequests([entry(0), entry(100), entry(5000, { status: 200 })], opts);
      expect(groups).toHaveLength(1);
      expect(groups[0]!.count).toBe(3);
    });

    it('two requests exactly one window apart are flagged; one millisecond more is not', () => {
      expect(findDuplicateRequests(at([0, 1000]), opts)).toHaveLength(1);
      expect(findDuplicateRequests(at([0, 1001]), opts)).toEqual([]);
    });

    it('reports the status of the last request of the group, and no status when it has none', () => {
      expect(findDuplicateRequests([entry(0, { status: 200 }), entry(10, { status: 304 })], opts)[0]!.status).toBe(304);
      expect(findDuplicateRequests(at([0, 10]), opts)[0]).not.toHaveProperty('status');
    });

    it('matches an allow pattern with a status only when the last request has that status', () => {
      const allow = [{ pattern: 'GET /api/cart 401' }];
      expect(findDuplicateRequests([entry(0, { status: 401 }), entry(10, { status: 401 })], { windowMs: 1000, allow })[0]!.suppressedBy).toEqual(allow[0]);
      expect(findDuplicateRequests([entry(0, { status: 200 }), entry(10, { status: 200 })], { windowMs: 1000, allow })[0]).not.toHaveProperty('suppressedBy');
    });

    it('treats a header name with capitals as written by the browser (lowercase) only', () => {
      expect(findDuplicateRequests([entry(0, { headers: { Purpose: 'prefetch' } }), entry(10, { headers: { Purpose: 'prefetch' } })], opts)).toHaveLength(1);
      expect(findDuplicateRequests([entry(0, { headers: { purpose: 'PREFETCH' } }), entry(10, { headers: { purpose: 'PREFETCH' } })], opts)).toEqual([]);
    });
  });
});
