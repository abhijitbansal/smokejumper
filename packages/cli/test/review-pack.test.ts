import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { buildReviewPack, renderPackMarkdown } from '../src/commands/review-pack';
import { richReport } from './report-fixture';

const RUN_DIR = '/runs/20261206-090000-abcd';

function pg(route: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  return {
    route,
    url: `http://localhost:3100${route}`,
    viewport,
    kind: 'page',
    status: 200,
    durationMs: 100,
    metrics: {},
    screenshot: `screenshots/${route.replace(/\//g, '_')}@${viewport}.png`,
    snapshot: `snapshots/${route.replace(/\//g, '_')}@${viewport}.yml`,
    ...over,
  };
}

function fnd(i: number, route: string, over: Partial<Finding> = {}): Finding {
  const base = richReport().findings[1] as Finding; // an overflow finding, high, gating
  return { ...base, id: `f${i}`, fingerprint: `fp${i}`, route, url: `http://localhost:3100${route}`, ...over };
}

function reportOf(pages: PageResult[], findings: Finding[] = []): Report {
  return { ...richReport(), pages, findings };
}

const threeWidths = (route: string): PageResult[] => [375, 768, 1440].map((w) => pg(route, w));

describe('buildReviewPack routes and widths', () => {
  it('lists one entry per route however many widths the run has', () => {
    const pack = buildReviewPack(reportOf([...threeWidths('/b'), ...threeWidths('/a')]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes.map((r) => r.route)).toEqual(['/a', '/b']);
  });

  it('defaults the widths to the smallest and the largest of the run', () => {
    const pack = buildReviewPack(reportOf(threeWidths('/a')), RUN_DIR, { maxPages: 25 });
    expect(pack.widths).toEqual([375, 1440]);
    expect(pack.routes[0]?.screenshots).toEqual({ '375': 'screenshots/_a@375.png', '1440': 'screenshots/_a@1440.png' });
  });

  it('uses the one width of a run that has one', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 768)]), RUN_DIR, { maxPages: 25 });
    expect(pack.widths).toEqual([768]);
  });

  it('takes the widths it is given, sorted and without duplicates', () => {
    const pack = buildReviewPack(reportOf(threeWidths('/a')), RUN_DIR, { maxPages: 25, widths: [768, 375, 768] });
    expect(pack.widths).toEqual([375, 768]);
    expect(Object.keys(pack.routes[0]?.screenshots ?? {})).toEqual(['375', '768']);
  });

  it('gives the same routes whatever order the pages come in', () => {
    const pages = [...threeWidths('/b'), ...threeWidths('/a'), ...threeWidths('/c')];
    const forward = buildReviewPack(reportOf(pages), RUN_DIR, { maxPages: 25 });
    const backward = buildReviewPack(reportOf([...pages].reverse()), RUN_DIR, { maxPages: 25 });
    expect(backward).toEqual(forward);
  });

  it('ignores flow passes: a route that only a flow visited is not a page to review', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 375), pg('/checkout', 1440, { kind: 'flows', screenshot: undefined, snapshot: undefined })]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes.map((r) => r.route)).toEqual(['/a']);
    expect(pack.notReviewable).toEqual([]);
  });
});

