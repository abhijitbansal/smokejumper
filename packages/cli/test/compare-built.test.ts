import { describe, expect, it } from 'vitest';
import { built, compareBuilt, NOW, shape, THEN, type BuiltPage } from './compare-built';

/**
 * The comparison of two runs that were made as a run makes them: the perf audits over a request log, `buildReport`, then the digest.
 * Every case here is a finding of the review of the fix pass (F1 to F3, F8); the lists are named by route and by the message that
 * the audit wrote, so that a case reads without the digest. Flows (F4) are in `compare-flows.test.ts`.
 */
const at = (route: string, w: number, over: Partial<BuiltPage> = {}): BuiltPage => ({ route, w, ...over });

describe('finding F1: a page that newly fails the run is listed when another page has the same kind of problem', () => {
  it('then / loaded in 0.9 s and /checkout in 12 s; now / loads in 14 s and /checkout in 0.9 s: / fails the run now', () => {
    const then = built(THEN, [at('/', 375, { loadMs: 900 }), at('/checkout', 375, { loadMs: 12000 })]);
    const now = built(NOW, [at('/', 375, { loadMs: 14000 }), at('/checkout', 375, { loadMs: 900 })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: ['/ Page took 14.0 s to load (over 10 s)'], fresh: [], fixed: [], still: 1 });
  });

  it('/ was fine then and fails now, while /checkout failed in both: / is listed, /checkout is not', () => {
    const then = built(THEN, [at('/', 375, { loadMs: 900 }), at('/checkout', 375, { loadMs: 12000 })]);
    const now = built(NOW, [at('/', 375, { loadMs: 14000 }), at('/checkout', 375, { loadMs: 12000 })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: ['/ Page took 14.0 s to load (over 10 s)'], still: 1 });
  });

  it('/a went from a warning to a failure while /b went from a failure to fine: /a is listed', () => {
    const then = built(THEN, [at('/a', 375, { loadMs: 6000 }), at('/b', 375, { loadMs: 12000 })]);
    const now = built(NOW, [at('/a', 375, { loadMs: 12000 }), at('/b', 375, { loadMs: 100 })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: ['/a Page took 12.0 s to load (over 10 s)'], still: 1 });
  });

  it('control: a page that fails in both runs is not listed', () => {
    const then = built(THEN, [at('/a', 375, { loadMs: 12000 }), at('/b', 375, { loadMs: 100 })]);
    const now = built(NOW, [at('/a', 375, { loadMs: 14000 }), at('/b', 375, { loadMs: 100 })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: [], still: 1 });
  });

  it('a route that the earlier run did not load is not listed as failing now and did not then: nothing was looked at there', () => {
    const then = built(THEN, [at('/a', 375, { loadMs: 12000 })]);
    const now = built(NOW, [at('/a', 375, { loadMs: 12000 }), at('/b', 375, { loadMs: 14000 })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: [], still: 1, fresh: [] });
  });

  it('positive control of the one above: the same route, loaded and fine in the earlier run, is listed', () => {
    const then = built(THEN, [at('/a', 375, { loadMs: 12000 }), at('/b', 375, { loadMs: 100 })]);
    const now = built(NOW, [at('/a', 375, { loadMs: 12000 }), at('/b', 375, { loadMs: 14000 })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: ['/b Page took 14.0 s to load (over 10 s)'], still: 1 });
  });

  it('a request is the same defect on any page: it fails the run now when it failed on no page then, whatever the page', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/api/s', ms: 12000 }] }), at('/b', 375)]);
    const now = built(NOW, [at('/a', 375), at('/b', 375, { reqs: [{ url: '/api/s', ms: 14000 }] })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: [], fresh: [], fixed: [], still: 1 });
  });

  it('no page failed then, and now /a fails where the earlier run loaded it and /b fails where it did not: /a is listed, and the problem is counted as not seen before', () => {
    const then = built(THEN, [at('/a', 375, { loadMs: 900 }), at('/a', 1440, { loadMs: 900 }), at('/b', 375, { loadMs: 900 })]);
    const now = built(NOW, [at('/a', 1440, { loadMs: 14000 }), at('/b', 1440, { loadMs: 14000 })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: ['/a Page took 14.0 s to load (over 10 s)'], fresh: [], fixed: [], still: 0, unseen: 1 });
  });

  it('control: when every page that fails now was loaded in the earlier run, the problem is new, and is in no other list', () => {
    const then = built(THEN, [at('/a', 1440, { loadMs: 900 }), at('/b', 1440, { loadMs: 900 })]);
    const now = built(NOW, [at('/a', 1440, { loadMs: 14000 }), at('/b', 1440, { loadMs: 14000 })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: [], fresh: ['/a Page took 14.0 s to load (over 10 s)', '/b Page took 14.0 s to load (over 10 s)'], unseen: 0, still: 0 });
  });

  it('control: when no page that fails now was loaded in the earlier run, nothing is listed as failing now and did not then', () => {
    const then = built(THEN, [at('/a', 375, { loadMs: 900 }), at('/b', 375, { loadMs: 900 })]);
    const now = built(NOW, [at('/a', 1440, { loadMs: 14000 }), at('/b', 1440, { loadMs: 14000 })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: [], fresh: [], unseen: 1, still: 0 });
  });
});

