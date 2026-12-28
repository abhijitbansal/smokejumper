// A finding that only dark mode shows says so on every surface and is shown with the dark screenshot (D572).
import { describe, expect, it } from 'vitest';
import { fingerprint, type Finding, type PageResult, type Report } from '@smokejumper/core';
import { COPY, renderHtml } from '../src/index';
import { listedFiles } from '../src/html/share-copy';
import { renderJunit } from '../src/junit';
import { renderMarkdown } from '../src/markdown';
import { finding, report, tab, textOf } from './helpers';
import { findAll, parseXml } from './xml';

const pass = (colorScheme?: 'dark'): PageResult => ({
  route: '/products', url: 'http://localhost:3100/products', viewport: 375, kind: 'page', status: 200, durationMs: 100, metrics: {},
  screenshot: `screenshots/products@375${colorScheme ? '-dark' : ''}.png`, ...(colorScheme ? { colorScheme } : {}),
});

/** A finding with no screenshot of its own, so that its card takes the one of its page. */
const seen = (over: Partial<Finding> = {}): Finding => finding({ evidence: {}, ...over });
const darkOnly = seen({ colorSchemes: ['dark'] });
const made = (f: Finding, pages: PageResult[] = [pass(), pass('dark')]): Report => report([f], { pages });
const findingsTab = (r: Report): string => tab(renderHtml(r), 'findings');

describe('a finding of dark alone', () => {
  it('says so on its card and shows the dark screenshot', () => {
    const html = findingsTab(made(darkOnly));
    expect(textOf(html)).toContain('(dark only)');
    expect(html).toContain('screenshots/products@375-dark.png');
    expect(html).not.toContain('screenshots/products@375.png');
  });

  it('a finding of both schemes shows the light screenshot and no scheme', () => {
    const html = findingsTab(made(seen(), [pass('dark'), pass()]));
    expect(textOf(html)).not.toContain('dark only');
    expect(html).toContain('screenshots/products@375.png');
    expect(html).not.toContain('screenshots/products@375-dark.png');
  });

  it('says so in summary.md and in junit.xml', () => {
    expect(renderMarkdown(made(darkOnly))).toContain('(dark only)');
    expect(renderJunit(made(darkOnly))).toContain('(dark only)');
    expect(renderMarkdown(made(seen()))).not.toContain('dark only');
    expect(renderJunit(made(seen()))).not.toContain('dark only');
  });

  it('the shared copy tells the files of a dark pass from those of a light one', () => {
    expect(listedFiles(made(seen())).map((g) => g.label)).toEqual(['The whole result', '/products at 375 px', '/products at 375 px, dark']);
  });

  it('a dark pass is no second visit when the anomaly scan says it had too few pages to compare', () => {
    const pages = ['/a', '/b', '/c'].flatMap((route) => [pass(), pass('dark')].map((p) => ({ ...p, route, url: `http://localhost:3100${route}`, requestLog: 'requests/a.json' })));
    const r = report([], { pages, analysisStats: { computedAt: '2026-12-28T00:00:00.000Z', passes: 3, flags: 0 } });
    expect(textOf(tab(renderHtml(r), 'anomalies'))).toContain(COPY.anomalies.tooFew);
  });

  it('a journey that failed in dark alone fails its own testcase', () => {
    const failed = seen({ source: 'flow', colorSchemes: ['dark'], fingerprint: fingerprint('flow', '/products', 'flow:buy:0', 'dark') });
    const flows: Report['flows'] = [{ specId: 'a', route: '/products', flowId: 'buy', viewport: 375, status: 'failed', attempts: 1, steps: [{ index: 0, text: 'buy', status: 'failed' }], modelCalls: 0, durationMs: 1 }];
    const xml = parseXml(renderJunit(report([failed], { pages: [pass('dark')], flows })));
    const withFailure = findAll(xml, 'testcase').filter((c) => findAll(c, 'failure').length > 0);
    expect(withFailure.map((c) => c.attrs.name)).toEqual(['flow:buy']);
  });
});