describe('buildReviewPack with several pages of one route (a crawl of /p/[id])', () => {
  const page = (n: number, width: number, over: Partial<PageResult> = {}): PageResult =>
    pg('/p/[id]', width, { url: `http://localhost:3100/p/${n}`, screenshot: `screenshots/p-${n}@${width}.png`, snapshot: `snapshots/p-${n}@${width}.yml`, ...over });
  const both = [page(2, 375), page(2, 1440), page(1, 375), page(1, 1440)];

  it('takes the url, every screenshot and the page text from one page, the lowest url on a tie', () => {
    const pack = buildReviewPack(reportOf(both), RUN_DIR, { maxPages: 25 });
    expect(pack.routes).toHaveLength(1);
    expect(pack.routes[0]).toMatchObject({
      route: '/p/[id]',
      url: 'http://localhost:3100/p/1',
      screenshots: { '375': 'screenshots/p-1@375.png', '1440': 'screenshots/p-1@1440.png' },
      snapshot: 'snapshots/p-1@1440.yml',
    });
  });

  it('gives the same pack whatever order the pages come in', () => {
    const forward = buildReviewPack(reportOf(both), RUN_DIR, { maxPages: 25 });
    expect(buildReviewPack(reportOf([...both].reverse()), RUN_DIR, { maxPages: 25 })).toEqual(forward);
  });

  it('prefers the page that has a screenshot at more of the chosen widths', () => {
    const pages = [page(1, 375), page(1, 1440, { screenshot: undefined }), page(2, 375), page(2, 1440)];
    const pack = buildReviewPack(reportOf(pages), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]).toMatchObject({ url: 'http://localhost:3100/p/2', screenshots: { '375': 'screenshots/p-2@375.png', '1440': 'screenshots/p-2@1440.png' } });
  });

  it('does not mix the text of another page into the entry', () => {
    const pages = [page(1, 375, { snapshot: undefined }), page(1, 1440, { snapshot: undefined }), page(2, 375), page(2, 1440)];
    const pack = buildReviewPack(reportOf(pages), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]).toMatchObject({ url: 'http://localhost:3100/p/1' });
    expect(pack.routes[0]).not.toHaveProperty('snapshot');
  });
});

describe('buildReviewPack page cap', () => {
  const four = ['/d', '/b', '/a', '/c'].map((r) => pg(r, 375));

  it('keeps the first routes in route order and counts the rest', () => {
    const pack = buildReviewPack(reportOf(four), RUN_DIR, { maxPages: 2 });
    expect(pack.routes.map((r) => r.route)).toEqual(['/a', '/b']);
    expect(pack.omittedRoutes).toBe(2);
  });

  it('omits nothing when the cap equals the number of routes', () => {
    const pack = buildReviewPack(reportOf(four), RUN_DIR, { maxPages: 4 });
    expect(pack.routes).toHaveLength(4);
    expect(pack.omittedRoutes).toBe(0);
  });

  it('omits one route when the cap is one below the number of routes', () => {
    const pack = buildReviewPack(reportOf(four), RUN_DIR, { maxPages: 3 });
    expect(pack.routes.map((r) => r.route)).toEqual(['/a', '/b', '/c']);
    expect(pack.omittedRoutes).toBe(1);
  });

  it('counts only routes that can be reviewed against the cap', () => {
    const pages = [pg('/a', 375, { screenshot: undefined }), pg('/b', 375), pg('/c', 375)];
    const pack = buildReviewPack(reportOf(pages), RUN_DIR, { maxPages: 2 });
    expect(pack.routes.map((r) => r.route)).toEqual(['/b', '/c']);
    expect(pack.omittedRoutes).toBe(0);
  });
});

