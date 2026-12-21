import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report, RunScreen } from '@smokejumper/core';
import { renderHtml, renderMarkdown } from '../src/index';
import { COPY } from '../src/html/copy';
import { finding, report, tab, textOf } from './helpers';

const PHONE: RunScreen = { name: 'phone', width: 375, height: 812 };
const TABLET: RunScreen = { name: 'tablet', width: 768, height: 1024 };
const WINDOWS: RunScreen = { name: 'windows-16', width: 1536, height: 960 };
const MACBOOK: RunScreen = { name: 'macbook-16', width: 1728, height: 1117 };
const FOUR = [PHONE, TABLET, WINDOWS, MACBOOK];
const HOSTILE = '<img src=x onerror=alert(1)>|[a](b)';

/** A report of one page pass at each screen, with `run.screens` as given (undefined: a report of 0.3). */
function reportOf(screens: readonly RunScreen[] | undefined, findings: Finding[], widths = (screens ?? []).map((s) => s.width)): Report {
  const pages = widths.map((viewport): PageResult => ({
    route: '/products', url: 'http://localhost:3100/products', viewport, kind: 'page', status: 200, durationMs: 1, metrics: {},
  }));
  const r = report(findings, { pages });
  if (screens !== undefined) r.run.screens = [...screens];
  return r;
}

const factOf = (html: string, name: string): string => textOf(new RegExp(`<div data-fact="${name}">([\\s\\S]*?)</div>`).exec(html)![1]!);
const whereOf = (html: string): string => textOf(/<p data-field="where">([\s\S]*?)<\/p>/.exec(html)![1]!);
const optionsOf = (html: string): string[] => [...html.matchAll(/<option value="(\d*)">([^<]*)<\/option>/g)].filter((m) => m[1] !== '').map((m) => m[2]!);

describe('screen names in the words of a report (D411)', () => {
  it.each([
    ['some of four', 'on phone, 16-inch MacBook Pro', [1728, 375], FOUR],
    ['the Windows laptop', 'on 16-inch Windows laptop', [1536], FOUR],
    ['all four', 'at every screen size', [375, 768, 1536, 1728], FOUR],
    ['a screen of the project, as typed', 'on wall-screen', [1600], [PHONE, { name: 'wall-screen', width: 1600, height: 900 }]],
    ['a width with no name', 'at 1440 px', [1440], [PHONE, { name: '1440px', width: 1440, height: 900 }]],
    ['a named and an unnamed one', 'on phone, 1440 px', [375, 1440], [PHONE, TABLET, { name: '1440px', width: 1440, height: 900 }]],
    ['a name longer than a config takes', `on ${'n'.repeat(32)}…`, [1600], [PHONE, { name: 'n'.repeat(90), width: 1600, height: 900 }]],
  ] as const)('says where a problem was seen: %s', (_what, words, viewports, screens) => {
    expect(COPY.widths(viewports, screens.map((s) => s.width), screens)).toBe(words);
  });

  it('gives each size with its name and its height in the run details, where sizes are first said', () => {
    const html = renderHtml(reportOf(FOUR, [finding()]));
    expect(factOf(html, 'widths')).toBe('Screen sizes phone (375 x 812), tablet (768 x 1024), 16-inch Windows laptop (1536 x 960), 16-inch MacBook Pro (1728 x 1117)');
  });

  it('names the sizes in the width filter and on a finding', () => {
    const html = renderHtml(reportOf(FOUR, [finding({ viewports: [1728] })]));
    expect(optionsOf(html)).toEqual(['phone (375 px)', 'tablet (768 px)', '16-inch Windows laptop (1536 px)', '16-inch MacBook Pro (1728 px)']);
    expect(whereOf(tab(html, 'findings'))).toContain('on 16-inch MacBook Pro');
  });

  it('names the sizes of a route on the Routes tab for a screen reader and on hover, with the width in the box', () => {
    const routes = tab(renderHtml(reportOf(FOUR, [finding()])), 'routes');
    expect(routes).toContain('data-width-mark="1728" data-mark="ok" data-w="1728" title="16-inch MacBook Pro (1728 x 1117)">1728<span class="vh"> px, 16-inch MacBook Pro: ');
  });

  it('escapes the name of a screen wherever it is shown, in the page and in the markdown', () => {
    const screens = [PHONE, { name: HOSTILE.slice(0, 32), width: 1600, height: 900 }];
    const r = reportOf(screens, [finding({ viewports: [1600] })]);
    const html = renderHtml(r);
    expect(html).toContain('on &lt;img src=x onerror=alert(1)&gt;|');
    expect(html).not.toContain('<img src=x');
    const row = renderMarkdown(r).split('\n').find((line) => line.includes('Text is clipped'))!;
    expect(row).not.toContain('<img');
    expect(row).toContain('&lt;img src=x onerror=alert');
    expect(row.split(/(?<!\\)\|/)).toHaveLength(9);
  });

  it('writes names, not widths, in the Screen sizes column of the markdown, and "every size" for all of them', () => {
    const cells = (viewports: number[]): string =>
      renderMarkdown(reportOf(FOUR, [finding({ viewports })]))
        .split('\n')
        .find((line) => line.includes('Text is clipped'))!
        .split('|')[5]!
        .trim();
    expect(cells([375, 1728])).toBe('phone, 16-inch MacBook Pro');
    expect(cells([375, 768, 1536, 1728])).toBe('every size');
  });

  it('keeps the words of 0.3 for a report that names no screen', () => {
    const r = reportOf(undefined, [finding({ viewports: [375, 1440] })], [375, 768, 1440]);
    const html = renderHtml(r);
    expect(whereOf(tab(html, 'findings'))).toContain('on phone, desktop');
    expect(factOf(html, 'widths')).toBe('Screen sizes 375, 768, 1440 px');
    expect(optionsOf(html)).toEqual(['375 px', '768 px', '1440 px']);
    expect(renderMarkdown(r)).toContain('| 375, 1440 |');
  });
});
