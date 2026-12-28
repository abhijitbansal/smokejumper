import { describe, expect, it } from 'vitest';
import { countRun, type Finding, type PageResult, type Report } from '@smokejumper/core';
import { COPY, renderHtml } from '../src/index';
import { escapeHtml } from '../src/escape';
import type { ReportExtras, RouteSpecFacts } from '../src/html/extras';
import { THEME } from '../src/html/theme';
import { dataValues, finding, report, tab, textOf } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const routesOf = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'routes');
const baseRun = report().run;
/** A thumbnail keeps the 3 to 2 box of 0.2 (120 by 80): its height is two thirds of the width the theme gives it. */
const THUMB_HEIGHT = Math.round((THEME.layout.thumbWidth * 2) / 3);

/** A page pass of a route at a width; defaults are a clean 200 at 375 px. */
function pass(route: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  return { route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 100, metrics: { lcpMs: 120, cls: 0, inpMs: null, ttfbMs: 5 }, ...over };
}
const page = (over: Partial<PageResult> = {}): PageResult => pass(over.route ?? '/products', over.viewport ?? 375, over);

let counter = 0;
/** A finding with its own id, so two of them never merge into one group. */
function found(over: Partial<Finding> = {}): Finding {
  counter += 1;
  const id = `r${String(counter).padStart(11, '0')}`;
  return finding({ id, fingerprint: id.padEnd(64, '0'), groupKey: id.padEnd(64, '1'), ...over });
}

/** The markup of the row of `route`; throws when there is none, so a `not.toContain` on it is never vacuous. */
function rowOf(html: string, route: string): string {
  const start = html.indexOf(`<article data-route-row="${escapeHtml(route)}"`);
  if (start === -1) throw new Error(`no row for the route ${route} in the tab`);
  const end = html.indexOf('</article>', start);
  return html.slice(start, end + '</article>'.length);
}

/** `count` routes, `/r0` to `/r<count-1>`, of which the first `notChecked` have a finding that says the page could not be checked. */
function reportWithUnchecked(count: number, notChecked: number): Report {
  const pages = Array.from({ length: count }, (_, i) => pass(`/r${i}`, 375));
  const findings = Array.from({ length: notChecked }, (_, i) => found({ source: 'page', route: `/r${i}`, gating: true, viewports: [375], details: { kind: 'unreachable' } }));
  return report(findings, { pages });
}

function reportWithCoverage(coverage: { offered: string[]; reviewed?: string[] }): Report {
  const stored = {
    offered: coverage.offered.map((route) => ({ route, urls: [`http://localhost:3100${route}`] })),
    widths: [375], runWidths: [375], notReviewable: [], leftOut: [], leftOutMore: 0,
    ...(coverage.reviewed === undefined ? {} : { reviewed: coverage.reviewed.map((route) => ({ route })) }),
  };
  return report([], {
    pages: [page({ route: '/a' }), page({ route: '/b' })],
    review: { reviewer: {}, ingestedAt: '2026-12-10T09:00:00.000Z', kind: 'pages', findings: [], coverage: stored },
  });
}

