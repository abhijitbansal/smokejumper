import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { built, compareBuilt, NOW, THEN } from './compare-built';

/** A problem on a page that the later run left out (D412) is not checked there, never fixed. */
const withExcluded = (report: Report, excluded: { patterns: string[]; paths: string[]; more?: number; patternCount?: number }): Report => ({
  ...report,
  run: { ...report.run, excluded: { more: 0, ...excluded } },
});

const broken = (path: string) => ({ checkId: 'broken-links' as const, target: `link:${path}`, message: `Link to ${path} returns 404`, details: { url: `http://localhost:3000${path}`, status: 404 } });
const console_ = { target: 'boom', message: 'boom' };

describe('a comparison with a run that left pages out', () => {
  const two = (first: string, second: string) => [
    { route: '/p/[id]', w: 375, path: first, raws: [console_] },
    { route: '/p/[id]', w: 375, path: second, raws: [console_] },
  ];

  it('calls a problem fixed when both its pages were loaded and are clean (positive control)', () => {
    const then = built(THEN, two('/p/1', '/p/2'));
    const now = built(NOW, [{ route: '/p/[id]', w: 375, path: '/p/1' }]);
    expect(compareBuilt(then, now).fixed).toHaveLength(1);
  });

  it('does not call it fixed when one of its pages was left out', () => {
    const then = built(THEN, two('/p/1', '/p/2'));
    const now = withExcluded(built(NOW, [{ route: '/p/[id]', w: 375, path: '/p/1' }]), { patterns: ['/p/2'], paths: ['/p/2'] });
    const c = compareBuilt(then, now);
    expect([c.fixed.length, c.notChecked]).toEqual([0, 1]);
  });

  it('does not call a broken link fixed when the page it points to was left out', () => {
    const then = built(THEN, [{ route: '/a', w: 375, raws: [broken('/admin/missing')] }]);
    const now = withExcluded(built(NOW, [{ route: '/a', w: 375 }]), { patterns: ['/admin/**'], paths: [] });
    const c = compareBuilt(then, now);
    expect([c.fixed.length, c.notChecked]).toEqual([0, 1]);
  });

  it('calls a broken link fixed when the exclude names another page', () => {
    const then = built(THEN, [{ route: '/a', w: 375, raws: [broken('/gone')] }]);
    const now = withExcluded(built(NOW, [{ route: '/a', w: 375 }]), { patterns: ['/admin/**'], paths: ['/admin'] });
    expect(compareBuilt(then, now).fixed).toHaveLength(1);
  });

  it('reads the paths when the report holds no glob (a crawl of another site)', () => {
    const then = built(THEN, two('/p/1', '/p/2'));
    const now = withExcluded(built(NOW, [{ route: '/p/[id]', w: 375, path: '/p/1' }]), { patterns: [], paths: ['/p/2'] });
    expect(compareBuilt(then, now).fixed).toHaveLength(0);
  });
});

describe('a comparison that cannot tell whether a page was left out', () => {
  const two = [
    { route: '/p/[id]', w: 375, path: '/p/1', raws: [console_] },
    { route: '/p/[id]', w: 375, path: '/p/2', raws: [console_] },
  ];
  const laterRun = () => built(NOW, [{ route: '/p/[id]', w: 375, path: '/p/1' }]);
  const outcomeOf = (excluded: { patterns: string[]; paths: string[]; more?: number; patternCount?: number }, then = built(THEN, two)) => {
    const c = compareBuilt(then, withExcluded(laterRun(), excluded));
    return [c.fixed.length, c.notChecked];
  };

  it.each([
    ['the list of paths was cut', { patterns: ['/admin/**'], paths: ['/admin'], more: 1 }],
    ['a glob has parentheses', { patterns: ['/(q)'], paths: [] }],
    ['a glob has a brace range', { patterns: ['/{1..3}'], paths: [] }],
    ['a glob has a brace group of one item', { patterns: ['/{q}'], paths: [] }],
    ['a glob has a double slash', { patterns: ['//q'], paths: [] }],
    ['a glob is too long to match', { patterns: [`/${'q'.repeat(200)}`], paths: [] }],
    ['the globs are not stored', { patterns: [], paths: [], patternCount: 1 }],
  ])('does not call a problem fixed when %s', (_name, excluded) => {
    expect(outcomeOf(excluded)).toEqual([0, 1]);
  });

  it('still calls it fixed when every page it was seen at was loaded', () => {
    const then = built(THEN, [two[0] as (typeof two)[number]]);
    expect(outcomeOf({ patterns: ['/(q)'], paths: [], more: 3 }, then)).toEqual([1, 0]);
  });

  it('does not run an expression made of the words of a stored glob', () => {
    // as a regular expression this glob takes seconds on 16 letters and hours on 40
    const then = built(THEN, [two[0] as (typeof two)[number], { route: '/p/[id]', w: 375, path: `/${'a'.repeat(16)}`, raws: [console_] }]);
    const now = withExcluded(laterRun(), { patterns: ['/((a+)+)+b'], paths: [] });
    const c = compareBuilt(then, now);
    expect([c.fixed.length, c.notChecked]).toEqual([0, 1]);
  });
});

