import type { PageResult, Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { finding, report, tab } from './helpers';

/** A crawl of a pattern route: `/p/[id]` is visited as `/p/1`, then as `/p/2`, both at 375 px (F9 of the 0.3 review). */
const pass = (n: number): PageResult => ({
  route: '/p/[id]', url: `http://localhost:3100/p/${n}`, viewport: 375, kind: 'page', status: 200, durationMs: 100, metrics: { lcpMs: 100, cls: 0, inpMs: null, ttfbMs: 5 },
  screenshot: `screenshots/p${n}@375.png`, screenshotFull: `screenshots/p${n}-full@375.png`, requestLog: `requests/p${n}@375.json`,
});
const cardOf = (url: string): string => {
  const f = finding({ route: '/p/[id]', url, evidence: { screenshot: 'screenshots/own@375.png' } });
  const run: Report = report([f], { pages: [pass(1), pass(2)] });
  return tab(renderHtml(run), 'findings');
};

describe('the screenshot of a finding card is the one of its own URL', () => {
  it('a finding seen on /p/2 shows the screenshot and the full page of /p/2, not those of /p/1', () => {
    const html = cardOf('http://localhost:3100/p/2');
    expect(html).toContain('screenshots/p2@375.png');
    expect(html).toContain('screenshots/p2-full@375.png');
    expect(html).not.toContain('screenshots/p1@375.png');
    expect(html).not.toContain('screenshots/p1-full@375.png');
  });

  it('a finding seen on /p/1 still shows /p/1 (control)', () => {
    const html = cardOf('http://localhost:3100/p/1');
    expect(html).toContain('screenshots/p1@375.png');
    expect(html).not.toContain('screenshots/p2@375.png');
  });

  it('a finding on a URL that no pass has, with two passes of its route, keeps its own screenshot and borrows none from a URL that is not its own', () => {
    const html = cardOf('http://localhost:3100/p/9');
    expect(html).toContain('screenshots/own@375.png');
    expect(html).not.toContain('screenshots/p1@375.png');
    expect(html).not.toContain('screenshots/p2@375.png');
  });

  it('a route with one pass still lends its screenshot to a finding whose URL is written differently (a trailing slash)', () => {
    const f = finding({ route: '/p/[id]', url: 'http://localhost:3100/p/1/', evidence: {} });
    const html = tab(renderHtml(report([f], { pages: [pass(1)] })), 'findings');
    expect(html).toContain('screenshots/p1@375.png');
  });
});
