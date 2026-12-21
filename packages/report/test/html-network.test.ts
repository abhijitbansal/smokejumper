import type { Finding, Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { COPY } from '../src/html/copy';
import type { NetworkCall, NetworkPage, PerfConfigFacts, ReportExtras } from '../src/html/extras';
import { renderHtml } from '../src/index';
import { dataValues, finding, panelHints, PERF, report, tab, textOf } from './helpers';
import { crawlExtras, crawlReport, tabKb, TAB_BUDGET_KB } from './size-fixture';

const call = (over: Partial<NetworkCall> = {}): NetworkCall => ({ method: 'GET', path: '/api/plans?currency=eur', status: 200, ms: 900, transferBytes: 4096, ...over });

/** One page pass of `/products` at 375: 31 requests, 1,153,434 bytes, no failure. */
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

/** A perf finding of one rule on its own route, never grouped with another. */
function perfFinding(n: number, ruleId: string, over: Partial<Finding> = {}, details: Record<string, unknown> = {}): Finding {
  const id = `perf${ruleId.length}${String(n).padStart(7, '0')}`;
  return finding({
    id, fingerprint: id.padEnd(64, 'a'), groupKey: id.padEnd(64, 'b'), source: 'perf', severity: 'low', gating: false, status: 'new',
    route: `/page-${n}`, viewports: [375], message: `GET /api/item-${n} took 2300 ms (over ${PERF.slowApiMs} ms)`,
    details: { ruleId, actual: 2300, threshold: PERF.slowApiMs, unit: 'ms', ...details }, ...over,
  });
}

interface Shape {
  ok?: number;
  failed?: number;
  slowApi?: number;
}

/** A run of one page pass: `ok` requests that went well, `failed` that failed, and `slowApi` calls the perf check judged slow. */
function networkWith({ ok = 0, failed = 0, slowApi = 0 }: Shape, perf: PerfConfigFacts | null = PERF, extra: Finding[] = []): { run: Report; extras: ReportExtras } {
  const calls = Array.from({ length: Math.min(failed, 3) }, (_, n) => call({ path: `/api/fail-${n}`, status: 500 }));
  const page = net({ requests: ok + failed + slowApi, failedCount: failed, failed: calls });
  const findings = [...Array.from({ length: slowApi }, (_, n) => perfFinding(n, 'slow-api')), ...extra];
  return { run: report(findings), extras: { network: { pages: [page], notAnalyzed: [] }, ...(perf === null ? {} : { perf }) } };
}
const networkTab = ({ run, extras }: { run: Report; extras: ReportExtras }): string => tab(renderHtml(run, extras), 'network');
const rowsOf = (html: string): string[] => html.match(/<li data-net-row="[^"]*">[\s\S]*?<\/li>/g) ?? [];
const onlyRow = (shape: Shape): string => {
  const rows = rowsOf(networkTab(networkWith(shape)));
  expect(rows).toHaveLength(1);
  return rows[0] as string;
};
const failedPage = (over: Partial<NetworkPage>): { run: Report; extras: ReportExtras } => ({ run: report([]), extras: { network: { pages: [net({ failedCount: 1, ...over })], notAnalyzed: [] }, perf: PERF } });
const failedRow = (over: Partial<NetworkPage>): string => {
  const rows = rowsOf(networkTab(failedPage(over)));
  expect(rows).toHaveLength(1);
  return rows[0] as string;
};

describe('the Network tab', () => {
  it('lists problem rows only', () => {
    const html = networkTab(networkWith({ ok: 40, failed: 1, slowApi: 2 }));
    expect(dataValues(html, 'net-row')).toEqual(['failed', 'slow-api', 'slow-api']);
    expect(dataValues(html, 'part')).toContain('network-problems');
    expect(dataValues(html, 'part')).not.toContain('network-clear');
  });

  it('with no problem the tab says so and keeps the totals', () => {
    const html = networkTab(networkWith({ ok: 40 }));
    expect(dataValues(html, 'part')).toContain('network-clear');
    expect(dataValues(html, 'part')).not.toContain('network-problems');
    expect(dataValues(html, 'net-row')).toEqual([]);
    expect(textOf(html)).toContain(COPY.network.totals(1, '40', '1.1 MB'));
  });

  it('the slow-call row names the limit the run judged by, and the limits line the config now in force', () => {
    // the run judged at 1000 ms (the finding's own threshold), then the config was raised to 1500 before the page was rendered again
    const run = networkWith({ slowApi: 1 }, { ...PERF, slowApiMs: 1500 });
    const text = textOf(networkTab(run));
    expect(text).toContain('took 2.3 s (the limit for a call is 1 s)');
    expect(text).not.toContain('the limit for a call is 1.5 s');
    expect(text).toContain(COPY.network.limits('1.5 s', '5 s', '10 s'));
    // control: a finding judged at 1234 ms says 1.2 s whatever the config holds
    const other = networkWith({}, PERF, [perfFinding(0, 'slow-api', {}, { threshold: 1234 })]);
    expect(textOf(networkTab(other))).toContain('took 2.3 s (the limit for a call is 1.2 s)');
  });

  it('the other two limits come from the run too', () => {
    const run = networkWith({}, { ...PERF, slowWarnMs: 3000, slowFailMs: 8000 });
    expect(textOf(networkTab(run))).toContain(COPY.network.limits('1 s', '3 s', '8 s'));
  });

  it('the warn and fail limits are the ones the Performance tab names: the findings first, then the config (R12)', () => {
    // judged at 2 s and 4 s, drawn again under a config that says 7 s and 9 s
    const judged = [perfFinding(0, 'slow-load', {}, { band: 'warn', threshold: 2000, actual: 3000 }), perfFinding(1, 'slow-request', {}, { band: 'fail', threshold: 4000, actual: 4500 })];
    const run = networkWith({}, { ...PERF, slowWarnMs: 7000, slowFailMs: 9000 }, judged);
    expect(textOf(networkTab(run))).toContain(COPY.network.limits('1 s', '2 s', '4 s'));
    expect(textOf(tab(renderHtml(run.run, run.extras), 'performance'))).toContain('Over 2 s warns. Over 4 s on your own site fails the run.');
    // control: with no finding that holds a limit, the config is the source on both tabs
    expect(textOf(networkTab(networkWith({}, { ...PERF, slowWarnMs: 7000, slowFailMs: 9000 })))).toContain(COPY.network.limits('1 s', '7 s', '9 s'));
  });

  it('a run with no recorded limits names none', () => {
    const html = networkTab(networkWith({ slowApi: 1 }, null));
    expect(textOf(html)).not.toContain('Limits used');
    expect(textOf(html)).toContain('the limit for a call is 1 s)'); // the finding holds its own limit
    expect(html).not.toMatch(/undefined|NaN/);
  });

  it('a slow request and a heavy page are rows, and an ignored one is not', () => {
    const slowRequest = perfFinding(7, 'slow-request', { message: 'GET /api/feed took 7000 ms (over 5000 ms)' }, { actual: 7000, threshold: 5000, band: 'warn' });
    const heavy = perfFinding(8, 'heavy-page', {}, { actual: 3_900_000, threshold: 3_145_728, unit: 'bytes' });
    const ignored = perfFinding(9, 'heavy-page', { status: 'suppressed' }, { actual: 3_900_000, threshold: 3_145_728, unit: 'bytes' });
    const html = networkTab(networkWith({}, PERF, [slowRequest, heavy, ignored]));
    expect(dataValues(html, 'net-row')).toEqual(['slow-request', 'heavy-page']);
    const rows = rowsOf(html);
    expect(textOf(rows[0] as string)).toContain('GET /api/feed took 7 s (over 5 s)');
    expect(textOf(rows[1] as string)).toContain(COPY.network.heavy('3.7 MB', '3.0 MB'));
  });

  it('the page weight limit is the one the finding was judged by, not the config now in force', () => {
    const heavy = perfFinding(8, 'heavy-page', {}, { actual: 3_900_000, threshold: 3_145_728, unit: 'bytes' });
    const html = networkTab(networkWith({}, { ...PERF, heavyPageKb: 5000 }, [heavy]));
    expect(textOf(html)).toContain(COPY.network.heavy('3.7 MB', '3.0 MB'));
    expect(textOf(html)).not.toContain('4.9 MB');
  });

  it('a finding with no threshold falls back to the limit the run recorded', () => {
    const heavy = perfFinding(8, 'heavy-page', {}, { actual: 1_200_000, threshold: undefined, unit: 'bytes' });
    const html = networkTab(networkWith({}, { ...PERF, heavyPageKb: 1000 }, [heavy]));
    expect(textOf(html)).toContain(COPY.network.heavy('1.1 MB', '1000 KB'));
  });

  it('the count on the tab label is the number of rows', () => {
    const run = networkWith({ ok: 4, failed: 2, slowApi: 2 });
    const html = renderHtml(run.run, run.extras);
    expect(html).toContain(`Network <span class="tab-c">${COPY.shell.tab.network(rowsOf(tab(html, 'network')).length)}</span>`);
    expect(rowsOf(tab(html, 'network'))).toHaveLength(3); // control: two failed calls on one page pass are one row
  });

  const LINK = COPY.network.log;
  /** The body rows of the first table of `html`, each as the texts of its cells. */
  const tableRows = (html: string): string[][] =>
    (/<tbody>([\s\S]*?)<\/tbody>/.exec(html)?.[1]?.match(/<tr>[\s\S]*?<\/tr>/g) ?? []).map((tr) => (tr.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/g) ?? []).map(textOf));
  const headsOf = (html: string): string[] => (/<thead>([\s\S]*?)<\/thead>/.exec(html)?.[1]?.match(/<th[^>]*>[\s\S]*?<\/th>/g) ?? []).map(textOf);
  const foldOf = (html: string, part: string): string => new RegExp(`<details data-part="${part}">[\\s\\S]*?</details>`).exec(html)?.[0] ?? '';
  const cancelled = (path: string, over: Partial<NetworkCall> = {}): NetworkCall => call({ path, resourceType: 'fetch', status: 200, failure: 'net::ERR_ABORTED', ms: 40, transferBytes: 0, ...over });

  it('a failed row shows where, the first failed call, why it failed and a link that says what the file is', () => {
    const row = failedRow({ failedCount: 1, failed: [call({ path: '/api/x', status: 500 })] });
    expect(row).toContain('<code>/products</code>');
    expect(row).toContain('at 375 px');
    expect(textOf(row)).toContain('GET /api/x status 500 Server error (500). The server answered 500: it hit an error while it answered.');
    expect(row).toContain(`<a href="requests/products@375.json">${LINK}</a>`);
    expect(LINK).toBe('All requests of this page (JSON file)');
  });

  it('the fold of a failed row holds a table of the failed requests only', () => {
    const failed = [
      call({ path: '/api/x', resourceType: 'fetch', status: 404, ms: 12, transferBytes: 2048 }),
      call({ method: 'POST', path: '/api/y', resourceType: 'xhr', status: undefined, failure: 'net::ERR_CONNECTION_REFUSED', ms: undefined, transferBytes: undefined }),
    ];
    const fold = foldOf(failedRow({ failedCount: 2, failed, slowest: [call({ path: '/api/slow-but-fine' })] }), 'net-failed');
    expect(textOf(fold)).toContain('Show the 2 failed requests');
    expect(headsOf(fold)).toEqual(['Method', 'Address', 'Type', 'Status or browser error', 'Reason', 'Time', 'Size']);
    const rows = tableRows(fold);
    expect(rows.map((r) => [r[0], r[1], r[2], r[3], r[5], r[6]])).toEqual([
      ['GET', '/api/x', 'fetch', 'status 404', '12 ms', '2 KB'],
      ['POST', '/api/y', 'xhr', 'net::ERR_CONNECTION_REFUSED', 'not recorded', 'not recorded'],
    ]);
    expect(rows[0]?.[4]).toContain('Not found (404). The server answered 404');
    expect(rows[1]?.[4]).toContain('Connection refused. Nothing accepted the connection');
    expect(fold).not.toContain('/api/slow-but-fine');
  });

  it('one failed request is "the failed request", and a cut list says how many are shown and how many are in the file', () => {
    expect(textOf(failedRow({ failedCount: 1, failed: [call({ status: 500 })] }))).toContain('Show the failed request');
    const failed = [call({ path: '/a', status: 500 }), call({ path: '/b', status: 500 }), call({ path: '/c', status: 500 })];
    const cut = textOf(failedRow({ failedCount: 5, failed }));
    expect(cut).toContain('Show 3 of the 5 failed requests');
    expect(cut).toContain('and 2 more in the file');
    // control: a whole list says neither
    const whole = textOf(failedRow({ failedCount: 3, failed }));
    expect(whole).toContain('Show the 3 failed requests');
    expect(whole).not.toContain('more in the file');
  });

  it('the row and the table show the whole address and the whole browser error', () => {
    const path = `/api/${'a'.repeat(200)}`;
    const failure = 'net::ERR_INCOMPLETE_CHUNKED_ENCODING';
    const row = failedRow({ failedCount: 1, failed: [call({ path, status: undefined, failure })] });
    expect(row).toContain(`<code>GET ${path}</code>`);
    expect(tableRows(row)[0]?.[1]).toBe(path);
    expect(tableRows(row)[0]?.[3]).toBe(failure);
  });

  it('a page pass with only cancelled requests is no problem: no row, no count, and one folded line at the end', () => {
    const run = failedPage({ failedCount: 0, cancelledCount: 2, cancelled: [cancelled('/api/a'), cancelled('/api/b', { status: undefined })] });
    const whole = renderHtml(run.run, run.extras);
    const html = tab(whole, 'network');
    expect(rowsOf(html)).toEqual([]);
    expect(whole).toContain(`Network <span class="tab-c">${COPY.shell.tab.network(0)}</span>`);
    expect(dataValues(html, 'part')).toContain('network-clear');
    const fold = foldOf(html, 'net-cancelled');
    expect(textOf(/<summary>[\s\S]*?<\/summary>/.exec(fold)?.[0] ?? '')).toBe('2 requests were cancelled by the browser. This is not a failure.');
    expect(fold).not.toContain('<details data-part="net-cancelled" open');
    expect(headsOf(fold)).toEqual(['Page', 'Method', 'Address', 'Type', 'Status or browser error', 'Reason', 'Time', 'Size']);
    const rows = tableRows(fold);
    expect(rows.map((r) => [r[0]?.startsWith('/products at 375 px'), r[2], r[4]])).toEqual([[true, '/api/a', 'status 200, net::ERR_ABORTED'], [true, '/api/b', 'net::ERR_ABORTED']]);
    expect(rows[0]?.[5]).toContain('The server answered 200, but the browser stopped the request before the whole answer had arrived (net::ERR_ABORTED).');
    expect(rows[0]?.[5]).toContain('It is not counted as a failure.');
    expect(html.indexOf('data-part="net-cancelled"')).toBeGreaterThan(html.indexOf('data-part="network-totals"'));
  });

  it('the cancelled line counts every pass, speaks of one request as one, and says how many are only in the files', () => {
    const one = failedPage({ failedCount: 0, cancelledCount: 1, cancelled: [cancelled('/api/a')] });
    expect(textOf(foldOf(networkTab(one), 'net-cancelled'))).toContain('1 request was cancelled by the browser. This is not a failure.');
    const pages = [net({ cancelledCount: 30, cancelled: [cancelled('/api/a')] }), net({ viewport: 1440, requestLog: 'requests/products@1440.json', cancelledCount: 2, cancelled: [cancelled('/api/b'), cancelled('/api/c')] })];
    const fold = foldOf(networkTab({ run: report([]), extras: { network: { pages, notAnalyzed: [] }, perf: PERF } }), 'net-cancelled');
    expect(textOf(fold)).toContain('32 requests were cancelled by the browser.');
    expect(textOf(fold)).toContain('and 29 more in the request files');
    // each page's file is linked once
    expect(fold.match(/<a href="requests\/[^"]+">/g)).toEqual(['<a href="requests/products@375.json">', '<a href="requests/products@1440.json">']);
  });

  it('cancelled requests are not in a failed row or its count, and a run with none has no line', () => {
    const both = failedPage({ failedCount: 1, failed: [call({ path: '/api/bad', status: 500 })], cancelledCount: 1, cancelled: [cancelled('/api/left')] });
    const html = networkTab(both);
    expect(rowsOf(html)).toHaveLength(1);
    expect(rowsOf(html)[0]).not.toContain('/api/left');
    expect(foldOf(html, 'net-cancelled')).not.toContain('/api/bad');
    expect(networkTab(failedPage({ failed: [call({ status: 500 })] }))).not.toContain('net-cancelled');
  });

  it('text of a request log is escaped', () => {
    const hostile = { method: '<i>M</i>', path: '/<img src=x onerror=1>', resourceType: '<u>t</u>', status: undefined, failure: '"><zz>' };
    const html = networkTab({
      run: report([]),
      extras: {
        network: {
          pages: [net({ route: '/<img src=x onerror=1>', failedCount: 1, failed: [call(hostile)], cancelledCount: 1, cancelled: [call({ ...hostile, failure: 'net::ERR_ABORTED <s>' })] })],
          notAnalyzed: [{ route: '/<img src=x onerror=1>', viewport: 375, reason: '"><zz>' }],
        },
        perf: PERF,
      },
    });
    expect(html).toContain('&lt;img src=x onerror=1&gt;');
    expect(html).toContain('&lt;i&gt;M&lt;/i&gt;');
    expect(html).toContain('&lt;u&gt;t&lt;/u&gt;');
    expect(html).toContain('&quot;&gt;&lt;zz&gt;');
    expect(html).toContain('net::ERR_ABORTED &lt;s&gt;');
    // tags the page never writes itself: one of them on the page is a text of the log that was not escaped
    for (const raw of ['<img src=x', '<zz>', '<i>M', '<u>t', '<s>']) expect(html).not.toContain(raw);
  });

  it('a log path that leaves the run is not linked', () => {
    const outside = failedRow({ requestLog: '../x.json', failed: [call({ status: 500 })] });
    expect(outside).not.toContain('href=');
    // control: a path inside the run is linked
    expect(failedRow({ requestLog: 'requests/x.json', failed: [call({ status: 500 })] })).toContain('<a href="requests/x.json">');
  });

  it('a report without a summary says so and has no row', () => {
    const html = tab(renderHtml(report()), 'network');
    expect(textOf(html)).toContain(COPY.network.noSummary);
    expect(rowsOf(html)).toEqual([]);
    expect(dataValues(html, 'part')).not.toContain('network-clear');
  });

  it('a report without a summary still lists the slow calls its findings name, and says the request logs were not read', () => {
    const html = tab(renderHtml(report([perfFinding(1, 'slow-api')])), 'network');
    expect(dataValues(html, 'net-row')).toEqual(['slow-api']);
    expect(textOf(html)).toContain(COPY.network.noSummary);
    expect(textOf(html)).not.toContain('checks made');
  });

  it('page passes that could not be analyzed are listed with the reason, beside the problem rows', () => {
    const html = networkTab({ run: report([]), extras: { network: { pages: [net()], notAnalyzed: [{ route: '/b', viewport: 1440, reason: 'request log not found' }] }, perf: PERF } });
    expect(textOf(html)).toContain(`/b ${COPY.network.notAnalyzed(1440, 'request log not found')}`);
    expect(dataValues(html, 'net-row')).toEqual([]);
    // control: nothing to list, no panel
    expect(textOf(networkTab(networkWith({ ok: 1 })))).not.toContain(COPY.network.notAnalyzedTitle);
  });

  it('every panel of the tab has its hint', () => {
    const html = networkTab({ run: report([]), extras: { network: { pages: [net()], notAnalyzed: [{ route: '/b', viewport: 1440, reason: 'no log' }] }, perf: PERF } });
    expect(panelHints(html)).toEqual({ panels: 2, hinted: 2 });
  });

  it('the Network tab of a 300-route crawl lists its failed passes and stays within its share', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'network')).toBeLessThan(TAB_BUDGET_KB.network);
    expect(dataValues(tab(html, 'network'), 'net-row')).toHaveLength(900); // control: every page pass holds failed calls, so each has its row
  });
});
