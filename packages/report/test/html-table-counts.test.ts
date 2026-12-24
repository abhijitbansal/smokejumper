/** The Overview's two tables count problems (groups), as the header does, not findings. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { finding, report, tab, textOf } from './helpers';

let made = 0;
/** One finding of the problem `key` on `route`, each with its own element. */
const of = (key: string, route: string, over: Partial<Finding> = {}): Finding => {
  made += 1;
  return finding({ id: `f${made}`, fingerprint: `${made}`.padEnd(64, '0'), groupKey: key.padEnd(64, 'k'), route, url: `http://localhost:3100${route}`, selector: `.e${made}`, source: 'a11y', gating: true, ...over });
};
const times = (n: number, make: () => Finding): Finding[] => Array.from({ length: n }, make);
const soft = { gating: false, severity: 'medium' } as const;

/** `contrast` is one problem of 8 findings on 3 routes; `label` a second accessibility one; `boom` an error; `slow` a Should fix. */
const findings = (): Finding[] => [
  ...times(6, () => of('contrast', '/a')),
  of('contrast', '/b'),
  of('contrast', '/c'),
  of('label', '/c'),
  of('boom', '/d', { source: 'console' }),
  of('boom', '/d', { source: 'console' }),
  of('slow', '/d', { source: 'perf', ...soft }),
  of('slow', '/a', { source: 'perf', ...soft }),
];

const overview = (list: Finding[]): string => tab(renderHtml(report(list)), 'overview');

/** The cells of each row of a table of the Overview, by the row's head. */
function rows(html: string, part: 'by-kind' | 'by-route'): Record<string, string[]> {
  const from = html.indexOf(`data-part="${part}"`);
  const table = html.slice(from, html.indexOf('</table>', from));
  const body = table.slice(table.indexOf('<tbody>'));
  return Object.fromEntries([...body.matchAll(/<tr[^>]*><th[^>]*>(.*?)<\/th>(.*?)<\/tr>/gs)].map((m) => [textOf(m[1]!), [...m[2]!.matchAll(/<td>(.*?)<\/td>/gs)].map((cell) => textOf(cell[1]!))]));
}

describe('the counts by kind', () => {
  const html = renderHtml(report(findings()));
  const byKind = rows(tab(html, 'overview'), 'by-kind');

  it('count each problem once, however many findings and routes it has', () => {
    expect(byKind).toEqual({ Accessibility: ['2', ''], Errors: ['1', ''], Performance: ['', '1'] });
  });

  it('add up, column by column, to the numbers in the header', () => {
    const column = (at: number): number => Object.values(byKind).reduce((sum, cells) => sum + Number(cells[at]), 0);
    expect(textOf(html)).toContain(COPY.shell.stat.must(column(0)));
    expect(textOf(html)).toContain(COPY.shell.stat.should(column(1)));
  });

  it('take the level of the problem where its findings differ, as the header does', () => {
    const mixed = [of('one', '/a'), of('one', '/b', soft)];
    expect(rows(overview(mixed), 'by-kind')).toEqual({ Accessibility: ['1'] });
  });
});

describe('the counts by route', () => {
  it('count each problem once on each of its routes', () => {
    expect(rows(overview(findings()), 'by-route')).toEqual({
      '/a': ['1 must fix, 1 should fix'],
      '/b': ['1 must fix'],
      '/c': ['2 must fix'],
      '/d': ['1 must fix, 1 should fix'],
    });
  });

  it('put the route with the most problems first, not the one with the most findings', () => {
    const list = [...times(6, () => of('one', '/many-findings')), of('two', '/many-problems'), of('three', '/many-problems')];
    expect(Object.keys(rows(overview(list), 'by-route'))).toEqual(['/many-problems', '/many-findings']);
  });

  it('count a problem on each route at the level its card has on Findings', () => {
    const mixed = [of('one', '/a'), of('one', '/b', soft)];
    expect(rows(overview(mixed), 'by-route')).toEqual({ '/a': ['1 must fix'], '/b': ['1 must fix'] });
  });

  it('leave out a route where every finding of the problem is ignored', () => {
    const list = [of('one', '/a'), of('one', '/b', { status: 'suppressed', gating: false })];
    expect(Object.keys(rows(overview(list), 'by-route'))).toEqual(['/a']);
  });
});

describe('the words over the two tables', () => {
  it('say what a count is', () => {
    const text = textOf(overview(findings()));
    expect(text).toContain('A problem on three routes counts once here, as in the header.');
    expect(text).toContain('Routes with the most problems');
    expect(text).toContain('A problem on three routes counts once on each of the three.');
    expect(text).not.toContain('counts on each route it is found');
    expect(text).not.toContain('most findings');
  });
});
