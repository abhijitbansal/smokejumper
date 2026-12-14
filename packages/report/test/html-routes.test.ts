import { describe, expect, it } from 'vitest';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { buildCtx } from '../src/html/context';
import type { ReportExtras } from '../src/html/extras';
import { flagBox } from '../src/html/parts';
import { passStatus } from '../src/html/tab-routes';
import { finding, report, tab } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const routesOf = (r: Report, extras?: ReportExtras): string => tab(renderHtml(r, extras), 'routes');

function pass(route: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  return { route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 100, metrics: { lcpMs: 120, cls: 0, inpMs: null, ttfbMs: 5 }, ...over };
}

let counter = 0;
/** A finding with its own id, so two of them never merge into one group. */
function found(over: Partial<Finding> = {}): Finding {
  counter += 1;
  const id = `r${String(counter).padStart(11, '0')}`;
  return finding({ id, fingerprint: id.padEnd(64, '0'), groupKey: id.padEnd(64, '1'), ...over });
}

/** The rows of the first table body of the tab. */
function rowsOf(html: string): string[] {
  const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(html)?.[1] ?? '';
  return body.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/g) ?? [];
}

/** The markup of each pass of a row, from its `<span class="pass"` to the end of the cell. */
const passesOf = (row: string): string[] => row.split('<span class="pass" ').slice(1).map((chunk) => (chunk.split('</td>')[0] as string));

