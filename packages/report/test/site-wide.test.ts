import { ReportSchema, type Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml, renderJson, renderMarkdown } from '../src/index';
import { header, on, page, routeAt, routesUpTo, siteReport } from './site-wide-fixture';

const written = (r: Report): Report => JSON.parse(renderJson(r)) as Report;
const siteWideOf = (r: Report) => written(r).siteWide ?? [];
const keysOf = (r: Report): string[][] => siteWideOf(r).map((entry) => entry.groupKeys);
const onRoutes = (n: number, key = 'k1') => routesUpTo(n).map((route) => on(route, key));

describe('siteWide in report.json', () => {
  it('lists a problem on 4 of 5 checked pages, with its pages and its number of findings', () => {
    const findings = [...onRoutes(4), on(routeAt(4), 'k1', { id: 'again', selector: 'header > a.logo' })];
    expect(siteWideOf(siteReport(routesUpTo(5), findings))).toEqual([
      {
        groupKeys: ['k1'], title: 'A link has no name a screen reader can say', source: 'a11y', severity: 'medium', gating: false,
        pages: 4, findings: 5, routes: ['/p1', '/p2', '/p3', '/p4'], moreRoutes: 0, kind: 'every-page', owner: 'shared-layout',
      },
    ]);
  });

  it.each([
    ['3 of 5 pages is under 80 percent', 5, 3],
    ['4 of 4 pages is under 5 pages checked', 4, 4],
    ['7 of 10 pages is under 80 percent', 10, 7],
  ])('leaves out a problem of one page element when %s', (_name, checked, affected) => {
    expect(siteWideOf(siteReport(routesUpTo(checked), onRoutes(affected)))).toEqual([]);
  });

  it('takes 8 of 10 pages as 80 percent', () => {
    expect(siteWideOf(siteReport(routesUpTo(10), onRoutes(8))).map((entry) => entry.pages)).toEqual([8]);
  });

  it.each([
    ['skipped for time', { skipped: 'time' as const }],
    ['refused by the site', { incomplete: ['refused'] }],
  ])('does not count a page %s as checked', (_name, over) => {
    const five = siteReport(routesUpTo(4), onRoutes(4), {});
    five.pages.push(page(routeAt(5), over));
    expect(siteWideOf(five)).toEqual([]);
  });

  it('does not count a page that did not load as checked', () => {
    const unreachable = on(routeAt(5), 'gone', { source: 'page', gating: true, details: { kind: 'unreachable' }, selector: undefined });
    expect(siteWideOf(siteReport(routesUpTo(5), [...onRoutes(4), unreachable]))).toEqual([]);
  });

  it.each([
    ['missing-headers', 'security', 'hosting'],
    ['server-disclosure', 'security', 'hosting'],
    ['uncompressed-text', 'perf', 'hosting'],
    ['cookie-flags', 'security', 'unknown'],
    ['open-cors', 'security', 'unknown'],
  ] as const)('lists %s wherever it is seen, as caused by the server, with the owner %s', (ruleId, source, owner) => {
    const one = on('/p1', 's1', { source, selector: undefined, details: { ruleId, subject: 'x' } });
    expect(siteWideOf(siteReport(['/p1'], [one])).map((entry) => [entry.kind, entry.owner, entry.pages])).toEqual([['server', owner, 1]]);
  });

  it('leaves out a security or speed finding the server does not cause', () => {
    const secret = on('/p1', 's1', { source: 'security', details: { ruleId: 'secret-in-page' } });
    const slow = on('/p1', 's2', { source: 'perf', details: { ruleId: 'large-js' } });
    expect(siteWideOf(siteReport(['/p1'], [secret, slow]))).toEqual([]);
  });

  it.each(['baseline', 'suppressed'] as const)('is not led by %s findings', (status) => {
    const known = routesUpTo(5).map((route) => header(route, 'referrer-policy', { status }));
    expect(siteWideOf(siteReport(routesUpTo(5), known))).toEqual([]);
  });

  it('counts only the new findings of a problem that is partly known', () => {
    const findings = [header('/p1', 'referrer-policy'), header('/p2', 'referrer-policy', { status: 'baseline' })];
    expect(siteWideOf(siteReport(routesUpTo(2), findings)).map((entry) => [entry.pages, entry.findings, entry.routes])).toEqual([[1, 1, ['/p1']]]);
  });

  it('names at most 20 pages and counts the rest', () => {
    const entry = siteWideOf(siteReport(routesUpTo(23), onRoutes(23)))[0];
    expect([entry?.pages, entry?.routes.length, entry?.routes[0], entry?.routes[19], entry?.moreRoutes]).toEqual([23, 20, '/p1', '/p20', 3]);
  });

  it.each([
    ['one element of the page', {}, 'shared-layout'],
    ['elements that differ from page to page', { selector: undefined as string | undefined, perRoute: true }, 'unknown'],
    ['no element', { selector: undefined }, 'unknown'],
  ] as const)('gives a problem on every page with %s the owner %s', (_name, over, owner) => {
    const { perRoute, ...rest } = over as { perRoute?: boolean; selector?: string };
    const findings = routesUpTo(5).map((route, i) => on(route, 'k1', { ...rest, ...(perRoute ? { selector: `div:nth-child(${i}) > a.card-${'abcde'[i]}` } : {}) }));
    expect(siteWideOf(siteReport(routesUpTo(5), findings)).map((entry) => entry.owner)).toEqual([owner]);
  });

  it.each([
    ['a script of another origin', 'http://cdn.example.test/lib.js', 'script', 'third-party'],
    ['an image of another origin', 'http://cdn.example.test/a.png', 'image', 'third-party'],
    ['a fetch of another origin, which may be the own API', 'http://api.example.test/items', 'fetch', 'unknown'],
    ['a script of the page itself', 'http://localhost:3100/lib.js', 'script', 'unknown'],
  ])('reads the owner of a failed request for %s from its origin', (_name, url, resourceType, owner) => {
    const findings = routesUpTo(5).map((route) => on(route, 'k1', { source: 'failed-requests', selector: undefined, details: undefined, request: { method: 'GET', url, status: 500, resourceType } }));
    expect(siteWideOf(siteReport(routesUpTo(5), findings)).map((entry) => entry.owner)).toEqual([owner]);
  });

  it('puts a problem that fails the run first', () => {
    const findings = [header('/p1', 'referrer-policy'), ...routesUpTo(5).map((route) => on(route, 'k9', { gating: true, severity: 'high' }))];
    const report = siteReport(routesUpTo(5), findings);
    expect(keysOf(report)).toEqual([['k9'], ['hdr-referrer-policy']]);
    expect(siteWideOf(report).map((entry) => entry.gating)).toEqual([true, false]);
  });

  it('tells a problem of light and one of dark alone in two rows, and says which is of dark (D572)', () => {
    const contrast = (route: string, key: string, selector: string, over = {}) => on(route, key, { selector, message: 'contrast', details: { ruleId: 'color-contrast' }, ...over });
    const findings = routesUpTo(5).flatMap((route) => [
      contrast(route, 'light', '.x-aaaaaa'),
      contrast(route, 'dark', '.x-bbbbbb', { colorSchemes: ['dark'] }),
    ]);
    const report = siteReport(routesUpTo(5), findings);
    const section = renderMarkdown(report).split('### Site-wide and platform')[1]?.split('\n###')[0] ?? '';
    const rows = section.split('\n').filter((line) => line.startsWith('- **'));
    expect(rows.map((row) => [row.includes('(dark only)'), row.includes('.x-aaaaaa'), row.includes('.x-bbbbbb')]).sort()).toEqual([
      [false, true, false],
      [true, false, true],
    ]);
    const headings = renderHtml(report).match(/<li data-site="every-page".*?<\/h3>/g) ?? [];
    expect(headings.map((h) => h.includes('(dark only)')).sort()).toEqual([false, true]);
  });

  it('writes a report that the schema accepts, and changes no finding or count', () => {
    const report = siteReport(['/p1'], [header('/p1', 'referrer-policy')]);
    const read = ReportSchema.parse(written(report));
    expect(read.siteWide?.map((entry) => entry.groupKeys)).toEqual([['hdr-referrer-policy']]);
    expect(read.findings).toHaveLength(1);
    expect(read.summary).toEqual({ ...report.summary, routesChecked: 1, routesTried: 1 });
  });

  it('writes no field when no problem is site-wide, and drops one that no longer holds', () => {
    const stale = { ...siteReport(['/p1'], [on('/p1', 'k1')]), siteWide: written(siteReport(['/p1'], [header('/p1', 'referrer-policy')])).siteWide! };
    expect(stale.siteWide).toHaveLength(1); // control
    expect(Object.keys(written(stale))).not.toContain('siteWide');
  });
});