describe('the Routes tab, its order and its folds', () => {
  it('problem routes come first, clean routes are folded', () => {
    const html = tab(renderHtml(report([finding({ route: '/b', gating: true })], { pages: [page({ route: '/a' }), page({ route: '/b' })] })), 'routes');
    expect(dataValues(html, 'route-row')).toEqual(['/b', '/a']);
    expect(dataValues(html, 'route-state')).toEqual(['problem', 'clean']);
    expect(html.indexOf('data-part="clean-routes"')).toBeLessThan(html.indexOf('data-route-row="/a"'));
    expect(html.indexOf('data-part="clean-routes"')).toBeGreaterThan(html.indexOf('data-route-row="/b"'));
  });

  it('the states stay problem, unchecked, clean, and the fold of the clean routes counts them', () => {
    const pages = [page({ route: '/clean' }), page({ route: '/skipped', skipped: 'time', status: null }), page({ route: '/broken' })];
    const html = routesOf(report([found({ route: '/broken', gating: true })], { pages }));
    expect(dataValues(html, 'route-row')).toEqual(['/broken', '/skipped', '/clean']);
    expect(dataValues(html, 'route-state')).toEqual(['problem', 'unchecked', 'clean']);
    expect(textOf(/<details data-part="clean-routes">[\s\S]*?<\/summary>/.exec(html)![0])).toBe(COPY.routes.clean(1));
  });

  it('a run with no clean route has no fold of clean routes (control)', () => {
    const html = routesOf(report([found({ route: '/a', gating: true })], { pages: [page({ route: '/a' })] }));
    expect(dataValues(html, 'route-row')).toEqual(['/a']);
    expect(dataValues(html, 'part')).not.toContain('clean-routes');
  });

  it('inside the problem state the route with the most Must fix items comes first, then the most Should fix, then the route', () => {
    const pages = ['/a', '/b', '/c', '/d'].map((route) => page({ route }));
    const findings = [
      found({ route: '/a', gating: true }),
      found({ route: '/b', gating: true }), found({ route: '/b', gating: true }),
      found({ route: '/c', gating: false, severity: 'high' }),
      found({ route: '/d', gating: false, severity: 'high' }), found({ route: '/d', gating: false, severity: 'high' }),
    ];
    expect(dataValues(routesOf(report(findings, { pages })), 'route-row')).toEqual(['/b', '/a', '/d', '/c']);
  });

  it('a route with only worth-a-look findings is clean, and a suppressed Must fix item does not make a route a problem', () => {
    const pages = [page({ route: '/a' }), page({ route: '/b' })];
    const findings = [found({ route: '/a', gating: false, severity: 'low' }), found({ route: '/b', gating: true, status: 'suppressed' })];
    expect(dataValues(routesOf(report(findings, { pages })), 'route-state')).toEqual(['clean', 'clean']);
  });

  it('the strip says how many routes were checked', () => {
    const html = routesOf(reportWithUnchecked(35, 2));
    expect(textOf(/<p data-part="checked">[\s\S]*?<\/p>/.exec(html)![0])).toBe(COPY.routes.checked({ routes: 35, notChecked: 2 }));
  });

  it('the rows that could not be checked are as many as the run counts, so the strip and the rows agree', () => {
    const r = reportWithUnchecked(35, 2);
    const html = routesOf(r);
    expect(countRun(r).notChecked).toBe(2);
    expect(dataValues(html, 'route-state').filter((s) => s === 'unchecked')).toHaveLength(2);
    expect(dataValues(html, 'route-row').slice(0, 2)).toEqual(['/r0', '/r1']);
  });

  it('a suppressed page finding does not make a route unchecked (control for the strip)', () => {
    const r = report([found({ source: 'page', route: '/a', status: 'suppressed' })], { pages: [page({ route: '/a' })] });
    expect(dataValues(routesOf(r), 'route-state')).toEqual(['clean']);
    expect(countRun(r).notChecked).toBe(0);
    expect(textOf(/<p data-part="checked">[\s\S]*?<\/p>/.exec(routesOf(r))![0])).toBe(COPY.routes.checkedAll(1));
  });

  it('the tab starts with the how-to-read hint, then the strip', () => {
    const html = routesOf(report([]));
    expect(textOf(/<p data-part="hint">[\s\S]*?<\/p>/.exec(html)![0])).toBe(COPY.routes.howTo);
    expect(html.indexOf('data-part="hint"')).toBeLessThan(html.indexOf('data-part="checked"'));
  });

  it('without a page there is no row', () => {
    const html = routesOf(report([], { pages: [] }));
    expect(html).toContain('<p>No page passes in this run.</p>');
    expect(dataValues(html, 'route-row')).toEqual([]);
  });

  it('the Routes heading counts the routes and the page passes', () => {
    const two = routesOf(report([], { pages: [pass('/a', 375), pass('/a', 1440), pass('/b', 375)] }));
    expect(two).toContain('Routes <span>2 routes · 3 page passes</span>');
    const one = routesOf(report([], { pages: [pass('/a', 375)] }));
    expect(one).toContain('Routes <span>1 route · 1 page pass</span>');
  });
});

