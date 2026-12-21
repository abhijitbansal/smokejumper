import { describe, expect, it } from 'vitest';
import { buildReport, carryOverEntries, type ReportMeta, type RunOutcome } from '../src/index';
import { meta, outcome } from './report-builder-helpers';

const excludedOf = (excluded: ReportMeta['excluded'], over: Partial<RunOutcome> = {}) =>
  buildReport(outcome([], over), { ...meta, ...(excluded ? { excluded } : {}) }, { baseline: null, specs: [] }).run.excluded;

const numbered = (n: number, prefix: string): string[] => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(3, '0')}`);

describe('run.excluded', () => {
  it('is absent when the run was told to leave nothing out, whatever the crawl skipped', () => {
    expect(excludedOf(undefined, { excludedPaths: ['/logout'] })).toBeUndefined();
  });

  it('holds the globs and the paths that were left out before and during the run, sorted and distinct', () => {
    const got = excludedOf({ patterns: ['/admin/**'], paths: ['/admin/b', '/admin/a'] }, { excludedPaths: ['/admin/a', '/admin/c'] });
    expect(got).toEqual({ patterns: ['/admin/**'], paths: ['/admin/a', '/admin/b', '/admin/c'], more: 0 });
  });

  it('says how many globs there were when it may not list them, as for a crawl of another site (D412)', () => {
    const got = excludedOf({ patterns: [], paths: ['/admin'], patternCount: 2 });
    expect(got).toEqual({ patterns: [], paths: ['/admin'], more: 0, patternCount: 2 });
  });

  it('leaves out a path that only the built-in logout excludes name', () => {
    const got = excludedOf({ patterns: ['/admin/**'], paths: [] }, { excludedPaths: ['/logout', '/admin/x'] });
    expect(got?.paths).toEqual(['/admin/x']);
  });

  it('keeps a path that a redirect left out even when a built-in logout glob names it, as it is no link the crawl met', () => {
    const got = excludedOf({ patterns: ['/admin/**'], paths: [] }, { excludedPaths: ['/logout', '/logout-help'], leftOutByRedirect: ['/logout-help'] });
    expect(got?.paths).toEqual(['/logout-help']);
  });

  it('says how many globs it cut, so that a reader knows the list is not all of them', () => {
    const got = excludedOf({ patterns: numbered(130, '/g'), paths: [] });
    expect([got?.patterns.length, got?.patternCount]).toEqual([100, 30]);
    expect(excludedOf({ patterns: numbered(100, '/g'), paths: [] })?.patternCount).toBeUndefined();
  });

  it('keeps at most 100 globs and 50 paths, and counts the other paths', () => {
    const got = excludedOf({ patterns: numbered(130, '/g'), paths: numbered(60, '/p') });
    expect([got?.patterns.length, got?.paths.length, got?.paths[49], got?.more]).toEqual([100, 50, '/p049', 10]);
  });

  it('redacts a credential in a left-out path', () => {
    const got = excludedOf({ patterns: ['/a/**'], paths: ['/a/x?token=abcdefgh12345678'] });
    expect(got?.paths).toEqual(['/a/x?token=REDACTED']);
  });
});

describe('carryOverEntries with routes that were left out', () => {
  const entry = (route: string) => ({ fingerprint: `f${route}`, source: 'console' as const, route, message: 'm' });
  const existing = { version: 1 as const, createdAt: '2026-12-01T00:00:00.000Z', entries: [entry('/admin'), entry('/gone'), entry('/seen')] };

  it('keeps the entries of a left-out route when it prunes, and still prunes a route that is gone', () => {
    const got = carryOverEntries(existing, new Set(['/seen']), true, (route) => route === '/admin');
    expect(got).toEqual({ kept: [entry('/admin')], pruned: 1 });
  });
});
