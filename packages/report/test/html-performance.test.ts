import { describe, expect, it } from 'vitest';
import type { Finding, Report } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import type { ReportExtras } from '../src/html/extras';
import { flagBox } from '../src/html/parts';
import { dataValues, finding, PERF, report, textOf } from './helpers';
import { performanceOf, loaded, rowsOf, cellsOf, auditsOf, budgetsOf, perfFinding, advice, pass, withPages, networkPage, times, perfTip, slow, GATE_LINE, ADVISORY_LINE, DEV_SERVER_LINE, verdictBlock, performanceTab, NOTHING_OVER } from './html-performance-shared';

describe('the Performance tab, the Audits panel', () => {
  it('audits are grouped by rule, in the order they first appear, without suppressed findings', () => {
    const findings = [
      advice('large-js', { route: '/a' }),
      advice('heavy-page', { route: '/b' }),
      perfFinding('large-js', 409_600, 307_200, 'bytes', { route: '/c' }),
      advice('unused-js', { route: '/d', status: 'suppressed', gating: false }),
      finding({ source: 'overflow', details: { ruleId: 'not-a-perf-rule' } }),
    ];
    const rows = rowsOf(auditsOf(report(findings)));
    expect(rows).toHaveLength(2);
    const [first, second] = rows.map(cellsOf);
    expect(first?.[0]).toBe(`${flagBox('B', 'advisory')} <code>large-js</code>`);
    expect(first?.[1]).toBe('2');
    expect(second?.[0]).toBe(`${flagBox('B', 'advisory')} <code>heavy-page</code>`);
    expect(second?.[1]).toBe('1');
    // control: the suppressed audit and the finding of another check are in the report, and in no row
    const html = auditsOf(report(findings));
    expect(html).not.toContain('unused-js');
    expect(html).not.toContain('not-a-perf-rule');
  });

  it('the worst finding of an audit is the one furthest over its threshold', () => {
    const findings = [advice('large-js', { route: '/a' }), perfFinding('large-js', 409_600, 307_200, 'bytes', { route: '/b' })];
    const cells = cellsOf(rowsOf(auditsOf(report(findings)))[0] ?? '');
    expect(cells[3]).toBe('600 KB of 300 KB');
    // the band is drawn on the audit's own threshold: 614,400 over 307,200 puts the value past the range
    expect(cells[2]).toBe('<i style="width:41.7%"></i><b class="h" style="left:83.3%"></b>');
    // control: the order of the findings does not decide it
    const reversed = cellsOf(rowsOf(auditsOf(report([...findings].reverse())))[0] ?? '');
    expect(reversed[3]).toBe('600 KB of 300 KB');
  });

  it.each([
    ['ms', 1500, 1000, '1.5 s of 1.0 s'],
    ['percent', 61, 60, '61 % of 60 %'],
    ['ratio', 2.6, 4, '2.6x of 4x'],
    ['px', 1200, 900, '1200 px of 900 px'],
    ['count', 52, 40, '52 of 40'],
    ['score', 0.35, 0.25, '0.35 of 0.25'],
    ['bytes', 1_153_434, 307_200, '1.1 MB of 300 KB'],
  ])('each unit is written in its own form (%s)', (unit, actual, threshold, text) => {
    const cells = cellsOf(rowsOf(auditsOf(report([perfFinding('some-rule', actual, threshold, unit)])))[0] ?? '');
    expect(cells[3]).toBe(text);
  });

  it.each([
    ['no actual or threshold', { ruleId: 'large-js' }],
    ['a threshold of 0', { ruleId: 'large-js', actual: 5, threshold: 0, unit: 'count' }],
    ['a value that is not a number', { ruleId: 'large-js', actual: 'many', threshold: 40, unit: 'count' }],
  ])('a finding with %s has no Worst cell, no band and no NaN', (_label, details) => {
    const html = auditsOf(report([advice('large-js', { details })]));
    const cells = cellsOf(rowsOf(html)[0] ?? '');
    expect(cells[1]).toBe('1');
    expect(cells[2]).toBe('');
    expect(cells[3]).toBe('');
    expect(html).not.toMatch(/NaN|undefined|Infinity/);
  });

  it('the Routes cell links the perf findings and counts the distinct routes', () => {
    const many = rowsOf(auditsOf(report([advice('large-js', { route: '/a' }), advice('large-js', { route: '/b' }), perfFinding('large-js', 1, 2, 'count', { route: '/a' })])));
    expect(cellsOf(many[0] ?? '')[4]).toBe('<a href="#findings" data-check="perf">2 routes</a>');
    const one = rowsOf(auditsOf(report([advice('large-js', { route: '/a' })])));
    expect(cellsOf(one[0] ?? '')[4]).toBe('<a href="#findings" data-check="perf">1 route</a>');
  });

  it('a slow page or request is a row of the slow panel and not an audit, which would read as advice that never gates', () => {
    const findings = [slow('slow-load', 'fail', { gating: true }), slow('slow-request', 'warn'), advice('large-js')];
    const rows = rowsOf(auditsOf(report(findings)));
    expect(rows).toHaveLength(1);
    expect(cellsOf(rows[0] ?? '')[0]).toContain('large-js');
    expect(auditsOf(report(findings))).not.toMatch(/slow-load|slow-request/);
    // control: the same findings are rows of the slow panel
    expect(dataValues(performanceOf(report(findings)), 'slow').sort()).toEqual(['load', 'request']);
  });

  it('a run with no perf finding says so, and only advice counts', () => {
    const none = auditsOf(report([]));
    expect(none).toContain('<p>No performance advice in this run.</p>');
    expect(rowsOf(none)).toHaveLength(0);
    // a budget finding is not advice
    expect(auditsOf(report([perfFinding('budget-lcp', 2600, 2000, 'ms', { severity: 'medium' })]))).toContain('<p>No performance advice in this run.</p>');
    // control: one audit and the sentence is gone
    expect(auditsOf(report([advice('large-js')]))).not.toContain('No performance advice');
  });

  it('the panel says it is advice and never gating', () => {
    expect(auditsOf(report([advice('large-js')]))).toContain('<p class="muted">Advice from the perf check. Advisory only; never gating.</p>');
  });

  it('text from a finding is escaped', () => {
    const html = auditsOf(report([advice('<img src=x onerror=alert(1)>', { route: '/<script>' })]));
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('a PASS run with advisory audits has no C flag', () => {
    const findings = Array.from({ length: 20 }, (_, i) => advice('large-js', { route: `/r${i}` }));
    const run = report(findings);
    expect(run.summary.exitCode).toBe(0);
    const html = performanceOf(run);
    expect(html).not.toContain('flag-c');
    // control: the audits are on the page, with their advisory flag
    expect(html).toContain('flag-b');
  });
});

describe('the Performance tab, the Budgets panel', () => {
  const specs = [{ route: '/products', budgets: { lcpMs: 100 } }];
  const at = (lcpMs: number, findings: Finding[] = [], extras: ReportExtras = { specs, perf: PERF }): string =>
    performanceOf(report(findings, { pages: [{ ...report().pages[0]!, metrics: { lcpMs } }] }), extras);

  it('a budget row is flagged H when it is over and advisory, C when it gates, and not at the limit', () => {
    expect(at(100)).not.toMatch(/flag-[hc]/);
    expect(at(101)).toContain('flag-h');
    const gating = perfFinding('budget-lcp', 120, 100, 'ms', { gating: true, severity: 'medium' });
    expect(at(120, [gating])).toContain('<span class="flag flag-c" title="over a gating budget">');
    // control: the same finding that does not gate is an H, and the page of a run that does not gate has no C
    const advisory = perfFinding('budget-lcp', 120, 100, 'ms', { severity: 'medium' });
    expect(at(120, [advisory])).not.toContain('flag-c');
    expect(at(120, [advisory])).toContain('flag-h');
  });

  it('a budget row says the route, the budget, the value and the limit', () => {
    const rows = rowsOf(budgetsOf(report([], { pages: [{ ...report().pages[0]!, metrics: { lcpMs: 101 } }] }), { specs }));
    expect(rows).toHaveLength(1);
    const cells = cellsOf(rows[0] ?? '');
    expect(cells[0]).toBe('<code>/products</code>');
    expect(cells[1]).toBe('LCP');
    expect(cells[3]).toBe('101 ms');
    expect(cells[4]).toBe(flagBox('H', 'above the reference range'));
    expect(cells[5]).toBe('100 ms');
    // the band is drawn against the budget: 100 of 121.2 is the range, the value sits past it
    expect(cells[2]).toBe('<i style="width:82.5%"></i><b class="h" style="left:83.3%"></b>');
  });

  it('one row per route and budget key, in the order of the spec', () => {
    const run = withPages([pass('/a', 1440, { lcpMs: 900, cls: 0.2 }), pass('/b', 1440, { lcpMs: 3000, cls: 0 })]);
    const extras: ReportExtras = {
      specs: [
        { route: '/a', budgets: { requests: 40, cls: 0.1, lcpMs: 1000, transferKb: 2000 } },
        { route: '/b', purpose: 'a spec without a budget' },
      ],
      network: { pages: [networkPage('/a', 1440, { requests: 52, transferBytes: 1_153_434 })], notAnalyzed: [] },
    };
    const rows = rowsOf(budgetsOf(run, extras)).map(cellsOf);
    expect(rows.map((c) => [c[0], c[1], c[3], c[5]])).toEqual([
      ['<code>/a</code>', 'LCP', '900 ms', '1.0 s'],
      ['<code>/a</code>', 'CLS', '0.2', '0.1'],
      ['<code>/a</code>', 'Transfer', '1.1 MB', '2.0 MB'],
      ['<code>/a</code>', 'Requests', '52', '40'],
    ]);
    // within the limit: no flag. Over it: the flag is in that row only
    expect(rows.map((c) => c[4] !== '')).toEqual([false, true, false, true]);
  });

  it('a spec of a route the run did not visit has no budget row', () => {
    // the extras hold every spec of the project; a run that changed one route has a page pass for that route only
    const run = withPages([pass('/visited', 1440, { lcpMs: 900, cls: 0 })]);
    const specs = [{ route: '/elsewhere', budgets: { lcpMs: 500 } }, { route: '/visited', budgets: { lcpMs: 1000 } }];
    expect(rowsOf(budgetsOf(run, { specs })).map((r) => cellsOf(r)[0])).toEqual(['<code>/visited</code>']);
    // with no visited route among the specs, the table is empty and says so
    expect(budgetsOf(run, { specs: [{ route: '/elsewhere', budgets: { lcpMs: 500 } }] })).toContain('<p>No budgets are set for the routes of this run.</p>');
  });

  it('the value is the finding of that route, else the worst page width', () => {
    // a budget is checked at every width (checks.md): with no finding, no width is over, and the row shows the closest one
    const run = withPages([pass('/a', 375, { lcpMs: 95 }), pass('/a', 1440, { lcpMs: 90 }), pass('/a', 1920, { lcpMs: 2, cls: 0 }, { kind: 'flows' })]);
    const extras: ReportExtras = { specs: [{ route: '/a', budgets: { lcpMs: 100 } }] };
    expect(cellsOf(rowsOf(budgetsOf(run, extras))[0] ?? '')[3]).toBe('95 ms');
    expect(rowsOf(budgetsOf(run, extras)).join('')).not.toContain('flag-');
    // the widest alone is not what is shown: with the widths the other way round the worst is the wide one
    const wider = withPages([pass('/a', 375, { lcpMs: 90 }), pass('/a', 1440, { lcpMs: 95 })]);
    expect(cellsOf(rowsOf(budgetsOf(wider, extras))[0] ?? '')[3]).toBe('95 ms');
    // a finding of the route names the value the check saw
    const found = perfFinding('budget-lcp', 120, 100, 'ms', { route: '/a', severity: 'medium' });
    const withFinding = withPages(run.pages, [found]);
    expect(cellsOf(rowsOf(budgetsOf(withFinding, extras))[0] ?? '')[3]).toBe('120 ms');
    // a finding of another route does not
    const other = withPages(run.pages, [perfFinding('budget-lcp', 120, 100, 'ms', { route: '/other', severity: 'medium' })]);
    expect(cellsOf(rowsOf(budgetsOf(other, extras))[0] ?? '')[3]).toBe('95 ms');
  });

  it('the request budget shows the worst width of the request-log summary, not the first or the widest', () => {
    const run = withPages([pass('/a', 375, { lcpMs: 1 }), pass('/a', 1440, { lcpMs: 1 })]);
    const extras: ReportExtras = {
      specs: [{ route: '/a', budgets: { requests: 40 } }],
      network: { pages: [networkPage('/a', 375, { requests: 38 }), networkPage('/a', 1440, { requests: 12 })], notAnalyzed: [] },
    };
    expect(cellsOf(rowsOf(budgetsOf(run, extras))[0] ?? '')[3]).toBe('38');
  });

  it('the budget table says whether budgets gate', () => {
    const gating = perfFinding('budget-lcp', 120, 100, 'ms', { gating: true, severity: 'medium' });
    const text = (r: Report, extras?: ReportExtras): string => budgetsOf(r, extras);
    expect(text(report([]), { perf: { ...PERF, gateBudgets: true } })).toContain(GATE_LINE);
    expect(text(report([]), { perf: PERF })).toContain(ADVISORY_LINE);
    // the config is the answer when it is known: a gating finding does not turn the line round
    expect(text(report([gating]), { perf: PERF })).toContain(ADVISORY_LINE);
    expect(text(report([gating]), { perf: PERF })).not.toContain(GATE_LINE);
    // unknown: a budget finding that gates says it
    expect(text(report([gating]))).toContain(GATE_LINE);
  });

  it('a --dev-server run says that budgets do not gate, whatever the config says', () => {
    const devRun = (): Report => ({ ...report([]), run: { ...report([]).run, devServer: true } });
    const on = { perf: { ...PERF, gateBudgets: true } };
    expect(budgetsOf(devRun(), on)).toContain(DEV_SERVER_LINE);
    expect(budgetsOf(devRun(), on)).not.toContain(GATE_LINE);
    // control: the same config on a run that is not a dev-server run says that budgets gate
    expect(budgetsOf(report([]), on)).toContain(GATE_LINE);
    expect(budgetsOf(report([]), on)).not.toContain(DEV_SERVER_LINE);
  });

  it.each([
    ['no finding and no extras', report([]), undefined],
    ['an advisory budget finding and no extras', report([perfFinding('budget-lcp', 120, 100, 'ms', { severity: 'medium' })]), undefined],
    ['an advisory budget finding and specs but no perf settings', report([perfFinding('budget-lcp', 120, 100, 'ms', { severity: 'medium' })]), { specs: [] }],
  ])('the budget table says neither sentence when it is unknown and nothing gates (%s)', (_label, run, extras) => {
    const html = budgetsOf(run, extras);
    expect(html).not.toContain(GATE_LINE);
    expect(html).not.toContain(ADVISORY_LINE);
  });

  it('without spec facts the budget rows come from the budget findings', () => {
    const rows = rowsOf(budgetsOf(report([perfFinding('budget-requests', 52, 40, 'count', { severity: 'medium' })])));
    expect(rows).toHaveLength(1);
    const cells = cellsOf(rows[0] ?? '');
    expect(cells[0]).toBe('<code>/products</code>');
    expect(cells[1]).toBe('Requests');
    expect(cells[3]).toBe('52');
    expect(cells[4]).toContain('flag-h');
    expect(cells[5]).toBe('40');
    expect(rows[0]).not.toContain('flag-c');
  });

  it('a budget with no measured value reads not measured or not recorded', () => {
    const run = report([], { pages: [{ ...report().pages[0]!, metrics: { lcpMs: null } }] });
    const extras: ReportExtras = { specs: [{ route: '/products', budgets: { lcpMs: 1000, requests: 40 } }] };
    const rows = rowsOf(budgetsOf(run, extras)).map(cellsOf);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.[1]).toBe('LCP');
    expect(rows[0]?.[3]).toBe('not measured');
    expect(rows[1]?.[1]).toBe('Requests');
    expect(rows[1]?.[3]).toBe('not recorded');
    expect(budgetsOf(run, extras)).not.toContain('flag-');
    expect(budgetsOf(run, extras)).not.toMatch(/\b0 KB\b|>0</);
  });

  it('no budgets, said two ways', () => {
    expect(budgetsOf(report([]), { specs: [] })).toContain('<p>No budgets are set for the routes of this run.</p>');
    expect(budgetsOf(report([]), { specs: [{ route: '/products', purpose: 'no budget here' }] })).toContain('<p>No budgets are set for the routes of this run.</p>');
    expect(budgetsOf(report([]))).toContain('<p>No budget results in this report.</p>');
    // control: a table has neither sentence
    const withRow = budgetsOf(report([]), { specs: [{ route: '/products', budgets: { requests: 40 } }] });
    expect(withRow).not.toContain('No budget');
  });
});

describe('the Performance tab, the verdict', () => {
  it('the verdict counts findings and adds up', () => {
    const findings = [slow('slow-load', 'fail', { route: '/a', gating: true }), ...times(9, (i) => perfTip({ route: `/r${i % 8}` }, i))];
    const html = performanceTab(report(findings));
    expect(dataValues(html, 'part').filter((v) => v === 'perf-verdict')).toHaveLength(1);
    expect(textOf(verdictBlock(html))).toContain('1 limit exceeded, 9 tips, on 9 routes');
    expect(textOf(verdictBlock(html))).toContain(COPY.performance.verdict({ exceeded: 1, tips: 9, routes: 9 }));
  });

  it('a finding that is ignored, and a finding of another check, are in no count', () => {
    const findings = [perfTip({ route: '/x' }, 0), perfTip({ route: '/y', status: 'suppressed' }, 1), finding({ source: 'overflow', route: '/z' })];
    expect(textOf(verdictBlock(performanceTab(report(findings))))).toContain('0 limits exceeded, 1 tip, on 1 route');
  });

  it('a vitals finding is a tip, and a budget finding that gates is a limit exceeded', () => {
    const vitals = finding({ id: 'v1', fingerprint: 'v1'.padEnd(64, '0'), source: 'vitals', gating: false, severity: 'medium', route: '/v' });
    const budget = perfFinding('budget-lcp', 2600, 2000, 'ms', { gating: true, severity: 'medium', route: '/b' });
    expect(textOf(verdictBlock(performanceTab(report([vitals, budget]))))).toContain('1 limit exceeded, 1 tip, on 2 routes');
  });

  it('a run with nothing over a limit says no page or request went over the fail limit, and the block is ok', () => {
    const block = verdictBlock(performanceTab(report([perfTip()], loaded())));
    expect(textOf(block)).toContain(COPY.performance.verdictOk(undefined));
    expect(textOf(block)).not.toContain(COPY.performance.verdictBad);
    expect(block).toContain('data-state="ok"');
  });

  it('a run that recorded no page load time does not say that nothing went over a limit (the Overview says "not measured" for the same run)', () => {
    const block = textOf(verdictBlock(performanceTab(report([perfTip()]))));
    expect(block).not.toContain(NOTHING_OVER);
    expect(block).toContain(COPY.performance.verdict({ exceeded: 0, tips: 1, routes: 1 })); // the counts of findings are true either way
    expect(textOf(performanceTab(report([perfTip()])))).toContain(COPY.performance.slowNotMeasured);
    expect(textOf(performanceTab(report([perfTip()])))).not.toContain('No page or request');
  });

  it('a slow page that fails the run says the run fails, and the block is bad', () => {
    const block = verdictBlock(performanceTab(report([slow('slow-load', 'fail', { gating: true })])));
    expect(textOf(block)).toContain(COPY.performance.verdictBad);
    expect(textOf(block)).not.toContain(NOTHING_OVER);
    expect(block).toContain('data-state="bad"');
  });

  it('a fail-band slow page that does not gate (a dev server) claims neither that nothing went over the limit nor that the run fails', () => {
    const block = textOf(verdictBlock(performanceTab(report([slow('slow-load', 'fail', { gating: false })]))));
    expect(block).not.toContain(NOTHING_OVER);
    expect(block).not.toContain(COPY.performance.verdictBad);
    expect(block).toContain(COPY.performance.verdict({ exceeded: 0, tips: 1, routes: 1 }));
  });

  it('a budget that gates is a limit exceeded, but it does not say that a page or request went over the fail limit', () => {
    const block = textOf(verdictBlock(performanceTab(report([perfFinding('budget-lcp', 2600, 2000, 'ms', { gating: true, severity: 'medium' })]))));
    expect(block).toContain('1 limit exceeded');
    expect(block).not.toContain(COPY.performance.verdictBad);
    expect(block).not.toContain(NOTHING_OVER);
  });

  it('the tab no longer says that no performance finding fails a run, and says what does', () => {
    const run = report([slow('slow-load', 'fail', { gating: true }), slow('slow-request', 'warn'), advice('large-js')]);
    const text = textOf(performanceTab(run, { perf: { ...PERF, gateBudgets: true } }));
    expect(text).not.toMatch(/never (gates|fails)|no .* fails a run/i);
    expect(text).toContain('Over 10 s on your own site fails the run');
    // control: the pattern reads the sentences the old tab had
    expect('Nothing here never fails a run; no performance finding fails a run').toMatch(/never (gates|fails)|no .* fails a run/i);
  });
});

describe('the Performance tab, slow pages and requests', () => {
  const slowOf = (findings: Finding[], run?: Partial<Report>): string => performanceTab(report(findings, run));

  it('a slow request sits under the slow load of its page', () => {
    const html = slowOf([slow('slow-load', 'fail', { route: '/a' }), slow('slow-request', 'fail', { route: '/a' })]);
    expect(dataValues(html, 'slow')).toEqual(['load', 'request']);
    expect(html.match(/data-under-load/g)).toHaveLength(1);
    // the request is inside the element of the load
    const load = /<li data-slow="load"[\s\S]*?<\/li><\/ul><\/li>/.exec(html)?.[0] ?? '';
    expect(load).toContain('data-slow="request"');
  });

  it('a slow request of another page than the slow load is not put under it', () => {
    const html = slowOf([slow('slow-load', 'fail', { route: '/a' }), slow('slow-request', 'fail', { route: '/b' })]);
    expect(dataValues(html, 'slow').sort()).toEqual(['load', 'request']);
    expect(html).not.toContain('data-under-load');
  });

  it('a slow request of the same page at another screen size is not put under the slow load', () => {
    const html = slowOf([slow('slow-load', 'fail', { route: '/a', viewports: [375] }), slow('slow-request', 'fail', { route: '/a', viewports: [1440] })]);
    expect(dataValues(html, 'slow').sort()).toEqual(['load', 'request']);
    expect(html).not.toContain('data-under-load');
  });

  it('a slow request with no slow load stands alone', () => {
    const html = slowOf([slow('slow-request', 'warn', { route: '/b' })]);
    expect(dataValues(html, 'slow')).toEqual(['request']);
    expect(html).not.toContain('data-under-load');
  });

  it('a slow request with no slow load is a top row of the list, with its page, and not a nested one', () => {
    const html = slowOf([slow('slow-request', 'warn', { route: '/b' })]);
    const row = /<ul class="slowlist">(<li data-slow="request" data-band="warn"[\s\S]*?<\/li>)<\/ul>/.exec(html)?.[1] ?? '';
    expect(row).toContain('/b');
    expect(textOf(row)).toContain('GET /api/feed took 6.2 s (over 5 s)');
    expect(row).not.toContain('class="nest"');
    // control: a request under a slow load is inside the nested list, not a top row
    const nested = slowOf([slow('slow-load', 'fail', { route: '/a' }), slow('slow-request', 'fail', { route: '/a' })]);
    expect(/<ul class="slowlist"><li data-slow="request"/.test(nested)).toBe(false);
  });

  it.each([
    [{ pending: true }, 'data-pending'],
    [{ otherSite: true }, 'data-other-site'],
  ] as const)('a slow request with %o is marked', (over, mark) => {
    expect(slowOf([slow('slow-request', 'warn', over)])).toContain(mark);
  });

  it('a finished slow request on the own site has neither mark (control)', () => {
    expect(slowOf([slow('slow-request', 'warn')])).not.toMatch(/data-pending|data-other-site/);
  });

  it('a load row says the time and the limit it went over, in seconds, and the screen sizes', () => {
    const pages = [375, 768, 1440].map((w) => pass('/a', w, { lcpMs: 100, cls: 0 }));
    const html = slowOf([slow('slow-load', 'fail', { route: '/a', viewports: [375, 768, 1440] })], { pages });
    expect(textOf(html)).toContain(COPY.performance.slowLoad('12.4 s', '10 s'));
    expect(textOf(html)).toContain('Page took 12.4 s to load (over 10 s)');
    expect(textOf(html)).toContain(COPY.widths([375, 768, 1440], [375, 768, 1440]));
  });

  it('a request row says what was asked, how long it took and the limit; a request that never finished says so', () => {
    const done = textOf(slowOf([slow('slow-request', 'warn', { actual: 7000 })]));
    expect(done).toContain(COPY.performance.slowRequest('GET /api/feed', '7 s', '5 s'));
    expect(done).toContain('GET /api/feed took 7 s (over 5 s)');
    const open = textOf(slowOf([slow('slow-request', 'warn', { pending: true, actual: 11_000 })]));
    expect(open).toContain(COPY.performance.slowPending('GET /api/feed', '10 s'));
    expect(open).toContain(COPY.performance.slowNeverFinished);
  });

  it('a row that fails the run says so, and a row of the same band that does not gate does not', () => {
    // the list of rows only: the intro above it says that over 10 s fails the run
    const rowsOfSlow = (findings: Finding[]): string => textOf(/<ul class="slowlist">[\s\S]*<\/ul>/.exec(slowOf(findings))?.[0] ?? '');
    const fails = rowsOfSlow([slow('slow-load', 'fail', { gating: true })]);
    expect(fails).toContain(COPY.performance.slowFails);
    const dev = rowsOfSlow([slow('slow-load', 'fail', { gating: false })]);
    expect(dev).not.toContain(COPY.performance.slowFails);
    expect(dev).toContain(COPY.performance.slowWarning);
  });

  it('a request of another site says that it does not fail the run', () => {
    expect(textOf(slowOf([slow('slow-request', 'warn', { otherSite: true })]))).toContain(COPY.performance.slowOtherSite);
    expect(textOf(slowOf([slow('slow-request', 'warn')]))).not.toContain(COPY.performance.slowOtherSite);
  });

  it('a request to an own API origin is never said to be another site, at 6 s or at 12 s', () => {
    // the check judges `perf.apiOrigins` as the app's own: no "another site" in its message, and a fail at 12 s
    const apiUrl = 'https://api.shop.test/feed';
    const slowApi = slowOf([slow('slow-request', 'warn', { url: apiUrl, actual: 6000 })]);
    expect(slowApi).toContain('data-slow="request"');
    expect(slowApi).not.toContain('data-other-site');
    expect(textOf(slowApi)).not.toContain(COPY.performance.slowOtherSite);
    // the dev-server case: band fail, not gating, an own API origin
    const devFail = slowOf([slow('slow-request', 'fail', { url: apiUrl, gating: false })]);
    expect(devFail).toContain('data-band="fail"');
    expect(devFail).not.toContain('data-other-site');
    expect(textOf(devFail)).not.toContain(COPY.performance.slowOtherSite);
  });

  it('a warn row past 10 s whose message does not name another site is not said to be one (a raised perf.slowFailMs)', () => {
    const html = slowOf([slow('slow-request', 'warn', { actual: 12_400 })]);
    expect(html).toContain('data-slow="request"');
    expect(html).not.toContain('data-other-site');
  });

  it('a request of another site is marked and still has the band the check gave it', () => {
    const html = slowOf([slow('slow-request', 'warn', { otherSite: true })]);
    expect(html).toContain('data-other-site');
    expect(html).toContain('data-band="warn"');
    expect(textOf(html)).toContain('GET /api/feed took 12.4 s');
  });

  it('a run with no slow finding says that no page or request was slow, with no number, and has no row', () => {
    const html = slowOf([advice('large-js')], loaded());
    expect(textOf(html)).toContain(COPY.performance.slowNone(undefined));
    expect(dataValues(html, 'slow')).toEqual([]);
    // an ignored slow finding is no row
    expect(dataValues(slowOf([{ ...slow('slow-load', 'fail'), status: 'suppressed' }]), 'slow')).toEqual([]);
  });

  it('the text of a request is escaped', () => {
    const hostile = { ...slow('slow-request', 'warn'), message: 'GET /<img src=x onerror=alert(1)> took 7.0 s (over 5 s)' };
    const html = slowOf([hostile]);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
