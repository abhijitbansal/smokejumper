import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { built, compareBuilt, NOW, THEN } from './compare-built';

/** A problem on a page that the later run left out (D412) is not checked there, never fixed. */
const withExcluded = (report: Report, excluded: { patterns: string[]; paths: string[] }): Report => ({
  ...report,
  run: { ...report.run, excluded: { ...excluded, more: 0 } },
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