describe('the Routes tab, the marks of the widths of a row', () => {
  const widths = [375, 1440];
  const marksOf = (findings: Finding[], pages: PageResult[], route = '/a'): string[] =>
    dataValues(rowOf(routesOf(report(findings, { pages })), route), 'mark');
  const both = (over375: Partial<PageResult> = {}, over1440: Partial<PageResult> = {}): PageResult[] => [pass('/a', 375, over375), pass('/a', 1440, over1440)];

  const cases: Array<[string, string[], Finding[], PageResult[]]> = [
    ['no finding', ['ok', 'ok'], [], both()],
    ['a Must fix finding at 375 only', ['problem', 'ok'], [found({ route: '/a', viewports: [375], gating: true })], both()],
    ['a Should fix finding at 1440 only', ['ok', 'problem'], [found({ route: '/a', viewports: [1440], gating: false, severity: 'high' })], both()],
    ['a worth-a-look finding', ['ok', 'ok'], [found({ route: '/a', viewports: [375], gating: false, severity: 'low' })], both()],
    ['a suppressed Must fix finding', ['ok', 'ok'], [found({ route: '/a', viewports: [375], gating: true, status: 'suppressed' })], both()],
    ['a finding of another route', ['ok', 'ok'], [found({ route: '/other', viewports: [375], gating: true })], both()],
    ['a page finding at 1440', ['ok', 'unchecked'], [found({ source: 'page', route: '/a', viewports: [1440], gating: true })], both()],
    ['a pass skipped for time at 1440', ['ok', 'skipped'], [], both({}, { skipped: 'time', status: null })],
    ['no pass at 1440 although the run has the width', ['ok', 'unchecked'], [], [pass('/a', 375), pass('/b', 1440)]],
  ];
  it.each(cases)('%s gives the marks %j', (_what, expected, findings, pages) => {
    expect(marksOf(findings, pages)).toEqual(expected);
    expect(dataValues(rowOf(routesOf(report(findings, { pages })), '/a'), 'width-mark')).toEqual(widths.map(String));
  });

  it('a mark names its width and its state in words for a screen reader', () => {
    const html = routesOf(report([found({ route: '/a', viewports: [375], gating: true })], { pages: both() }));
    const text = textOf(rowOf(html, '/a'));
    expect(text).toContain(COPY.routes.widthMark(375, 'problem'));
    expect(text).toContain(COPY.routes.widthMark(1440, 'ok'));
  });

  it('a mark carries the width, so the width select hides the marks of other widths', () => {
    const html = routesOf(report([], { pages: both() }));
    expect(rowOf(html, '/a')).toContain('data-width-mark="375" data-mark="ok" data-w="375"');
  });

  it('a route that only has user journey passes has no width mark and could not be checked', () => {
    const html = routesOf(report([], { pages: [pass('/a', 375, { kind: 'flows', screenshot: 'screenshots/a.png' })] }));
    expect(dataValues(rowOf(html, '/a'), 'width-mark')).toEqual([]);
    expect(dataValues(html, 'route-state')).toEqual(['unchecked']);
  });
});

describe('the Routes tab, the AI marks', () => {
  it('a route seen by the pack and a route the reviewer reported carry different marks', () => {
    const html = routesOf(reportWithCoverage({ offered: ['/a', '/b'], reviewed: ['/a'] }));
    expect(rowOf(html, '/a')).toContain('data-ai-mark="reviewed"');
    expect(rowOf(html, '/b')).toContain('data-ai-mark="in-pack"');
    expect(rowOf(html, '/b')).not.toContain('data-ai-mark="reviewed"');
  });

  it('a route both offered and reported has the two marks, each with its own words', () => {
    const row = rowOf(routesOf(reportWithCoverage({ offered: ['/a', '/b'], reviewed: ['/a'] })), '/a');
    expect(dataValues(row, 'ai-mark')).toEqual(['in-pack', 'reviewed']);
    expect(textOf(row)).toContain(COPY.ai.inPack);
    expect(textOf(row)).toContain(COPY.ai.reviewed);
  });

  it('with a pack and no reviewer list a route has the pack mark only', () => {
    const html = routesOf(reportWithCoverage({ offered: ['/a'] }));
    expect(dataValues(html, 'ai-mark')).toEqual(['in-pack']);
  });

  it('a report with no coverage has no AI mark', () => {
    expect(dataValues(routesOf(report()), 'ai-mark')).toEqual([]);
  });
});