describe('finding F2: one request that crosses a limit on another route is one problem', () => {
  it('GET /api/s took 6 s on /a then and 11 s on /b now: still there, and it fails the run now', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/api/s', ms: 6000 }] }), at('/b', 375)]);
    const now = built(NOW, [at('/a', 375), at('/b', 375, { reqs: [{ url: '/api/s', ms: 11000 }] })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ failsNow: ['/b GET /api/s took 11.0 s (over 10 s)'], fresh: [], fixed: [], still: 1 });
  });

  it('GET /x slow on /a at 375 and on /b at 1440 then; now /a at 375 is not loaded and /b is fast: not checked, never fixed', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/x', ms: 6000 }] }), at('/a', 1440), at('/b', 375), at('/b', 1440, { reqs: [{ url: '/x', ms: 12000 }] })]);
    const now = built(NOW, [at('/a', 1440), at('/b', 375), at('/b', 1440)]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ fixed: [], notChecked: 1, still: 0 });
  });

  it('control: the same request fast on both routes in the later run, with both places loaded: fixed, once', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/x', ms: 6000 }] }), at('/b', 375, { reqs: [{ url: '/x', ms: 12000 }] })]);
    const now = built(NOW, [at('/a', 375), at('/b', 375)]);
    const c = shape(compareBuilt(then, now));
    expect(c.fixed).toEqual(['/a GET /x took 6.0 s (over 5 s)', '/b GET /x took 12.0 s (over 10 s)']);
    expect(c).toMatchObject({ notChecked: 0, still: 0 });
  });

  it('the same path with another method is another request', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/x', ms: 6000 }] }), at('/b', 375)]);
    const now = built(NOW, [at('/a', 375), at('/b', 375, { reqs: [{ url: '/x', ms: 11000, method: 'POST' }] })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ fixed: ['/a GET /x took 6.0 s (over 5 s)'], fresh: ['/b POST /x took 11.0 s (over 10 s)'], still: 0 });
  });
});

describe('finding F3: an id or a hash in the path of a request does not make it another request', () => {
  const [u1, u2] = ['aaaaaaaa-1111-4111-8111-111111111111', 'bbbbbbbb-1111-4111-8111-111111111111'];

  it('GET /api/orders/<uuid> took 6 s then, and 11 s now with another uuid: one problem, still there, failing now', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: `/api/orders/${u1}`, ms: 6000 }] })]);
    const now = built(NOW, [at('/a', 375, { reqs: [{ url: `/api/orders/${u2}`, ms: 11000 }] })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ fresh: [], fixed: [], still: 1 });
    expect(compareBuilt(then, now).nowGating).toHaveLength(1);
  });

  it('a script of a build, 6 s then and 11 s after a deploy that changed its hash: still there', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/_next/static/chunks/main-0a1b2c3d4e.js', ms: 6000 }] })]);
    const now = built(NOW, [at('/a', 375, { reqs: [{ url: '/_next/static/chunks/main-9f8e7d6c5b.js', ms: 11000 }] })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ fresh: [], fixed: [], still: 1 });
  });
});

describe('finding F8: the names of a query and the case of a method tell requests apart', () => {
  it('slow-api of /api/data?users=1 and ?orders=1 are two problems: when one is fixed, it is said', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/api/data?users=1', ms: 2000 }, { url: '/api/data?orders=1', ms: 2000 }] })]);
    const now = built(NOW, [at('/a', 375, { reqs: [{ url: '/api/data?users=1', ms: 2000 }] })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ fixed: ['/a GET /api/data?orders=1 took 2000 ms (over 1000 ms)'], still: 1 });
  });

  it('?users then and ?orders now are another request: one fixed, one new', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/api/data?users=1', ms: 2000 }] })]);
    const now = built(NOW, [at('/a', 375, { reqs: [{ url: '/api/data?orders=1', ms: 2000 }] })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ fixed: ['/a GET /api/data?users=1 took 2000 ms (over 1000 ms)'], fresh: ['/a GET /api/data?orders=1 took 2000 ms (over 1000 ms)'], still: 0 });
  });

  it('control: the same query name with another value is one request', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/api/data?page=2', ms: 2000 }] })]);
    const now = built(NOW, [at('/a', 375, { reqs: [{ url: '/api/data?page=3', ms: 6000 }] })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ fixed: [], fresh: [], still: 1 });
  });

  it('patch and propfind are two methods: when one is fixed, it is said', () => {
    const then = built(THEN, [at('/a', 375, { reqs: [{ url: '/x', method: 'patch', ms: 6000 }, { url: '/x', method: 'propfind', ms: 6000 }] })]);
    const now = built(NOW, [at('/a', 375, { reqs: [{ url: '/x', method: 'patch', ms: 6000 }] })]);
    expect(shape(compareBuilt(then, now))).toMatchObject({ fixed: ['/a propfind /x took 6.0 s (over 5 s)'], still: 1 });
  });
});