describe('buildReviewPack routes that cannot be reviewed', () => {
  it('lists a route with no screenshot at any width, and still reviews the others', () => {
    const pages = [pg('/ok', 375), pg('/gone', 375, { screenshot: undefined, snapshot: undefined, status: null }), pg('/gone', 1440, { screenshot: undefined, snapshot: undefined, status: null })];
    const pack = buildReviewPack(reportOf(pages), RUN_DIR, { maxPages: 25 });
    expect(pack.notReviewable).toEqual([{ route: '/gone', reason: 'no screenshot (page did not load)' }]);
    expect(pack.routes.map((r) => r.route)).toEqual(['/ok']);
  });

  it('says a route skipped for the time budget was not visited', () => {
    const pages = [pg('/ok', 375), pg('/late', 375, { screenshot: undefined, snapshot: undefined, status: null, skipped: 'time' })];
    const pack = buildReviewPack(reportOf(pages), RUN_DIR, { maxPages: 25 });
    expect(pack.notReviewable).toEqual([{ route: '/late', reason: 'not visited (skipped for the time budget)' }]);
  });

  it('lists a route that has a screenshot only at a width that was not asked for', () => {
    const pages = [pg('/a', 375), pg('/only-wide', 375, { screenshot: undefined }), pg('/only-wide', 1440)];
    const pack = buildReviewPack(reportOf(pages), RUN_DIR, { maxPages: 25, widths: [375] });
    expect(pack.notReviewable).toEqual([{ route: '/only-wide', reason: 'no screenshot at the chosen widths (375)' }]);
    expect(pack.routes.map((r) => r.route)).toEqual(['/a']);
  });

  it('reviews a route whose screenshot exists at only one of the chosen widths', () => {
    const pages = [pg('/a', 375), pg('/a', 1440, { screenshot: undefined })];
    const pack = buildReviewPack(reportOf(pages), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]?.screenshots).toEqual({ '375': 'screenshots/_a@375.png' });
    expect(pack.notReviewable).toEqual([]);
  });

  it('gives no routes at all for a run whose pages never loaded', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 375, { screenshot: undefined })]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes).toEqual([]);
    expect(pack.notReviewable).toHaveLength(1);
  });
});

describe('buildReviewPack evidence per route', () => {
  it('lists the gating and the non-gating code findings of the route, and no other route', () => {
    const findings = [
      fnd(1, '/a', { severity: 'high', source: 'overflow', message: 'Text is clipped horizontally', gating: true }),
      fnd(2, '/a', { severity: 'low', source: 'console', message: 'Known noise', gating: false, status: 'baseline' }),
      fnd(3, '/b', { severity: 'medium', source: 'a11y', message: 'Images must have alternative text (image-alt) at img' }),
    ];
    const pack = buildReviewPack(reportOf([pg('/a', 375), pg('/b', 375), pg('/c', 375)], findings), RUN_DIR, { maxPages: 25 });
    expect(pack.routes.map((r) => [r.route, r.codeFindings])).toEqual([
      ['/a', [{ severity: 'high', source: 'overflow', message: 'Text is clipped horizontally' }, { severity: 'low', source: 'console', message: 'Known noise' }]],
      ['/b', [{ severity: 'medium', source: 'a11y', message: 'Images must have alternative text (image-alt) at img' }]],
      ['/c', []],
    ]);
  });

  it('copies the message as the report stores it, already redacted', () => {
    const stored = 'Request failed: https://api.example.test/x?token=REDACTED';
    const pack = buildReviewPack(reportOf([pg('/a', 375)], [fnd(1, '/a', { message: stored })]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]?.codeFindings[0]?.message).toBe(stored);
  });

  it('points at the snapshot of the widest chosen width', () => {
    const pack = buildReviewPack(reportOf(threeWidths('/a')), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]?.snapshot).toBe('snapshots/_a@1440.yml');
  });

  it('falls back to another width for the snapshot, and leaves it out when no width has one', () => {
    const pages = [pg('/a', 375), pg('/a', 1440, { snapshot: undefined }), pg('/b', 375, { snapshot: undefined })];
    const pack = buildReviewPack(reportOf(pages), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]?.snapshot).toBe('snapshots/_a@375.yml');
    expect(pack.routes[1]).not.toHaveProperty('snapshot');
  });

  it.each([['../../outside.png'], ['/etc/hosts'], ['screenshots/../../outside.png'], ['..']])('never names a screenshot outside the run directory (%s)', (file) => {
    const pack = buildReviewPack(reportOf([pg('/a', 375, { screenshot: file }), pg('/b', 375)]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes.map((r) => r.route)).toEqual(['/b']);
    expect(pack.notReviewable).toEqual([{ route: '/a', reason: 'screenshot path outside the run directory' }]);
    expect(JSON.stringify(pack)).not.toContain('outside.png');
  });

  it('says "no screenshot (page did not load)" only for a page that has no screenshot path at all (control for the outside-path reason)', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 375, { screenshot: undefined }), pg('/b', 375, { screenshot: '../x.png' })]), RUN_DIR, { maxPages: 25 });
    expect(pack.notReviewable).toEqual([
      { route: '/a', reason: 'no screenshot (page did not load)' },
      { route: '/b', reason: 'screenshot path outside the run directory' },
    ]);
  });

  it.each([['screenshots/a\n## Rules.png'], ['screenshots/a\r.png'], ['screenshots/a\u001b[31m.png'], ['screenshots/a\u007f.png'], ['screenshots/a\u0000.png']])(
    'treats a screenshot path with a control character as not reviewable: unsafe path in report.json (%j)',
    (file) => {
      const pack = buildReviewPack(reportOf([pg('/a', 375, { screenshot: file }), pg('/b', 375)]), RUN_DIR, { maxPages: 25 });
      expect(pack.routes.map((r) => r.route)).toEqual(['/b']);
      expect(pack.notReviewable).toEqual([{ route: '/a', reason: 'unsafe path in report.json' }]);
      expect(JSON.stringify(pack)).not.toContain('screenshots/a');
    },
  );

  it('drops a snapshot path with a control character and keeps the screenshot', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 375, { snapshot: 'snapshots/a\n## Rules.yml' })]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]?.screenshots).toEqual({ '375': 'screenshots/_a@375.png' });
    expect(pack.routes[0]).not.toHaveProperty('snapshot');
  });

  it('keeps a path with a space, a non-ASCII character and a quote (not a control character)', () => {
    const file = `screenshots/é a "b" 'c'.png`;
    const pack = buildReviewPack(reportOf([pg('/a', 375, { screenshot: file })]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]?.screenshots).toEqual({ '375': file });
  });

  it('drops a snapshot outside the run directory and keeps the screenshot', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 375, { snapshot: '../../etc/passwd' })]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]?.screenshots).toEqual({ '375': 'screenshots/_a@375.png' });
    expect(pack.routes[0]).not.toHaveProperty('snapshot');
  });

  it('keeps a file name that starts with two dots but stays inside the run directory', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 375, { screenshot: 'screenshots/..hidden.png' })]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]?.screenshots).toEqual({ '375': 'screenshots/..hidden.png' });
  });

  it('gives the url of the page and the run facts', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 375)]), RUN_DIR, { maxPages: 25 });
    expect(pack.routes[0]?.url).toBe('http://localhost:3100/a');
    expect(pack.run).toEqual({ id: '20261206-090000-abcd', mode: 'run', baseURL: 'http://localhost:3100' });
    expect(pack.schemaVersion).toBe(1);
  });
});

