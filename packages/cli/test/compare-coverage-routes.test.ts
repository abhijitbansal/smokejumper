// Routes, screen sizes, checks and rules of `ComparedRun.coverage` (D419): each change has a case that shows it and a near miss.
import { describe, expect, it } from 'vitest';
import { coverageHeadline } from '@smokejumper/report';
import { ALL_CHECKS } from './compare-fixture';
import { at, between, lines, spec } from './compare-coverage-run';

const THREE = at('/a', '/b', '/c');
const specs = [spec('a', '/a'), spec('b', '/b'), spec('c', '/c')];
const excluded = (...patterns: string[]) => ({ excluded: { patterns, paths: patterns, more: 0 } });

describe('a route that is gone', () => {
  it('is one change for the routes of one cause, with their names', () => {
    expect(lines(between([THREE], [at('/a')]))).toEqual(['less route 2 /b|/c not-run']);
  });

  it('is nothing when every route was loaded again (near miss)', () => {
    expect(lines(between([THREE], [THREE]))).toEqual([]);
  });

  it('was left out by exclude: that cause first, though its spec is gone too', () => {
    const got = between([THREE, { asked: specs }], [at('/a'), { asked: [specs[0]!], run: excluded('/b', '/c') }]);
    expect(lines(got)).toEqual(['less route 2 /b|/c exclude']);
  });

  it('had its spec deleted: one change, not a change of the route and one of the spec', () => {
    const got = between([THREE, { asked: specs }], [at('/a', '/c'), { asked: [specs[0]!, specs[2]!] }]);
    expect(lines(got)).toEqual(['less route 1 /b spec-gone']);
  });

  it('of a crawl is not gone because its spec was deleted: a crawl finds a route by its links (near miss)', () => {
    const crawl = { run: { mode: 'crawl' as const } };
    const got = between([THREE, { asked: specs, ...crawl }], [at('/a', '/c'), { asked: [specs[0]!, specs[2]!], ...crawl }]);
    expect(lines(got)).toEqual(['less route 1 /b unknown']);
  });

  it('had its spec not chosen: narrowed, not less', () => {
    const now = [specs[0]!, spec('b', '/b', { run: 'not-chosen' }), specs[2]!];
    expect(lines(between([THREE, { asked: specs }], [at('/a', '/c'), { asked: now }]))).toEqual(['narrowed route 1 /b not-chosen']);
  });

  it('was not reached: the run stopped early', () => {
    const got = between([THREE], [[...at('/a', '/c'), { route: '/b', w: 375, skipped: true }], {}]);
    expect(lines(got)).toEqual(['less route 1 /b stopped']);
    expect(lines(between([THREE], [at('/a', '/b'), { exitCode: 2 }]))).toEqual(['less route 1 /c stopped']);
  });

  it('was past the page limit of the crawl', () => {
    const got = between([THREE], [at('/a', '/b'), { run: { mode: 'crawl', crawl: { maxPages: 2, moreFound: 1 } } }]);
    expect(lines(got)).toEqual(['less route 1 /c page-limit']);
  });

  it('of a crawl that could not read the links of its start page is gone for that, not for the crawl (L15)', () => {
    const crawl = { run: { mode: 'crawl' as const } };
    // the start page also fails the run, so the run is FAIL and not INCOMPLETE, and draws its headline
    const start = { route: '/a', w: 375, incomplete: ['links'], raws: [{ checkId: 'console' as const, target: 'boom' }] };
    const got = between([THREE, crawl], [[start], { ...crawl }]);

    expect(lines(got)).toEqual(['less route 2 /b|/c unread-links']);
    expect(got.comparable).toBe(true);
    expect(coverageHeadline(got, 'PASS', 'FAIL')?.detail).toBe('2 routes were left out because the links of the start page could not be read.');
  });

  it('a new route is more', () => {
    expect(lines(between([at('/a')], [at('/a', '/b')]))).toEqual(['more route 1 /b']);
  });

  it('names at most ten and counts all', () => {
    const many = at(...Array.from({ length: 300 }, (_, i) => `/p${String(i).padStart(3, '0')}`));
    const [change] = between([many], [at('/p000')]).changes;
    expect(change?.count).toBe(299);
    expect(change?.names).toHaveLength(10);
  });
});

describe('screen sizes', () => {
  const two = [{ route: '/a', w: 375 }, { route: '/a', w: 1440 }];

  it('a width lost on a route both runs loaded is less', () => {
    expect(lines(between([two], [at('/a')]))).toEqual(['less size 1 1440 px']);
  });

  it('a new width is more', () => {
    expect(lines(between([at('/a')], [two]))).toEqual(['more size 1 1440 px']);
  });

  it('a width of a route that is gone is part of the route change (near miss)', () => {
    expect(lines(between([[...at('/a'), { route: '/b', w: 1440 }]], [at('/a')]))).toEqual(['less route 1 /b not-run']);
  });
});

describe('checks and rules', () => {
  it('a check that is off and a rule that is off are less, the reverse more', () => {
    const off = { checks: ALL_CHECKS.filter((c) => c !== 'console'), rulesOff: ['unused-js'] };
    expect(lines(between([at('/a')], [at('/a'), off]))).toEqual(['less check 1 console', 'less rule 1 unused-js']);
    expect(lines(between([at('/a'), off], [at('/a')]))).toEqual(['more check 1 console', 'more rule 1 unused-js']);
  });

  it('a run that did not record what it looked for says nothing of either (near miss)', () => {
    const got = between([at('/a'), { run: { looked: undefined } }], [at('/a'), { rulesOff: ['unused-js'] }]);
    expect(lines(got)).toEqual([]);
  });
});
