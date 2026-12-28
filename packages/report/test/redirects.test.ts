// A redirect is named on every surface (D571). The fixtures are the page entries core writes: a page its spec expects to redirect
// has `redirect.expected: true`, no metrics and no request log; a redirect no spec names has `expected: false` and was checked.
import { describe, expect, it } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { escapeHtml } from '../src/escape';
import { pageKindOf } from '../src/classify';
import { COPY, redirectsOf, renderHtml } from '../src/index';
import { renderJunit } from '../src/junit';
import { renderMarkdown } from '../src/markdown';
import { dataValues, finding, report, tab, textOf } from './helpers';
import { findAll, parseXml, type XmlElement } from './xml';

const CHECKS = ['overflow', 'duplicate-requests', 'console', 'failed-requests', 'a11y', 'broken-links'];

function ran(route: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  return { route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 100, metrics: {}, ...over };
}
const sentOn = (route: string, viewport: number, to = '/login'): PageResult => ran(route, viewport, { redirect: { to, expected: true } });
const moved = (route: string, viewport: number, to = '/home'): PageResult => ran(route, viewport, { redirect: { to, expected: false } });

const made = (pages: PageResult[]): Report => report([], { pages });
const routesTab = (r: Report): string => tab(renderHtml(r), 'routes');

function rowOf(html: string, route: string): string {
  const start = html.indexOf(`<article data-route-row="${escapeHtml(route)}"`);
  if (start === -1) throw new Error(`no row for the route ${route}`);
  return html.slice(start, html.indexOf('</article>', start));
}

describe('redirectsOf', () => {
  it('one entry for each route and place, in report order, whatever the number of widths', () => {
    const pages = [sentOn('/old', 375), sentOn('/old', 1440), ran('/b', 375), moved('/a', 375), moved('/a', 1440, '/other')];
    expect(redirectsOf(made(pages))).toEqual([
      { route: '/old', to: '/login', expected: true },
      { route: '/a', to: '/home', expected: false },
      { route: '/a', to: '/other', expected: false },
    ]);
  });
});

describe('the Routes tab', () => {
  it('a route that redirects as expected says so with its destination, and is not one that was checked or could not be', () => {
    const html = routesTab(made([sentOn('/old', 375), ran('/b', 375)]));
    const row = rowOf(html, '/old');
    expect(dataValues(row, 'route-state')).toEqual(['redirected']);
    expect(dataValues(row, 'mark')).toEqual(['redirected']);
    expect(textOf(row)).toContain('Redirects as expected to /login');
    expect(textOf(html)).toContain('1 route checked; 1 route redirects as expected');
    expect(textOf(html)).not.toContain('could not be');
  });

  it('a redirect that no spec expects is named on its row, and the route counts as checked where it landed', () => {
    const html = routesTab(made([moved('/a', 375)]));
    expect(dataValues(rowOf(html, '/a'), 'route-state')).toEqual(['clean']);
    expect(dataValues(rowOf(html, '/a'), 'mark')).toEqual(['ok']);
    expect(textOf(rowOf(html, '/a'))).toContain('Redirects to /home; the checks ran there');
    expect(textOf(html)).toContain('1 route checked');
  });
});

describe('the verdict sentence of a passed run', () => {
  const overview = (r: Report): string => textOf(tab(renderHtml(r), 'overview'));

  it('counts only the routes that were checked', () => {
    expect(overview(made([sentOn('/old', 375), ran('/b', 375)]))).toContain(COPY.verdict.passClean(1));
  });

  it('a run with only expected redirects claims no check', () => {
    const text = overview(made([sentOn('/old', 375)]));
    expect(text).toContain('Nothing to fix: 1 route redirects as expected, and no page was checked.');
    expect(text).not.toContain('every check passed');
  });
});

describe('the anomaly scan', () => {
  it('of a run with only expected redirects says why there is no log, not that the site refused', () => {
    const text = textOf(tab(renderHtml(made([sentOn('/old', 375)])), 'anomalies'));
    expect(text).toContain('Every page redirected, as its spec expects, so no request log was kept to scan.');
    expect(text).not.toContain(COPY.anomalies.why.allRefused);
  });
});

function cases(root: XmlElement, route: string): Array<[string, string, string | undefined]> {
  const suite = root.children.find((s) => s.attrs.name === route);
  if (suite === undefined) throw new Error(`no testsuite ${route}`);
  return findAll(suite, 'testcase').map((tc) => [tc.attrs.name!, tc.children[0]?.name ?? 'passed', tc.children[0]?.attrs.message]);
}

describe('JUnit of a page that redirects as expected', () => {
  it('passes the redirect and skips each check with the reason, never as refused', () => {
    const root = parseXml(renderJunit(made([sentOn('/old', 375)])));
    const reason = 'this page redirects as its spec expects, so this check did not run';
    expect(cases(root, '/old')).toEqual([...CHECKS.map((c) => [`${c}@375`, 'skipped', reason]), ['redirect@375', 'passed', undefined]]);
  });
});

describe('summary.md', () => {
  it('lists each redirect with its destination', () => {
    const text = renderMarkdown(made([sentOn('/old', 375), moved('/a', 375)]));
    expect(text).toContain('### Redirects\n\n- /old redirects as expected to /login\n- /a redirects to /home; the checks ran there\n');
  });

  it('has no such block when nothing redirected', () => {
    expect(renderMarkdown(made([ran('/b', 375)]))).not.toContain('### Redirects');
  });
});

describe('a page that did not redirect as expected', () => {
  const message = 'Page did not redirect as the spec expects: /old stayed where it is, expected /login';

  it('is a page finding of its own kind, from the message and from the stored kind', () => {
    expect(pageKindOf({ source: 'page', message })).toBe('wrong-redirect');
    expect(pageKindOf({ source: 'page', message: 'x', details: { kind: 'wrong-redirect' } })).toBe('wrong-redirect');
  });

  it('is said in its own words', () => {
    const found = finding({ source: 'page', route: '/old', url: 'http://localhost:3100/old', message, gating: true, severity: 'high', details: { kind: 'wrong-redirect' } });
    const text = textOf(tab(renderHtml(report([found], { pages: [ran('/old', 375)] })), 'overview'));
    expect(text).toContain('The page did not redirect as its spec expects');
    expect(text).toContain('1 did not redirect as expected');
  });
});