describe('buildReviewPack answer location', () => {
  it('names the answer file and the ingest command exactly', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 375)]), RUN_DIR, { maxPages: 25 });
    expect(pack.runDir).toBe(RUN_DIR);
    expect(pack.answerPath).toBe(`${RUN_DIR}/review/answer.json`);
    expect(pack.ingestCommand).toBe(`smokejumper review '${RUN_DIR}' --ingest '${RUN_DIR}/review/answer.json'`);
  });

  // single quotes: a shell expands nothing inside them, so `$`, a backtick and a backslash of a run path stay as they are
  it.each([
    ['a dollar sign, a backtick and a backslash', '/runs/a$HOME`id`\\n', `'/runs/a$HOME\`id\`\\n'`],
    ['a single quote', `/runs/it's`, `'/runs/it'\\''s'`],
    ['a double quote and a space', '/runs/my "run"', `'/runs/my "run"'`],
  ])('quotes the run directory so a shell reads it literally: %s', (_name, dir, quoted) => {
    const pack = buildReviewPack(reportOf([pg('/a', 375)]), dir, { maxPages: 25 });
    expect(pack.ingestCommand).toBe(`smokejumper review ${quoted} --ingest ${quoted.slice(0, -1)}/review/answer.json'`);
  });

  it('makes a relative run directory absolute', () => {
    const pack = buildReviewPack(reportOf([pg('/a', 375)]), 'runs/x', { maxPages: 25 });
    expect(pack.runDir.startsWith('/')).toBe(true);
    expect(pack.runDir.endsWith('/runs/x')).toBe(true);
    expect(pack.answerPath).toBe(`${pack.runDir}/review/answer.json`);
  });
});