describe('the Routes tab, the page passes', () => {
  it('a pass reads its width, its status, its time and the links of its evidence', () => {
    const [row] = rowsOf(routesOf(report([])));
    expect(passesOf(row as string)).toEqual(['data-w="375"><b>375</b> ok · 900 ms · <a href="requests/products@375.json">requests</a></span>']);
  });

  it('one row per route, with its passes in width order', () => {
    const r = report([], { pages: [pass('/a', 1440), pass('/b', 375), pass('/a', 375)] });
    const rows = rowsOf(routesOf(r));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('<code>/a</code>');
    expect(rows[1]).toContain('<code>/b</code>');
    const widths = (row: string): string[] => passesOf(row).map((p) => /data-w="(\d+)"/.exec(p)?.[1] ?? '');
    expect(widths(rows[0] as string)).toEqual(['375', '1440']);
    expect(widths(rows[1] as string)).toEqual(['375']);
  });

  it('the Routes heading counts the routes and the page passes', () => {
    const two = routesOf(report([], { pages: [pass('/a', 375), pass('/a', 1440), pass('/b', 375)] }));
    expect(two).toContain('Routes <span>2 routes · 3 page passes</span>');
    const one = routesOf(report([], { pages: [pass('/a', 375)] }));
    expect(one).toContain('Routes <span>1 route · 1 page pass</span>');
  });

  it('a pass is flagged C for a gating finding at its width, B for an advisory one, and not for another width', () => {
    const pages = [pass('/a', 375), pass('/a', 1440)];
    const flagsOf = (findings: Finding[]): string[] => passesOf(rowsOf(routesOf(report(findings, { pages })))[0] as string).map((p) => (/flag flag-([a-z])"/.exec(p)?.[1] ?? 'none'));
    expect(flagsOf([found({ route: '/a', viewports: [375], gating: true })])).toEqual(['c', 'none']);
    expect(flagsOf([found({ route: '/a', viewports: [375], gating: false, status: 'new' })])).toEqual(['b', 'none']);
    expect(flagsOf([found({ route: '/a', viewports: [375], gating: true, status: 'suppressed' })])).toEqual(['none', 'none']);
    // C wins over B at one width; another route's finding flags nothing
    expect(flagsOf([found({ route: '/a', viewports: [375], gating: false }), found({ route: '/a', viewports: [375, 1440], gating: true })])).toEqual(['c', 'c']);
    expect(flagsOf([found({ route: '/other', viewports: [375, 1440], gating: true })])).toEqual(['none', 'none']);
  });

  it('the flag of a pass says what it means', () => {
    const pages = [pass('/a', 375)];
    const gating = rowsOf(routesOf(report([found({ route: '/a', viewports: [375] })], { pages })))[0] as string;
    expect(gating).toContain(flagBox('C', 'gating findings at this width'));
    const advisory = rowsOf(routesOf(report([found({ route: '/a', viewports: [375], gating: false })], { pages })))[0] as string;
    expect(advisory).toContain(flagBox('B', 'advisory findings at this width'));
  });

  const states: Array<[Partial<PageResult>, string]> = [
    [{ skipped: 'time', status: null }, 'skipped (time)'],
    [{ status: null }, 'no response'],
    [{ status: 500 }, 'HTTP 500'],
    [{ status: 400 }, 'HTTP 400'],
    [{ status: 399 }, 'ok'],
    [{ status: 200 }, 'ok'],
    [{ status: 200, incomplete: ['console', 'a11y'] }, 'ok, incomplete: console, a11y'],
    [{ status: 200, incomplete: [] }, 'ok'],
  ];
  it.each(states)('passStatus words the state %j as %s', (over, text) => {
    expect(passStatus(buildCtx(report([]), {}), pass('/a', 375, over)).text).toBe(text);
  });

  it('passStatus gives the flag with the text', () => {
    const ctx = buildCtx(report([found({ route: '/a', viewports: [375] })]), {});
    expect(passStatus(ctx, pass('/a', 375)).flag).toBe('C');
    expect(passStatus(ctx, pass('/a', 1440)).flag).toBeNull();
  });

  it('a pass links its full page, its trace and its request log', () => {
    const base = pass('/products', 375, { screenshot: 'screenshots/a b@375.png', trace: 'traces/products@375.zip', requestLog: 'requests/products@375.json' });
    const withFull = routesOf(report([], { pages: [{ ...base, screenshotFull: 'screenshots/a b@375-full.png' }] }));
    expect(withFull).toContain('<a href="screenshots/a%20b@375-full.png">full page</a> · <a href="traces/products@375.zip">trace</a> · <a href="requests/products@375.json">requests</a>');
    const without = routesOf(report([], { pages: [base] }));
    expect(without).not.toContain('full page');
    expect(without).toContain('<a href="traces/products@375.zip">trace</a>');
    // the screenshot is the thumbnail's link, not a second text link
    expect(without).not.toContain('>screenshot</a>');
  });

  it('a pass shows no show-trace command (the Findings tab has it)', () => {
    expect(routesOf(report([], { pages: [pass('/a', 375, { trace: 'traces/a.zip' })] }))).not.toContain('show-trace');
  });

  it('a flows pass is listed and marked, and has no thumbnail', () => {
    const row = rowsOf(routesOf(report([], { pages: [pass('/a', 375, { kind: 'flows', screenshot: 'screenshots/a.png' })] })))[0] as string;
    expect(passesOf(row)[0]).toContain('<b>375</b> (flows) ok');
    expect(row).not.toContain('class="thumb"');
    // control: a page pass of the same route has both
    const page = rowsOf(routesOf(report([], { pages: [pass('/a', 375, { screenshot: 'screenshots/a.png' })] })))[0] as string;
    expect(passesOf(page)[0]).not.toContain('(flows)');
    expect(page).toContain('class="thumb"');
  });
});

describe('the Routes tab, a row', () => {
  it('a route shows its spec purpose when the extras know it', () => {
    const r = report([]);
    const row = rowsOf(routesOf(r, { specs: [{ route: '/products', purpose: 'Show <b>all</b> products.' }] }))[0] as string;
    expect(row).toContain('<small>Show &lt;b&gt;all&lt;/b&gt; products.</small>');
    expect(rowsOf(routesOf(r))[0]).not.toContain('<small>');
    // a spec of another route, or one with no purpose, adds none
    expect(rowsOf(routesOf(r, { specs: [{ route: '/other', purpose: 'Other.' }, { route: '/products' }] }))[0]).not.toContain('<small>');
  });

  it('the route cell filters Findings', () => {
    const row = rowsOf(routesOf(report([])))[0] as string;
    expect(row).toContain('<th scope="row"><a href="#findings" data-route="/products"><code>/products</code></a></th>');
  });

  it('a hostile route is only text in the row', () => {
    const route = '/"><img src=x onerror=alert(1)>';
    const row = rowsOf(routesOf(report([], { pages: [pass(route, 375)] })))[0] as string;
    expect(row).not.toContain('<img src=x');
    expect(row).toContain('data-route="/&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"');
  });

  it('the finding counts leave out suppressed findings', () => {
    const findings = [
      found({ route: '/products', gating: true }),
      found({ route: '/products', gating: true }),
      found({ route: '/products', gating: false }),
      found({ route: '/products', gating: true, status: 'suppressed' }),
      found({ route: '/elsewhere', gating: true }),
    ];
    const row = rowsOf(routesOf(report(findings)))[0] as string;
    expect(row).toContain('<td>2 gating · 1 advisory</td>');
    expect(rowsOf(routesOf(report([])))[0]).toContain('<td>0 gating · 0 advisory</td>');
  });

  it('transfer reads not recorded without a network summary', () => {
    const none = rowsOf(routesOf(report([])))[0] as string;
    expect(none).toContain('<td class="n muted">not recorded</td>');
    expect(none).not.toContain('0 KB');
    const network: ReportExtras = { network: { pages: [{ route: '/products', viewport: 375, requestLog: 'requests/products@375.json', requests: 31, transferBytes: 1_153_434, failedCount: 0, failed: [], slowest: [], thirdParty: { requests: 0, transferBytes: 0, share: 0 } }], notAnalyzed: [] } };
    const some = rowsOf(routesOf(report([]), network))[0] as string;
    expect(some).toContain('<td class="n">1.1 MB</td>');
    expect(some).not.toContain('not recorded');
  });

  it('LCP reads the worst of the passes, and not measured for a page that never reported one', () => {
    const pages = [pass('/a', 375, { metrics: { lcpMs: 900 } }), pass('/a', 1440, { metrics: { lcpMs: 3100 } }), pass('/b', 375, { metrics: { lcpMs: null } })];
    const [a, b] = rowsOf(routesOf(report([], { pages })));
    expect(a).toContain('<td class="n">3.1 s</td>');
    expect(b).toContain('<td class="n muted">not measured</td>');
  });

  it('an LCP over its reference range has the H flag', () => {
    const over = rowsOf(routesOf(report([], { pages: [pass('/a', 375, { metrics: { lcpMs: 3100 } })] })))[0] as string;
    expect(over).toContain(flagBox('H', 'above the reference range'));
    const inside = rowsOf(routesOf(report([], { pages: [pass('/a', 375, { metrics: { lcpMs: 2400 } })] })))[0] as string;
    expect(inside).not.toContain('flag-h');
  });

  it('without a page there is no table', () => {
    const html = routesOf(report([], { pages: [] }));
    expect(html).toContain('<p>No page passes in this run.</p>');
    expect(html).not.toContain('<table');
  });
});

describe('the Routes tab, the thumbnails', () => {
  it('a thumbnail is a lazy image of the run that links to the full image', () => {
    const routes = tab(renderHtml(report([], { pages: [{ ...report().pages[0]!, screenshot: 'screenshots/a b@375.png' }] })), 'routes');
    expect(routes).toContain('<a class="thumb" data-w="375" href="screenshots/a%20b@375.png"><img loading="lazy" alt="/products at 375 px" src="screenshots/a%20b@375.png"></a>');
  });

  it('a thumbnail has one entry per page pass with a screenshot, in width order', () => {
    const pages = [pass('/a', 1440, { screenshot: 'screenshots/a@1440.png' }), pass('/a', 768), pass('/a', 375, { screenshot: 'screenshots/a@375.png' })];
    const row = rowsOf(routesOf(report([], { pages })))[0] as string;
    expect([...row.matchAll(/class="thumb" data-w="(\d+)"/g)].map((m) => m[1])).toEqual(['375', '1440']);
  });

  it.each(['../x.png', '/abs.png', 'http://h/x.png', 'javascript:alert(1)'])('a path that leaves the run (%s) gets no thumbnail', (path) => {
    const routes = routesOf(report([], { pages: [pass('/products', 375, { screenshot: path })] }));
    expect(routes).not.toContain('class="thumb"');
    expect(routes).not.toContain('<img');
    expect(routes).toContain('data-route="/products"'); // control: the row is still there
  });
});

describe('the Routes tab, the flows', () => {
  const flow = { specId: 'checkout', route: '/checkout', flowId: 'place-order', viewport: 1440, status: 'passed' as const, attempts: 1, steps: [], modelCalls: 0, durationMs: 10 };

  it('the flows are listed under Routes when the report has some', () => {
    const html = routesOf(report([], { flows: [flow] }));
    expect(html).toContain('>Flows</h2>');
    expect(html).toContain('<td><code>/checkout</code></td><td>place-order</td><td>1440</td><td>passed</td>');
  });

  it('a report with no flow has no Flows panel', () => {
    expect(routesOf(report([]))).not.toContain('>Flows</h2>');
  });
});

describe('the Routes tab, its share of the page', () => {
  it('the Routes tab of a 300-route crawl stays within its share', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'routes')).toBeLessThan(TAB_BUDGET_KB.routes);
    expect(tab(html, 'routes').match(/class="thumb"/g)).toHaveLength(900); // control: every page pass has its thumbnail
  });
});
