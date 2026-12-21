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

  it('a failed row shows where, the first failed call and the link to the request log', () => {
    const row = failedRow({ failedCount: 1, failed: [call({ path: '/api/x', status: 500 })] });
    expect(row).toContain('<code>/products</code>');
    expect(row).toContain('at 375 px');
    expect(row).toContain('<code>GET /api/x</code> returned 500');
    expect(row).toContain('<a href="requests/products@375.json">');
    expect(row).not.toContain('more in the request log');
  });

  it('a failed row lists the first failed call and counts the rest', () => {
    const failed = [call({ path: '/api/x', status: 500 }), call({ method: 'POST', path: '/api/y', status: undefined, failure: 'net::ERR_FAILED' }), call({ path: '/api/z', status: 404 })];
    const row = failedRow({ failedCount: 5, failed });
    expect(row).toContain('<code>GET /api/x</code> returned 500');
    expect(row).not.toContain('/api/y');
    expect(row).not.toContain('/api/z');
    expect(textOf(row)).toContain('and 4 more in the request log');
    // boundary: one more failed call than the row lists
    expect(textOf(failedRow({ failedCount: 2, failed }))).toContain('and 1 more in the request log');
    // a call with no status says what the browser reported
    expect(failedRow({ failedCount: 1, failed: failed.slice(1, 2) })).toContain('<code>POST /api/y</code> net::ERR_FAILED');
  });

  it('a path over 36 characters is cut to 35 and an ellipsis; 36 is shown whole', () => {
    const exact = `/api/${'a'.repeat(31)}`;
    expect(exact).toHaveLength(36);
    expect(failedRow({ failed: [call({ path: exact, status: 500 })] })).toContain(`<code>GET ${exact}</code>`);
    expect(failedRow({ failed: [call({ path: `${exact}c`, status: 500 })] })).toContain(`<code>GET ${exact.slice(0, 35)}…</code>`);
    // a cut never splits a surrogate pair: 37 code points
    const pair = `${'a'.repeat(34)}\u{1F600}bb`;
    expect(failedRow({ failed: [call({ path: pair, status: 500 })] })).toContain(`<code>GET ${'a'.repeat(34)}\u{1F600}…</code>`);
  });

  it('a failure text over 32 characters is cut to 31 and an ellipsis; 32 is shown whole; a status is never cut', () => {
    const exact = `net::ERR_${'A'.repeat(23)}`;
    expect(exact).toHaveLength(32);
    expect(failedRow({ failed: [call({ path: '/a', status: undefined, failure: exact })] })).toContain(`<code>GET /a</code> ${exact}<`);
    expect(failedRow({ failed: [call({ path: '/b', status: undefined, failure: `${exact}C` })] })).toContain(`<code>GET /b</code> ${exact.slice(0, 31)}…<`);
    expect(failedRow({ failed: [call({ path: '/s', status: 503, failure: 'B'.repeat(200) })] })).toContain('<code>GET /s</code> returned 503');
  });

  it('text of a request log is escaped', () => {
    const html = networkTab({
      run: report([]),
      extras: {
        network: {
          pages: [net({ route: '/<img src=x onerror=1>', failedCount: 1, failed: [call({ path: '/<img src=x onerror=1>', status: undefined, failure: '"><b>' })] })],
          notAnalyzed: [{ route: '/<img src=x onerror=1>', viewport: 375, reason: '"><b>' }],
        },
        perf: PERF,
      },
    });
    expect(html).toContain('&lt;img src=x onerror=1&gt;');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&quot;&gt;&lt;b&gt;');
  });

  it('a log path that leaves the run is not linked', () => {
    const outside = failedRow({ requestLog: '../x.json' });
    expect(outside).not.toContain('href=');
    // control: a path inside the run is linked
    expect(failedRow({ requestLog: 'requests/x.json' })).toContain('<a href="requests/x.json">');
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