describe('a comparison with globs that are braces lists, or lists that were cut', () => {
  const gone = (excluded: { patterns: string[]; paths: string[]; more?: number; patternCount?: number }) => {
    const then = built(THEN, [{ route: '/a', w: 375, raws: [broken('/gone')] }]);
    const c = compareBuilt(then, withExcluded(built(NOW, [{ route: '/a', w: 375 }]), excluded));
    return [c.fixed.length, c.notChecked];
  };

  it('calls a broken link fixed under a plain brace list that names other pages', () => {
    expect(gone({ patterns: ['/{admin,internal}/**'], paths: [] })).toEqual([1, 0]);
  });

  it('does not call it fixed when a brace list names the page it points to', () => {
    expect(gone({ patterns: ['/{gone,other}'], paths: [] })).toEqual([0, 1]);
  });

  it('calls a broken link fixed when only the list of paths was cut and every glob is read: the globs decide for a link', () => {
    expect(gone({ patterns: ['/admin/**'], paths: ['/admin/a'], more: 51 })).toEqual([1, 0]);
  });

  it('still does not call a problem on a page fixed when the list of paths was cut (the page may be one of those not listed)', () => {
    const then = built(THEN, [{ route: '/p/[id]', w: 375, path: '/p/2', raws: [console_] }]);
    const now = withExcluded(built(NOW, [{ route: '/a', w: 375 }]), { patterns: ['/admin/**'], paths: ['/admin/a'], more: 51 });
    const c = compareBuilt(then, now);
    expect([c.fixed.length, c.notChecked]).toEqual([0, 1]);
  });

  it('does not call a broken link fixed when the globs were cut, as the list of globs in the report is not all of them', () => {
    const globs = Array.from({ length: 100 }, (_, i) => `/g${String(i).padStart(3, '0')}`);
    expect(gone({ patterns: globs, paths: [], patternCount: 1 })).toEqual([0, 1]);
  });

  it('decides on the whole path of a link, not on the part the digest keeps', () => {
    const long = `/${'a'.repeat(400)}/print`;
    const then = built(THEN, [{ route: '/a', w: 375, raws: [broken(long)] }]);
    const now = withExcluded(built(NOW, [{ route: '/a', w: 375 }]), { patterns: ['**/print'], paths: [] });
    const c = compareBuilt(then, now);
    expect([c.fixed.length, c.notChecked]).toEqual([0, 1]);
  });

  it('decides on the whole path of a page too', () => {
    const long = `/${'a'.repeat(400)}/print`;
    const then = built(THEN, [{ route: '/p/[id]', w: 375, path: long, raws: [console_] }]);
    const now = withExcluded(built(NOW, [{ route: '/a', w: 375 }]), { patterns: ['**/print'], paths: [] });
    const c = compareBuilt(then, now);
    expect([c.fixed.length, c.notChecked]).toEqual([0, 1]);
  });
});

describe('a page that the later run loaded is never left out', () => {
  const home = { route: '/', w: 375, path: '/', raws: [console_] };

  it('calls a problem fixed when the page was loaded and is clean, although a glob such as /* could name it', () => {
    const then = built(THEN, [home]);
    const now = withExcluded(built(NOW, [{ route: '/', w: 375, path: '/' }]), { patterns: ['/*'], paths: [] });
    expect(compareBuilt(then, now).fixed).toHaveLength(1);
  });

  it('does not call it fixed when the page was not loaded and a glob names it (positive control)', () => {
    const then = built(THEN, [{ route: '/x', w: 375, path: '/x', raws: [console_] }]);
    const now = withExcluded(built(NOW, [{ route: '/', w: 375, path: '/' }]), { patterns: ['/*'], paths: [] });
    const c = compareBuilt(then, now);
    expect([c.fixed.length, c.notChecked]).toEqual([0, 1]);
  });
});
