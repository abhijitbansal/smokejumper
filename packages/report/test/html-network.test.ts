import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import type { NetworkCall, NetworkPage, ReportExtras } from '../src/html/extras';
import { report, tab } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const call = (over: Partial<NetworkCall> = {}): NetworkCall => ({ method: 'GET', path: '/api/plans?currency=eur', status: 200, ms: 900, transferBytes: 4096, ...over });

/** One page pass of `/products` at 375: 31 requests, 1,153,434 bytes, no failure, 4 third-party requests, one slowest call. */
const net = (over: Partial<NetworkPage> = {}): NetworkPage => ({
  route: '/products',
  viewport: 375,
  requestLog: 'requests/products@375.json',
  requests: 31,
  transferBytes: 1_153_434,
  failedCount: 0,
  failed: [],
  slowest: [call()],
  thirdParty: { requests: 4, transferBytes: 153_600, share: 0.1332 },
  ...over,
});

const withNetwork = (pages: NetworkPage[], notAnalyzed: Array<{ route: string; viewport: number; reason: string }> = []): ReportExtras => ({ network: { pages, notAnalyzed } });
const networkOf = (extras?: ReportExtras, r: Report = report()): string => tab(renderHtml(r, extras), 'network');
const rowsOf = (html: string): string[] => html.match(/<tr data-w="[^"]*">[\s\S]*?<\/tr>/g) ?? [];
const onlyRow = (extras: ReportExtras): string => {
  const rows = rowsOf(networkOf(extras));
  expect(rows).toHaveLength(1);
  return rows[0] as string;
};