describe('the spec fields (D336)', () => {
  const facts: RouteSpecFacts[] = [
    { route: '/a', criticality: 'low', tags: ['content'] },
    { route: '/b', criticality: 'high', tags: ['checkout', 'payments'], summary: 'Takes payment.', reviewed: { at: '2026-06-01', model: 'm' } },
    { route: '/c', tags: ['checkout'], reviewed: { at: '2026-12-01' } },
  ];
  const threePages = { pages: [page({ route: '/a' }), page({ route: '/b' }), page({ route: '/c' })], run: { ...baseRun, startedAt: '2026-12-19T10:00:00.000Z' } };

  it('inside a state, routes are ordered by criticality and the high and low ones carry a chip', () => {
    const html = routesOf(report([], threePages), { specs: facts });
    expect(dataValues(html, 'route-row')).toEqual(['/b', '/c', '/a']);
    expect(dataValues(html, 'criticality')).toEqual(['high', 'low']);
  });

  it('a problem route of low criticality still comes before a clean route of high criticality', () => {
    const html = routesOf(report([finding({ route: '/a', gating: true })], threePages), { specs: facts });
    expect(dataValues(html, 'route-row')).toEqual(['/a', '/b', '/c']);
  });

  it('the tag filter lists each tag once, by name, and a row carries its tags', () => {
    const html = routesOf(report([], threePages), { specs: facts });
    expect(dataValues(html, 'tag')).toEqual(['checkout', 'content', 'payments']);
    expect(rowOf(html, '/b')).toContain('data-tags="checkout payments"');
    expect(rowOf(html, '/a')).toContain('data-tags="content"');
  });

  it('a tag control says how many routes hold the tag', () => {
    const html = routesOf(report([], threePages), { specs: facts });
    const filter = textOf(/<div data-part="tag-filter"[\s\S]*?<\/div>/.exec(html)![0]);
    expect(filter).toContain(`checkout ${COPY.routes.tagCount(2)}`);
    expect(filter).toContain(`content ${COPY.routes.tagCount(1)}`);
    expect(filter).toContain(`payments ${COPY.routes.tagCount(1)}`);
  });

  it('a tag of a spec whose route is not in the run counts no route and has no control', () => {
    const html = routesOf(report([], threePages), { specs: [{ route: '/gone', tags: ['ghost'] }, { route: '/a', tags: ['content'] }] });
    expect(dataValues(html, 'tag')).toEqual(['content']);
  });

  it('the controls are buttons the script shows: without it the filter is hidden and the tags read as text', () => {
    const html = routesOf(report([], threePages), { specs: facts });
    expect(/<div data-part="tag-filter"[^>]*\bhidden\b/.test(html)).toBe(true);
    expect(html).toContain('<button type="button" data-tag="checkout" aria-pressed="false">');
    expect(textOf(rowOf(html, '/b'))).toContain('checkout payments');
    expect(rowOf(html, '/b')).toContain('data-spec-fact="tags"');
  });

  it('a run with no tags has no tag filter, no criticality chip and the order it had (control)', () => {
    const html = routesOf(report([], threePages));
    expect(dataValues(html, 'part')).not.toContain('tag-filter');
    expect(dataValues(html, 'criticality')).toEqual([]);
    expect(dataValues(html, 'route-row')).toEqual(['/a', '/b', '/c']);
  });

  it('a spec fact with a criticality and no tag has a chip and no tag filter', () => {
    const html = routesOf(report([], threePages), { specs: [{ route: '/a', criticality: 'high' }] });
    expect(dataValues(html, 'criticality')).toEqual(['high']);
    expect(dataValues(html, 'part')).not.toContain('tag-filter');
    expect(rowOf(html, '/a')).not.toContain('data-tags');
  });

  it('a row shows its summary and says when the spec was refreshed, stale or fresh', () => {
    const html = routesOf(report([], threePages), { specs: facts });
    expect(textOf(rowOf(html, '/b'))).toContain('Takes payment.');
    expect(rowOf(html, '/b')).toContain('data-spec-fact="reviewed" data-reviewed="stale"');
    expect(rowOf(html, '/c')).toContain('data-spec-fact="reviewed" data-reviewed="fresh"');
    expect(rowOf(html, '/a')).not.toContain('data-spec-fact="reviewed"');
  });

  it('a stale refresh says how many days before the run, and a fresh one names the date', () => {
    const html = routesOf(report([], threePages), { specs: facts });
    expect(textOf(rowOf(html, '/b'))).toContain(COPY.specs.reviewedLongAgo('2026-06-01', 201));
    expect(textOf(rowOf(html, '/c'))).toContain(COPY.specs.reviewedOn('2026-12-01', undefined));
    expect(textOf(rowOf(html, '/c'))).not.toContain('days before this run');
  });

  it('a refresh date that is not a day gives no refresh fact', () => {
    const html = routesOf(report([], threePages), { specs: [{ route: '/a', reviewed: { at: 'last week' } }] });
    expect(rowOf(html, '/a')).not.toContain('data-spec-fact="reviewed"');
  });

  it('a summary over 280 characters is cut and says so', () => {
    const long = [{ route: '/a', summary: 'x'.repeat(1000) }];
    const row = textOf(rowOf(routesOf(report([], threePages), { specs: long }), '/a'));
    expect(row).toContain('x'.repeat(280));
    expect(row).not.toContain('x'.repeat(281));
    expect(row).toContain(COPY.specs.summaryCut);
  });

  it('a summary of exactly 280 characters is shown whole and is not said to be cut (boundary)', () => {
    const row = textOf(rowOf(routesOf(report([], threePages), { specs: [{ route: '/a', summary: 'y'.repeat(280) }] }), '/a'));
    expect(row).toContain('y'.repeat(280));
    expect(row).not.toContain(COPY.specs.summaryCut);
  });

  it('markup in a summary, a tag or a model name is text, and such a tag is no filter control', () => {
    const hostile = [{ route: '/a', summary: '<img src=x onerror=alert(1)>', tags: ['<b>x</b>'], reviewed: { at: '2026-12-01', model: '<script>alert(1)</script>' } }];
    const html = routesOf(report([], threePages), { specs: hostile });
    expect(html).not.toMatch(/<img src=x|<b>x<\/b>|<script>alert/);
    expect(dataValues(html, 'tag')).toEqual([]);
    expect(textOf(rowOf(html, '/a'))).toContain('<img src=x onerror=alert(1)>'); // control: the text is on the page, as text
  });

  it.each([['-sale'], ['Sale'], ['a'.repeat(33)], ['two words']])('the tag %j does not match the tag pattern, so it is text and no filter control', (tag) => {
    const html = routesOf(report([], threePages), { specs: [{ route: '/a', tags: [tag, 'ok-1'] }] });
    expect(dataValues(html, 'tag')).toEqual(['ok-1']); // control in the same row: a tag that matches is a control
    expect(rowOf(html, '/a')).toContain('data-tags="ok-1"'); // the row's own attribute holds only the tags that are controls
    expect(textOf(rowOf(html, '/a'))).toContain(tag);
  });

  it.each([
    ['a tag of one character', 'a'],
    ['a tag of 32 characters', 'a'.repeat(32)],
    ['a tag with digits and dashes', '0-a-9'],
  ])('%s is a filter control (boundary of the pattern)', (_what, tag) => {
    expect(dataValues(routesOf(report([], threePages), { specs: [{ route: '/a', tags: [tag] }] }), 'tag')).toEqual([tag]);
  });

  it.each([
    [{ at: '2026-12-01', model: 'model-x', harness: 'claude-code' }, 'claude-code'], // the harness comes first, as in the `# from: ai (...)` mark of p5
    [{ at: '2026-12-01', model: 'model-x' }, 'model-x'],
    [{ at: '2026-12-01' }, undefined],
  ] as const)('the refresh line of %j names %j', (reviewed, who) => {
    const html = routesOf(report([], threePages), { specs: [{ route: '/a', reviewed }] });
    expect(textOf(rowOf(html, '/a'))).toContain(COPY.specs.reviewedOn('2026-12-01', who));
  });

  it('a row that names the harness does not name the model too', () => {
    const html = routesOf(report([], threePages), { specs: [{ route: '/a', reviewed: { at: '2026-12-01', model: 'model-x', harness: 'claude-code' } }] });
    expect(textOf(rowOf(html, '/a'))).not.toContain('model-x');
  });

  it('the page never says reviewed, not reviewed or out of date about a spec', () => {
    const html = routesOf(report([], threePages), { specs: facts });
    const text = textOf(rowOf(html, '/b')) + textOf(rowOf(html, '/c'));
    expect(text).toContain('last changed by an AI refresh'); // control: both rows say something about the refresh
    expect(text).not.toMatch(/not reviewed|out of date|out-of-date|\breviewed\b/i);
  });
});