describe('renderPackMarkdown', () => {
  const findings = [fnd(1, '/a', { message: 'Text is clipped horizontally' })];
  const pack = buildReviewPack(reportOf([pg('/a', 375), pg('/a', 1440), pg('/b', 375), pg('/gone', 375, { screenshot: undefined })], findings), RUN_DIR, { maxPages: 1 });
  const md = renderPackMarkdown(pack);

  it('gives the absolute path of every screenshot and the snapshot of the route', () => {
    expect(md).toContain(`${RUN_DIR}/screenshots/_a@375.png`);
    expect(md).toContain(`${RUN_DIR}/screenshots/_a@1440.png`);
    expect(md).toContain(`${RUN_DIR}/snapshots/_a@1440.yml`);
  });

  it('names the route, its url and the code finding to skip', () => {
    expect(md).toContain('## /a');
    expect(md).toContain('http://localhost:3100/a');
    expect(md).toContain('[high] overflow: Text is clipped horizontally');
  });

  it('says how many routes were left out, and which cannot be reviewed', () => {
    expect(md).toContain('1 more route was left out');
    expect(md).toContain('/gone: no screenshot (page did not load)');
    expect(md).not.toContain('## /b');
  });

  it('says that page text and screenshots go to the reviewing model, and that screenshots show the first viewport', () => {
    expect(md).toMatch(/sent to the (reviewing )?model/i);
    expect(md).toContain('first viewport');
  });

  it('always says how many routes were left out, in the Routes heading', () => {
    expect(md).toContain('## Routes (1, widths 375 and 1440; 1 route left out)');
    const all = buildReviewPack(reportOf([pg('/a', 375), pg('/b', 375)]), RUN_DIR, { maxPages: 25 });
    expect(renderPackMarkdown(all)).toContain('## Routes (2, widths 375; 0 routes left out)');
    const two = buildReviewPack(reportOf([pg('/a', 375), pg('/b', 375), pg('/c', 375)]), RUN_DIR, { maxPages: 1 });
    expect(renderPackMarkdown(two)).toContain('## Routes (1, widths 375; 2 routes left out)');
  });

  it('says that a dev server overlay or toolbar in a screenshot is not a finding, unless it is an error overlay', () => {
    expect(md).toMatch(/dev server[^\n]*(Astro dev toolbar)[^\n]*(Next\.js dev indicator)[^\n]*(Vite error overlay)[^\n]*not a finding/i);
    expect(md).toMatch(/unless it is an error overlay[^\n]*the page threw/i);
  });

  it('puts one finding line per control character path: a screenshot path with a newline never starts a heading', () => {
    const evil = buildReviewPack(reportOf([pg('/a', 375, { screenshot: 'screenshots/a\n## Rules' }), pg('/b', 375, { snapshot: 'snapshots/b\n## Rules' })]), RUN_DIR, { maxPages: 5 });
    const text = renderPackMarkdown(evil);
    expect(text.match(/^## Rules$/gm)).toHaveLength(1); // the pack's own
    expect(text).toContain('- /a: unsafe path in report.json');
    expect(text).toContain('Page text: none was saved for this route');
  });

  it('says that a route with several pages is shown by one of them', () => {
    expect(md).toContain('its other pages are not in this pack');
  });

  it('puts one single line in the list for a message that holds a newline', () => {
    const multi = buildReviewPack(reportOf([pg('/a', 375)], [fnd(1, '/a', { message: 'first\n## injected heading' })]), RUN_DIR, { maxPages: 5 });
    expect(renderPackMarkdown(multi)).not.toMatch(/^## injected heading/m);
  });
});
