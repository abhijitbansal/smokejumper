/** The counts of a route and the two AI rows of the Overview lead to what they count (0.6.0, R3 and R4), and a picture of the Routes tab has its width over it (R5). */
import { describe, expect, it } from 'vitest';
import type { Finding, PageResult } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { finding, report, tab, textOf } from './helpers';

const pass = (route: string, viewport: number, over: Partial<PageResult> = {}): PageResult =>
  ({ route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 1, metrics: {}, ...over });
const found = (n: number, over: Partial<Finding>): Finding => {
  const id = `f${String(n).padStart(11, '0')}`;
  return finding({ id, fingerprint: id.padEnd(64, '0'), groupKey: id.padEnd(64, '1'), ...over });
};
const FINDINGS = [
  found(1, { route: '/a b', gating: true }),
  found(2, { route: '/a b', gating: true }),
  found(3, { route: '/a b', gating: false, severity: 'high' }),
  found(4, { route: '/a b', gating: false, severity: 'low' }),
];
const LINKS = [
  '<a href="#findings?route=%2Fa%20b&amp;level=must">2 must fix</a>',
  '<a href="#findings?route=%2Fa%20b&amp;level=should">1 should fix</a>',
  '<a href="#findings?route=%2Fa%20b&amp;level=look">1 worth a look</a>',
].join(', ');

describe('the counts of a route', () => {
  const page = renderHtml(report(FINDINGS, { pages: [pass('/a b', 375), pass('/clean', 375)] }));
  it('are links to those findings of that route, on the Routes tab', () => expect(tab(page, 'routes')).toContain(LINKS));
  it('are the same links in the table of the Overview', () => expect(tab(page, 'overview')).toContain(LINKS));
  it('of a route with nothing to fix are a word and no link', () => {
    expect(tab(page, 'routes')).toContain('<span class="items">none</span>');
  });
});

describe('the block "Did an AI look?"', () => {
  it('links the review and the anomalies to their tabs, also when neither ran', () => {
    const overview = tab(renderHtml(report()), 'overview');
    expect(overview).toContain('<b><a href="#review">Review of the pages</a></b>');
    expect(overview).toContain('<b><a href="#anomalies">Anomalies in the numbers</a></b>');
  });
});

describe('the screen sizes of a route', () => {
  const pages = [pass('/a', 375, { screenshot: 'screenshots/a@375.png' }), pass('/a', 1440)];
  const routes = tab(renderHtml(report([found(1, { route: '/a', viewports: [375] })], { pages })), 'routes');
  const sizes = [...routes.matchAll(/<div data-w="(\d+)">([\s\S]*?)<\/div>/g)].map((m) => ({ width: m[1], inner: m[2] as string }));

  it('hold their width and state over their own picture', () => {
    expect(sizes.map((s) => s.width)).toEqual(['375', '1440']);
    expect(sizes[0]!.inner.indexOf('data-width-mark="375"')).toBeLessThan(sizes[0]!.inner.indexOf('screenshots/a@375.png'));
    expect(sizes[0]!.inner).toContain('screenshots/a@375.png');
  });
  it('say the state in words that everybody sees', () => {
    expect(sizes[0]!.inner).not.toContain('class="vh"');
    expect(textOf(sizes[0]!.inner)).toBe('375 px: a problem to fix');
  });
  it('keep the width of a size that has no picture', () => expect(textOf(sizes[1]!.inner)).toBe('1440 px: no problem'));
});