describe('the Routes tab, a row', () => {
  it('a route shows its spec purpose when the extras know it', () => {
    const r = report([]);
    const row = rowOf(routesOf(r, { specs: [{ route: '/products', purpose: 'Show <b>all</b> products.' }] }), '/products');
    expect(row).toContain('<small>Show &lt;b&gt;all&lt;/b&gt; products.</small>');
    expect(rowOf(routesOf(r), '/products')).not.toContain('<small>');
    // a spec of another route, or one with no purpose, adds none
    expect(rowOf(routesOf(r, { specs: [{ route: '/other', purpose: 'Other.' }, { route: '/products' }] }), '/products')).not.toContain('<small>');
  });

  it('the route link filters Findings', () => {
    expect(rowOf(routesOf(report([])), '/products')).toContain('<a href="#findings" data-route="/products"><code>/products</code></a>');
  });

  it('a hostile route is only text in the row', () => {
    const route = '/"><img src=x onerror=alert(1)>';
    const row = rowOf(routesOf(report([], { pages: [pass(route, 375)] })), route);
    expect(row).not.toContain('<img src=x');
    expect(row).toContain('data-route="/&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"');
  });

  it('the finding counts leave out suppressed findings and say none for a route with no finding', () => {
    const findings = [
      found({ route: '/products', gating: true }),
      found({ route: '/products', gating: true }),
      found({ route: '/products', gating: false, severity: 'high' }),
      found({ route: '/products', gating: false, severity: 'low' }),
      found({ route: '/products', gating: true, status: 'suppressed' }),
      found({ route: '/elsewhere', gating: true }),
    ];
    expect(textOf(rowOf(routesOf(report(findings)), '/products'))).toContain(COPY.routes.items(2, 1, 1));
    expect(textOf(rowOf(routesOf(report([])), '/products'))).toContain(COPY.routes.items(0, 0, 0));
  });

  it('a row reads the page load and the main content time at each width of the run, in its fold', () => {
    const pages = [pass('/a', 375, { metrics: { lcpMs: 900, loadMs: 1500 } }), pass('/a', 1440, { metrics: { lcpMs: 3100, loadMs: 2400 } })];
    const fold = /<details class="more">[\s\S]*?<\/details>/.exec(rowOf(routesOf(report([], { pages })), '/a'))![0];
    const text = textOf(fold);
    expect(text).toContain(`${COPY.routes.loadAt} 375 px: 1.5 s · 1440 px: 2.4 s`);
    expect(text).toContain(`${COPY.routes.lcpAt} 375 px: 900 ms · 1440 px: 3.1 s`);
  });

  it('a width that measured no load time says so instead of a number', () => {
    const pages = [pass('/a', 375, { metrics: { lcpMs: null } })];
    const text = textOf(rowOf(routesOf(report([], { pages })), '/a'));
    expect(text).toContain(`${COPY.routes.loadAt} 375 px: ${COPY.performance.notMeasured}`);
    expect(text).toContain(`${COPY.routes.lcpAt} 375 px: ${COPY.performance.notMeasured}`);
  });

  it('the worst of several URLs is the value of a width', () => {
    const pages = [pass('/p/[id]', 375, { url: 'http://localhost:3100/p/1', metrics: { loadMs: 1000 } }), pass('/p/[id]', 375, { url: 'http://localhost:3100/p/2', metrics: { loadMs: 4000 } })];
    expect(textOf(rowOf(routesOf(report([], { pages })), '/p/[id]'))).toContain(`${COPY.routes.loadAt} 375 px: 4.0 s`);
  });

  it('a row links the screenshot of each width on its thumbnail and no trace or request log: the Findings cards carry that evidence (D336)', () => {
    const base = pass('/products', 375, { screenshot: 'screenshots/a b@375.png', screenshotFull: 'screenshots/a b@375-full.png', trace: 'traces/products@375.zip', requestLog: 'requests/products@375.json' });
    const row = rowOf(routesOf(report([found({ route: '/products', gating: true })], { pages: [base] })), '/products');
    expect(row).toContain('class="thumb" data-w="375" href="screenshots/a%20b@375.png"'); // control: the pass's own files are on the page as the thumbnail
    expect(row).not.toMatch(/traces\/|requests\/|full\.png|show-trace/);
  });
});