describe('the Network tab', () => {
  it('a page row shows its counts, its third-party share and its slowest call', () => {
    const html = networkOf(withNetwork([net()]));
    const row = onlyRow(withNetwork([net()]));
    expect(row).toContain('<tr data-w="375">');
    expect(row).toContain('<th scope="row"><code>/products</code></th>');
    expect(row).toContain('<td>375</td>');
    expect(row).toContain('<td class="n">31</td>');
    expect(row).toContain('<td class="n">1.1 MB</td>');
    expect(row).toContain('13 % of bytes, 4 requests');
    // one call is a plain line: a list of one would be numbered "1." and read as "I."
    expect(row).toContain('<td><code>GET /api/plans?currency=eur</code> 900 ms</td>');
    expect(row).not.toContain('<ol>');
    expect(row).toContain('<a href="requests/products@375.json">requests</a>');
    // the panel says how many page passes it holds, and the table names its columns in the order of the row
    expect(html).toContain('>Requests by page <span>1 page pass</span></h2>');
    const heads = [...html.matchAll(/<th scope="col"[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
    expect(heads).toEqual(['Route', 'Width', 'Requests', 'Transfer', 'Failed', 'Third party', 'Slowest call', 'Log']);
  });

  it('a path over 36 characters is cut to 35 and an ellipsis, in the failed list and in the slowest call; 36 is shown whole', () => {
    const exact = '/api/' + 'a'.repeat(31); // 36 characters
    const long = '/api/' + 'b'.repeat(115); // 120 characters
    expect(exact).toHaveLength(36);
    const row = onlyRow(withNetwork([net({ failedCount: 1, failed: [call({ path: long, status: 500 })], slowest: [call({ path: exact })] })]));
    expect(row).toContain(`<td><code>GET ${exact}</code> 900 ms</td>`);
    expect(row).toContain(`<li><code>GET /api/${'b'.repeat(30)}…</code> 500</li>`);
    expect(row).not.toContain('b'.repeat(31));
    // boundary: one character more is cut
    const over = onlyRow(withNetwork([net({ slowest: [call({ path: `${exact}c` })] })]));
    expect(over).toContain(`<code>GET ${exact.slice(0, 35)}…</code>`);
  });

  it('a cut never splits a surrogate pair', () => {
    const path = `${'a'.repeat(34)}\u{1F600}bb`; // 37 code points, 38 UTF-16 units
    const row = onlyRow(withNetwork([net({ slowest: [call({ path })] })]));
    expect(row).toContain(`<code>GET ${'a'.repeat(34)}\u{1F600}…</code>`);
  });

  it('a pass row shows its slowest call only; the others stay in the request log', () => {
    const slowest = [call({ path: '/api/first', ms: 900 }), call({ path: '/api/second', ms: 800 }), call({ path: '/api/third', ms: 700 })];
    const row = onlyRow(withNetwork([net({ slowest })]));
    expect(row).toContain('<td><code>GET /api/first</code> 900 ms</td>');
    expect(row).not.toContain('/api/second');
    expect(row).not.toContain('/api/third');
    expect(row).toContain('<a href="requests/products@375.json">requests</a>');
  });

  it('the rows keep the order of the summary, one per page pass, and each carries its width', () => {
    const pages = [net({ route: '/b', viewport: 1440 }), net({ route: '/a', viewport: 375 }), net({ route: '/a', viewport: 1440 })];
    const rows = rowsOf(networkOf(withNetwork(pages)));
    expect(rows.map((r) => /<tr data-w="(\d+)">/.exec(r)?.[1])).toEqual(['1440', '375', '1440']);
    expect(rows.map((r) => /<code>([^<]*)<\/code><\/th>/.exec(r)?.[1])).toEqual(['/b', '/a', '/a']);
    expect(networkOf(withNetwork(pages))).toContain('<span>3 page passes</span>');
  });

  it('a page whose sizes were not recorded says so', () => {
    const row = onlyRow(withNetwork([net({ transferBytes: null, thirdParty: { requests: 4, transferBytes: null, share: null } })]));
    expect(row).toContain('<td class="n muted">not recorded</td>');
    expect(row).toContain('4 requests, share not recorded');
    expect(row).not.toContain('0 KB');
    expect(row).not.toContain('% of bytes');
    // control: the same page with sizes shows the size and the share
    const sized = onlyRow(withNetwork([net()]));
    expect(sized).not.toContain('not recorded');
  });

  it('a page with no third-party request says none', () => {
    const row = onlyRow(withNetwork([net({ thirdParty: { requests: 0, transferBytes: 0, share: 0 } })]));
    expect(row).toContain('<td>none</td>');
    expect(row).not.toContain('% of bytes');
  });

  it('a page with a single third-party request says so in the singular', () => {
    expect(onlyRow(withNetwork([net({ thirdParty: { requests: 1, transferBytes: 10, share: 0.004 } })]))).toContain('0 % of bytes, 1 request<');
  });

  it('a page with no slow call says there are no timings', () => {
    const row = onlyRow(withNetwork([net({ slowest: [] })]));
    expect(row).toContain('<span class="muted">no timings</span>');
    expect(row).not.toContain('<ol>');
  });

  it('failed calls fold into a list that says how many more there are', () => {
    const failed = [call({ method: 'GET', path: '/api/x', status: 500 }), call({ method: 'POST', path: '/api/y', status: undefined, failure: 'net::ERR_FAILED' }), call({ path: '/api/z', status: 404 })];
    const row = onlyRow(withNetwork([net({ failedCount: 5, failed })]));
    expect(row).toContain('<details><summary>5 failed</summary>');
    // the summary keeps 3 failed calls; the row lists the first, and the line counts the 4 it does not list
    expect(row.match(/<details>[\s\S]*<\/details>/)?.[0].match(/<li><code>/g)).toHaveLength(1);
    expect(row).toContain('<li><code>GET /api/x</code> 500</li>');
    expect(row).not.toContain('/api/y');
    expect(row).not.toContain('/api/z');
    expect(row).toContain('<li>and 4 more in the request log</li>');
    // a call with no status shows its failure when it is the one listed
    expect(onlyRow(withNetwork([net({ failedCount: 1, failed: failed.slice(1) })]))).toContain('<li><code>POST /api/y</code> net::ERR_FAILED</li>');
    // control: the one failed call is listed, and the count equals the list, so there is no "and more" line
    const all = onlyRow(withNetwork([net({ failedCount: 1, failed: failed.slice(0, 1) })]));
    expect(all).toContain('<summary>1 failed</summary>');
    expect(all).not.toContain('more in the request log');
    // boundary: one more failed call than the row lists
    expect(onlyRow(withNetwork([net({ failedCount: 2, failed })]))).toContain('<li>and 1 more in the request log</li>');
  });

  it('a failure text over 32 characters is cut to 31 and an ellipsis, counting code points; 32 is shown whole', () => {
    const exact = 'net::ERR_' + 'A'.repeat(23); // 32 characters
    const long = 'net::ERR_' + 'B'.repeat(200);
    expect(exact).toHaveLength(32);
    const whole = onlyRow(withNetwork([net({ failedCount: 1, failed: [call({ path: '/a', status: undefined, failure: exact })] })]));
    expect(whole).toContain(`<li><code>GET /a</code> ${exact}</li>`);
    const row = onlyRow(withNetwork([net({ failedCount: 1, failed: [call({ path: '/b', status: undefined, failure: long })] })]));
    expect(row).toContain(`<li><code>GET /b</code> net::ERR_${'B'.repeat(22)}…</li>`);
    expect(row).not.toContain('B'.repeat(23));
    // boundary: one character more than 32 is cut
    expect(onlyRow(withNetwork([net({ failedCount: 1, failed: [call({ path: '/c', status: undefined, failure: `${exact}C` })] })])))
      .toContain(`<li><code>GET /c</code> ${exact.slice(0, 31)}…</li>`);
    // a cut never splits a surrogate pair: 33 code points, 34 UTF-16 units
    const pair = onlyRow(withNetwork([net({ failedCount: 1, failed: [call({ status: undefined, failure: `${'a'.repeat(30)}\u{1F600}bb` })] })]));
    expect(pair).toContain(`${'a'.repeat(30)}\u{1F600}…</li>`);
    // a status is never cut, and a call with neither status nor failure shows no text
    expect(onlyRow(withNetwork([net({ failedCount: 1, failed: [call({ path: '/s', status: 503, failure: long })] })]))).toContain('<li><code>GET /s</code> 503</li>');
    expect(onlyRow(withNetwork([net({ failedCount: 1, failed: [call({ path: '/n', status: undefined })] })]))).toContain('<li><code>GET /n</code></li>');
  });

  it('no failed call: the cell is 0 and has no details', () => {
    const row = onlyRow(withNetwork([net({ failedCount: 0, failed: [] })]));
    expect(row).toContain('<td>0</td>');
    expect(row).not.toContain('<details>');
  });

  it('a request count over the route\'s budget is flagged', () => {
    const over = onlyRow({ ...withNetwork([net()]), specs: [{ route: '/products', budgets: { requests: 30 } }] });
    expect(over).toContain('flag-h');
    // boundary: the count equals the budget, and no flag is drawn
    const equal = onlyRow({ ...withNetwork([net()]), specs: [{ route: '/products', budgets: { requests: 31 } }] });
    expect(equal).not.toContain('flag-');
    // a route with no budget has no range, so no flag
    expect(onlyRow(withNetwork([net()]))).not.toContain('flag-');
  });

  it('a report without a summary says so and draws no table', () => {
    const html = networkOf();
    expect(html).toContain('<h2 id="h-network">Network</h2>');
    expect(html).toContain('<p>No request-log summary is available for this report.</p>');
    expect(html).toContain('<p class="muted">The summary is computed from the files in <code>requests/</code> when the report is written; this report was written without them.</p>');
    expect(html).not.toContain('<table');
    // control: with a summary the table is there and the text is not
    const summarised = networkOf(withNetwork([net()]));
    expect(summarised).toContain('<table');
    expect(summarised).not.toContain('No request-log summary');
  });

  it('pages that could not be analyzed are listed with the reason', () => {
    const html = networkOf(withNetwork([net()], [{ route: '/b', viewport: 1440, reason: 'request log not found' }]));
    expect(html).toContain('<h2 id="h-not-analyzed">Not analyzed</h2>');
    expect(html).toContain('<ul><li><code>/b</code> at 1440 px: request log not found</li></ul>');
    // control: nothing to list, no panel
    expect(networkOf(withNetwork([net()]))).not.toContain('Not analyzed');
  });

  it('a run where no log could be read lists the reasons and draws no table', () => {
    const html = networkOf(withNetwork([], [{ route: '/b', viewport: 1440, reason: 'no request log' }]));
    expect(html).toContain('<li><code>/b</code> at 1440 px: no request log</li>');
    expect(html).not.toContain('<table');
  });

  it('text of a request log is escaped', () => {
    const hostile = net({
      route: '/<img src=x onerror=1>',
      failedCount: 1,
      failed: [call({ path: '/<img src=x onerror=1>', status: undefined, failure: '"><b>' })],
      slowest: [call({ path: '/<img src=x onerror=1>' })],
    });
    const html = networkOf(withNetwork([hostile], [{ route: '/<img src=x onerror=1>', viewport: 375, reason: '"><b>' }]));
    expect(html).toContain('&lt;img src=x onerror=1&gt;');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&quot;&gt;&lt;b&gt;');
  });

  it('a log path that leaves the run is not linked', () => {
    const outside = networkOf(withNetwork([net({ requestLog: '../x.json' })]));
    expect(outside).not.toContain('href="../x.json"');
    expect(outside).not.toContain('href="x.json"');
    expect(outside).not.toContain('>requests</a>');
    // control: a path inside the run is linked
    expect(networkOf(withNetwork([net({ requestLog: 'requests/x.json' })]))).toContain('<a href="requests/x.json">requests</a>');
  });

  it('the Network tab of a 300-route crawl stays within its share', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'network')).toBeLessThan(TAB_BUDGET_KB.network);
    expect(tab(html, 'network').match(/<tr data-w="/g)).toHaveLength(900); // control: every page pass has its row
  });
});