describe('the Routes tab, a route with many URLs', () => {
  const urlsOf = (n: number): PageResult[] => Array.from({ length: n }, (_, i) => pass('/p/[id]', 375, { url: `http://localhost:3100/p/${String(i).padStart(3, '0')}` }));

  it('says how many URLs the route has and lists the first 20 as text with a Copy button', () => {
    const row = rowOf(routesOf(report([], { pages: urlsOf(25) })), '/p/[id]');
    expect(textOf(row)).toContain(COPY.findings.urls(25));
    expect(dataValues(row, 'url')).toEqual(Array.from({ length: 20 }, (_, i) => `http://localhost:3100/p/${String(i).padStart(3, '0')}`));
    expect(row.match(/data-copy hidden/g)).toHaveLength(20);
    expect(textOf(row)).toContain(COPY.routes.urlsShown(20, 25));
    expect(row).not.toMatch(/href="http/); // a URL of the report is text, never a link
  });

  it('lists exactly 20 URLs without the sentence about the rest (boundary)', () => {
    const row = rowOf(routesOf(report([], { pages: urlsOf(20) })), '/p/[id]');
    expect(dataValues(row, 'url')).toHaveLength(20);
    expect(textOf(row)).not.toContain(COPY.routes.urlsShown(20, 20));
  });

  it('a route with one URL says no count and lists none (control)', () => {
    const row = rowOf(routesOf(report([], { pages: urlsOf(1) })), '/p/[id]');
    expect(dataValues(row, 'url')).toEqual([]);
    expect(textOf(row)).not.toContain(COPY.findings.urls(1));
  });

  it('one pass of each width is a thumbnail and an evidence line, not one per URL', () => {
    const pages = urlsOf(25).map((p) => ({ ...p, screenshot: `screenshots/${p.url.slice(-3)}.png` }));
    const row = rowOf(routesOf(report([], { pages })), '/p/[id]');
    expect(row.match(/class="thumb"/g)).toHaveLength(1);
    expect(row).toContain('href="screenshots/000.png"');
  });
});

describe('the Routes tab, the thumbnails', () => {
  it('a thumbnail is a lazy image of the run that links to the full image', () => {
    const routes = tab(renderHtml(report([], { pages: [{ ...report().pages[0]!, screenshot: 'screenshots/a b@375.png' }] })), 'routes');
    expect(routes).toContain('<a class="thumb" data-w="375" href="screenshots/a%20b@375.png"><img loading="lazy" alt="/products at 375 px" src="screenshots/a%20b@375.png"></a>');
  });

  it('a thumbnail has one entry per width with a screenshot, in width order', () => {
    const pages = [pass('/a', 1440, { screenshot: 'screenshots/a@1440.png' }), pass('/a', 768), pass('/a', 375, { screenshot: 'screenshots/a@375.png' })];
    const row = rowOf(routesOf(report([], { pages })), '/a');
    expect([...row.matchAll(/class="thumb" data-w="(\d+)"/g)].map((m) => m[1])).toEqual(['375', '1440']);
  });

  it.each(['../x.png', '/abs.png', 'http://h/x.png', 'javascript:alert(1)'])('a path that leaves the run (%s) gets no thumbnail', (path) => {
    const routes = routesOf(report([], { pages: [pass('/products', 375, { screenshot: path })] }));
    expect(routes).not.toContain('class="thumb"');
    expect(routes).not.toContain('<img');
    expect(routes).toContain('data-route="/products"'); // control: the row is still there
  });

  it('a user journey pass has no thumbnail, and a page pass of the same route has one (control)', () => {
    const flows = routesOf(report([], { pages: [pass('/a', 375, { kind: 'flows', screenshot: 'screenshots/a.png' })] }));
    expect(flows).not.toContain('class="thumb"');
    expect(routesOf(report([], { pages: [pass('/a', 375, { screenshot: 'screenshots/a.png' })] }))).toContain('class="thumb"');
  });

  it('the stylesheet sizes a thumbnail by the width of the theme', () => {
    const css = /<style>([\s\S]*?)<\/style>/.exec(renderHtml(report()))![1]!;
    // a boolean, so a failure does not print the whole stylesheet
    expect(css.includes(`.thumb img{display:block;width:${THEME.layout.thumbWidth}px;height:${THUMB_HEIGHT}px;`)).toBe(true);
  });
});

describe('the Routes tab, the user journeys', () => {
  const flow = { specId: 'checkout', route: '/checkout', flowId: 'place-order', viewport: 1440, status: 'passed' as const, attempts: 1, steps: [], modelCalls: 0, durationMs: 10 };

  it('the journeys are listed in a panel of their own when the report has some', () => {
    const html = routesOf(report([], { flows: [flow] }));
    const panelHtml = /<div data-part="journeys">[\s\S]*<\/div>/.exec(html)![0];
    expect(panelHtml).toContain(`>${COPY.routes.journeys}</h2>`);
    expect(panelHtml).toContain('<td><code>/checkout</code></td><td>place-order</td><td>1440</td><td>passed</td>');
    expect(html.indexOf('data-part="journeys"')).toBeGreaterThan(html.lastIndexOf('</article>')); // after the last row
  });

  it('a journey stopped by an ambiguous name is not shown as one that lacks a model', () => {
    const step = { index: 0, text: 'Click "api"', status: 'skipped-no-model' as const, cause: 'ambiguous' as const };
    const panelHtml = routesOf(report([], { flows: [{ ...flow, status: 'skipped-no-model', steps: [step] }] }));
    expect(panelHtml).toContain('<td>1440</td><td>skipped-ambiguous</td>');
    expect(panelHtml).toContain(': skipped-ambiguous</li>');
    expect(panelHtml).not.toContain('skipped-no-model</td>');
  });


  it('a report with no journey has no journeys panel', () => {
    expect(dataValues(routesOf(report([], { flows: [] })), 'part')).not.toContain('journeys');
  });
});

describe('the Routes tab, its share of the page', () => {
  it('the Routes tab of a 300-route crawl stays within its share', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'routes')).toBeLessThan(TAB_BUDGET_KB.routes);
    expect(tab(html, 'routes').match(/class="thumb"/g)).toHaveLength(900); // control: every width of every route has its thumbnail
    expect(dataValues(tab(html, 'routes'), 'route-row')).toHaveLength(300); // control: every route has its row, with its spec fact
    expect(dataValues(tab(html, 'routes'), 'tag')).toHaveLength(10);
  });
});
