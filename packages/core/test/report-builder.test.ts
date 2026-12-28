import { describe, expect, it } from 'vitest';
import { buildReport, fingerprint, ReportSchema, type Baseline } from '../src/index';
import { build, meta, outcome, raw, spec, type Raw } from './report-builder-helpers';

describe('buildReport', () => {
  it('buildReport keeps pages[].screenshotFull', () => {
    const page = { route: '/a', url: 'http://localhost:3100/a', viewport: 375, kind: 'page' as const, status: 200, durationMs: 1, metrics: {} };
    const r = build([], [spec('a', 'approved')], null, {
      pages: [{ ...page, screenshot: 'screenshots/a@375.png', screenshotFull: 'screenshots/a@375-full.png' }, { ...page, viewport: 768 }],
    });
    expect(r.pages[0]?.screenshotFull).toBe('screenshots/a@375-full.png');
    expect(r.pages[1]).not.toHaveProperty('screenshotFull');
  });

  it('buildReport keeps pages[].lighthouse', () => {
    const page = { route: '/a', url: 'http://localhost:3100/a', viewport: 375, kind: 'page' as const, status: 200, durationMs: 1, metrics: {} };
    const lighthouse = {
      formFactor: 'mobile' as const,
      scores: { performance: 0.61, accessibility: 1, bestPractices: null, seo: 0.9 },
      opportunities: [{ id: 'render-blocking-resources', title: 'Eliminate render-blocking resources', savingsMs: 900 }],
      report: 'lighthouse/a@375.json',
    };
    const r = build([], [spec('a', 'approved')], null, { pages: [{ ...page, lighthouse }, { ...page, viewport: 768 }] });
    expect(r.pages[0]?.lighthouse).toEqual(lighthouse);
    expect(r.pages[1]).not.toHaveProperty('lighthouse');
  });

  it('merges the same fingerprint across viewports, sorted ascending', () => {
    const r = build([raw({ viewport: 1440, message: 'wide' }), raw({ viewport: 375, message: 'narrow' })]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ viewports: [375, 1440], message: 'narrow', status: 'new', gating: true });
    expect(r.summary).toMatchObject({ findings: 1, gating: 1, new: 1, exitCode: 1 });
  });

  it('keeps different targets and routes apart', () => {
    const r = build([raw(), raw({ target: 'clip:.other' }), raw({ route: '/b', specId: undefined })]);
    expect(r.findings).toHaveLength(3);
  });

  it('marks the flows of a draft spec, and no other flow', () => {
    const flow = (specId: string) => ({ specId, route: `/${specId}`, flowId: 'f', viewport: 375, status: 'failed' as const, attempts: 1, steps: [], modelCalls: 0, durationMs: 1 });
    const r = buildReport(outcome([], { flows: [flow('a'), flow('d')] }), meta, { baseline: null, specs: [spec('a', 'approved'), spec('d', 'draft')] });
    expect(r.flows.map((f) => [f.specId, f.draft])).toEqual([['a', undefined], ['d', true]]);
    expect(r.flows[0]).not.toHaveProperty('draft');
  });

  it('never gates a finding from a draft spec', () => {
    const r = build([raw()], [spec('a', 'draft')]);
    expect(r.findings[0]).toMatchObject({ status: 'new', gating: false });
    expect(r.summary).toMatchObject({ gating: 0, new: 1, exitCode: 0 });
  });

  it('an approved gating raw still gates when a draft on the same route saw it too', () => {
    const specs = [spec('a', 'approved'), spec('d', 'draft')];
    const r = build(
      [raw({ specId: 'd', viewport: 375, message: 'draft view' }), raw({ specId: 'a', viewport: 1440, message: 'approved view' })],
      specs,
    );
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ status: 'new', gating: true, viewports: [375, 1440], message: 'approved view' });
    expect(r.summary).toMatchObject({ gating: 1, exitCode: 1 });
  });

  describe('severity of a merged finding (D209)', () => {
    const specs = [spec('a', 'approved'), spec('d', 'draft')];

    it('is taken over the raws that could gate: a draft spec\'s critical raw does not raise an approved high one', () => {
      const r = build([raw({ specId: 'd', severity: 'critical' }), raw({ specId: 'a', severity: 'high', viewport: 1440 })], specs);
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true });
    });

    it('still takes the best severity among the raws that could gate (positive control)', () => {
      const r = build([raw({ specId: 'a', severity: 'medium' }), raw({ specId: 'a', severity: 'critical', viewport: 1440 })], specs);
      expect(r.findings[0]).toMatchObject({ severity: 'critical' });
    });

    it('is taken over the unsuppressed raws when none could gate', () => {
      const r = build(
        [
          raw({ specId: 'a', severity: 'critical', gating: false, suppressedBy: { pattern: '.card' } }),
          raw({ specId: 'd', severity: 'medium', viewport: 1440 }),
        ],
        specs,
      );
      expect(r.findings[0]).toMatchObject({ status: 'new', gating: false, severity: 'medium' });
    });

    it('a group of only suppressed raws still reports the best severity among them', () => {
      const r = build([
        raw({ severity: 'medium', gating: false, suppressedBy: { pattern: '.card' } }),
        raw({ severity: 'critical', gating: false, viewport: 1440, suppressedBy: { pattern: '.card' } }),
      ]);
      expect(r.findings[0]).toMatchObject({ status: 'suppressed', severity: 'critical' });
    });

    it('a group of only a draft raw keeps its own severity', () => {
      const r = build([raw({ specId: 'd', severity: 'critical' })], specs);
      expect(r.findings[0]).toMatchObject({ status: 'new', gating: false, severity: 'critical' });
    });
  });

  it('the representative evidence comes from an unsuppressed raw', () => {
    const r = build([
      raw({ viewport: 375, gating: false, message: 'suppressed view', selector: '.hidden', evidence: { screenshot: 'suppressed.png' }, suppressedBy: { pattern: '.card', reason: 'x' } }),
      raw({ viewport: 1440, message: 'live view', selector: '.live', evidence: { screenshot: 'live.png' } }),
    ]);
    expect(r.findings[0]).toMatchObject({
      status: 'new',
      gating: true,
      message: 'live view',
      selector: '.live',
      evidence: { screenshot: 'live.png' },
      viewports: [375, 1440],
    });
  });

  it('merge order does not depend on completion order', () => {
    const specs = [spec('a', 'approved'), spec('b', 'approved'), spec('d', 'draft')];
    const raws = [
      raw({ viewport: 375, specId: 'd', url: 'http://localhost:3100/a?x=2', message: 'm-d' }),
      raw({ viewport: 375, specId: 'b', url: 'http://localhost:3100/a?x=1', message: 'm-b', selector: '.b', evidence: { screenshot: 'b.png' }, request: { method: 'GET', url: 'http://localhost:3100/b', status: 500 } }),
      raw({ viewport: 375, specId: 'a', url: 'http://localhost:3100/a?x=1', message: 'm-a', selector: '.a', evidence: { screenshot: 'a.png' } }),
      raw({ viewport: 768, specId: 'a', message: 'm-768', details: { z: 1 } }),
      raw({ viewport: 1440, specId: 'a', gating: false, severity: 'low', message: 'm-1440' }),
      raw({ viewport: 1440, specId: 'a', target: 'clip:.other', severity: 'medium', message: 'other' }),
    ];
    const expected = build(raws, specs);
    const main = expected.findings.find((f) => f.message !== 'other');
    expect(main).toMatchObject({ message: 'm-a', selector: '.a', evidence: { screenshot: 'a.png' }, gating: true, viewports: [375, 768, 1440] });
    expect(expected.findings).toHaveLength(2);
    const reversed = build([...raws].reverse(), specs);
    expect(reversed).toEqual(expected);
    const rotated = build([...raws.slice(2), ...raws.slice(0, 2)], specs);
    expect(rotated).toEqual(expected);
    const interleaved = build([raws[3]!, raws[5]!, raws[1]!, raws[4]!, raws[0]!, raws[2]!], specs);
    expect(interleaved).toEqual(expected);
  });

  it('raws tied on viewport, spec, url and message still pick one representative in any order', () => {
    // the page pass and the flows pass of one spec see the same console error at the widest viewport
    const page = raw({ viewport: 1440, evidence: { screenshot: 'a@1440.png' } });
    const flows = raw({ viewport: 1440, evidence: { screenshot: 'a@1440-flows.png' } });
    const forward = build([page, flows]);
    const backward = build([flows, page]);
    expect(backward).toEqual(forward);
    expect(forward.findings[0]!.evidence).toEqual({ screenshot: 'a@1440-flows.png' });
  });

  it('raws tied on everything but selector pick the same representative in any order', () => {
    const one = raw({ selector: '.one' });
    const two = raw({ selector: '.two' });
    expect(build([two, one])).toEqual(build([one, two]));
    expect(build([two, one]).findings[0]).toMatchObject({ selector: '.one' });
  });

  it('raws tied on everything but the suppression reason give the same suppression note in any order (D209)', () => {
    const suppressed = (reason: string): Raw => raw({ gating: false, suppressedBy: { pattern: '.card', reason } });
    const one = suppressed('first reason');
    const two = suppressed('second reason');
    const forward = build([one, two]);
    expect(build([two, one])).toEqual(forward);
    expect(forward.findings[0]).toMatchObject({ status: 'suppressed', suppression: { pattern: '.card', reason: 'first reason' } });
  });

  it('raws tied on everything but the suppression pattern give the same suppression note in any order (D209)', () => {
    const suppressed = (pattern: string): Raw => raw({ gating: false, suppressedBy: { pattern } });
    const one = suppressed('.a');
    const two = suppressed('.b');
    expect(build([two, one])).toEqual(build([one, two]));
    expect(build([two, one]).findings[0]).toMatchObject({ suppression: { pattern: '.a' } });
  });

  it('raws tied on everything but details pick the same representative in any order', () => {
    const one = raw({ details: { n: 1 } });
    const two = raw({ details: { n: 2 } });
    expect(build([two, one])).toEqual(build([one, two]));
    expect(build([two, one]).findings[0]).toMatchObject({ details: { n: 1 } });
  });

  it('raws tied on everything but the request pick the same representative in any order', () => {
    const one = raw({ request: { method: 'GET', url: 'http://localhost:3100/api', status: 404 } });
    const two = raw({ request: { method: 'GET', url: 'http://localhost:3100/api', status: 500 } });
    expect(build([two, one])).toEqual(build([one, two]));
    expect(build([two, one]).findings[0]).toMatchObject({ request: { status: 404 } });
  });

  it('marks a suppressed finding suppressed and non-gating', () => {
    const r = build([raw({ gating: false, suppressedBy: { pattern: '.card', reason: 'x' } })]);
    expect(r.findings[0]).toMatchObject({ status: 'suppressed', gating: false, suppression: { pattern: '.card' } });
    expect(r.summary).toMatchObject({ suppressed: 1, gating: 0, exitCode: 0 });
  });

  it('stays new at a viewport where the suppression did not apply', () => {
    const r = build([raw({ viewport: 375, gating: false, suppressedBy: { pattern: '.card' } }), raw({ viewport: 1440 })]);
    expect(r.findings[0]).toMatchObject({ status: 'new', gating: true });
  });

  it('marks a baseline finding baseline and non-gating', () => {
    const fp = fingerprint('overflow', '/a', 'clip:.card');
    const baseline: Baseline = { version: 1, createdAt: 'x', entries: [{ fingerprint: fp, source: 'overflow', route: '/a', message: 'm' }] };
    const r = build([raw(), raw({ target: 'clip:.new' })], [spec('a', 'approved')], baseline);
    const byTarget = Object.fromEntries(r.findings.map((f) => [f.fingerprint === fp ? 'old' : 'new', f]));
    expect(byTarget.old).toMatchObject({ status: 'baseline', gating: false });
    expect(byTarget.new).toMatchObject({ status: 'new', gating: true });
    expect(r.summary).toMatchObject({ baseline: 1, new: 1, gating: 1 });
  });

  // A baseline that holds a `page` finding (a page that never loaded, or landed on the login page) would turn "never
  // tested" into a permanent PASS (final review A1, A6, A9): such a finding is never baseline, whatever the file says.
  it.each([
    ['unreachable', 'Page did not load'],
    ['redirected-to-login', 'Page was redirected to the login page'],
    ['redirected-offsite', 'Page was redirected to another origin'],
  ])('a page finding (%s) that is in the baseline file still gates as new and exits 1', (target, message) => {
    const fp = fingerprint('page', '/a', target);
    const baseline: Baseline = { version: 1, createdAt: 'x', entries: [{ fingerprint: fp, source: 'page', route: '/a', message }] };
    const r = build([raw({ checkId: 'page', target, message })], [spec('a', 'approved')], baseline);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ fingerprint: fp, source: 'page', status: 'new', gating: true });
    expect(r.summary).toMatchObject({ baseline: 0, new: 1, gating: 1, exitCode: 1 });
  });

  it('a baseline still marks a check finding next to a page finding on another route (positive control)', () => {
    const baseline: Baseline = {
      version: 1,
      createdAt: 'x',
      entries: [
        { fingerprint: fingerprint('page', '/a', 'unreachable'), source: 'page', route: '/a', message: 'm' },
        { fingerprint: fingerprint('overflow', '/b', 'clip:.card'), source: 'overflow', route: '/b', message: 'm' },
      ],
    };
    const r = build(
      [raw({ checkId: 'page', target: 'unreachable' }), raw({ route: '/b', specId: undefined })],
      [spec('a', 'approved')],
      baseline,
    );
    expect(r.findings.map((f) => [f.source, f.status])).toEqual([
      ['page', 'new'],
      ['overflow', 'baseline'],
    ]);
  });

  it('sorts gating first, then severity, route and source', () => {
    const r = build([
      raw({ target: 't1', severity: 'low', gating: false }),
      raw({ target: 't2', severity: 'medium' }),
      raw({ target: 't3', severity: 'critical' }),
    ]);
    expect(r.findings.map((f) => f.severity)).toEqual(['critical', 'medium', 'low']);
  });

  it('produces a report that passes the schema', () => {
    expect(ReportSchema.safeParse(build([raw()])).success).toBe(true);
    expect(ReportSchema.safeParse(build([])).success).toBe(true);
  });

  it('buildReport accepts a perf finding and keeps details.ruleId', () => {
    const details = { ruleId: 'large-js', actual: 400_000, threshold: 307_200, unit: 'bytes', url: 'http://localhost:3100/big.js', devServer: false };
    const r = build([raw({ checkId: 'perf', severity: 'low', gating: false, target: 'large-js /big.js', details })]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ source: 'perf', severity: 'low', gating: false, details });
    expect(ReportSchema.safeParse(r).success).toBe(true);
  });
});

// D174 (final review A3, A10): the 10-node cap per a11y rule is applied here, after the baseline status is known,
// and a `new` node is never dropped by it.
describe('the raw that stands for a merged finding (D622)', () => {
  const link = (id: number, status: number, severity: 'low' | 'medium', message: string): Raw =>
    raw({ checkId: 'broken-links', target: `link:/p?id=${id}`, specId: 'd', severity, gating: status !== 429, message, details: { url: `http://localhost:3100/p?id=${id}`, status } });
  const limited = link(1, 429, 'low', 'Link to /p?id=1 not checked: it answered 429 (too many requests), which says nothing of the page behind it');
  const gone = link(2, 404, 'medium', 'Link to /p?id=2 returns 404');

  it('is the worst one: a 404 is told, not the 429 link of the same fingerprint before it, under a draft spec', () => {
    const r = build([limited, gone], [spec('d', 'draft')]);
    expect(r.findings.map((f) => [f.message, f.severity, f.details?.['status']])).toEqual([['Link to /p?id=2 returns 404', 'medium', 404]]);
  });
});

describe('a11y node cap per route and rule', () => {
  const node = (i: number, over: Partial<Raw> = {}): Raw =>
    raw({
      checkId: 'a11y',
      target: `color-contrast #n${String(i).padStart(2, '0')}`,
      selector: `#n${String(i).padStart(2, '0')}`,
      message: `contrast at #n${i}`,
      details: { ruleId: 'color-contrast' },
      ...over,
    });
  const baselineOf = (nodes: number[], route = '/a'): Baseline => ({
    version: 1,
    createdAt: 'x',
    entries: nodes.map((i) => ({
      fingerprint: fingerprint('a11y', route, `color-contrast #n${String(i).padStart(2, '0')}`),
      source: 'a11y',
      route,
      message: 'm',
    })),
  });
  const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, k) => from + k);

  it('keeps a new node that comes after 10 baselined ones, so it gates and the run exits 1', () => {
    const r = build(range(1, 11).map((i) => node(i)), [spec('a', 'approved')], baselineOf(range(1, 10)));
    const byTarget = Object.fromEntries(r.findings.map((f) => [f.selector, f]));
    expect(byTarget['#n11']).toMatchObject({ status: 'new', gating: true });
    expect(r.findings.filter((f) => f.status === 'baseline')).toHaveLength(9);
    expect(r.findings).toHaveLength(10);
    expect(r.findings[0]!.details).toMatchObject({ ruleId: 'color-contrast', omittedNodes: 1 });
    expect(r.summary).toMatchObject({ new: 1, baseline: 9, gating: 1, exitCode: 1 });
  });

  it('keeps every new node, even past 10 (a cap on new nodes would drop the 11th one into the baseline of the next run)', () => {
    const r = build(range(1, 12).map((i) => node(i)));
    expect(r.findings).toHaveLength(12);
    expect(r.findings.every((f) => f.status === 'new' && f.gating)).toBe(true);
    expect(r.findings.some((f) => f.details !== undefined && 'omittedNodes' in f.details)).toBe(false);
  });

  it('caps baselined nodes at 10 and counts the rest in omittedNodes; the run passes', () => {
    const r = build(range(1, 12).map((i) => node(i)), [spec('a', 'approved')], baselineOf(range(1, 12)));
    expect(r.findings).toHaveLength(10);
    expect(r.findings.every((f) => f.status === 'baseline' && f.details?.omittedNodes === 2)).toBe(true);
    expect(r.summary).toMatchObject({ baseline: 10, new: 0, gating: 0, exitCode: 0 });
  });

  it('caps each route on its own: 10 on /a and 10 on /b are all kept', () => {
    const nodes = [...range(1, 10).map((i) => node(i)), ...range(1, 10).map((i) => node(i, { route: '/b', specId: undefined }))];
    const r = build(nodes);
    expect(r.findings).toHaveLength(20);
  });

  it('fills what a rule has left after its new nodes with suppressed ones, whatever order the nodes arrive in', () => {
    const suppressed = range(1, 10).map((i) => node(i, { gating: false, suppressedBy: { pattern: 'color-contrast' } }));
    const forward = build([...suppressed, node(11)]);
    const backward = build([node(11), ...[...suppressed].reverse()]);
    expect(forward.findings.map((f) => f.status).sort()).toEqual(['new', ...Array(9).fill('suppressed')]);
    expect(forward.findings.find((f) => f.status === 'new')).toMatchObject({ selector: '#n11', gating: true });
    expect(forward.findings[0]!.details).toMatchObject({ omittedNodes: 1 });
    expect(backward.findings.map((f) => f.id)).toEqual(forward.findings.map((f) => f.id));
  });

  it('never touches another check or an a11y rule under the cap (positive control)', () => {
    const r = build([...range(1, 3).map((i) => node(i)), raw({ target: 'clip:.a' }), raw({ target: 'clip:.b' })]);
    expect(r.findings).toHaveLength(5);
    expect(r.findings.some((f) => f.details !== undefined && 'omittedNodes' in f.details)).toBe(false);
  });
});

// D178 (final review A8, A12, A13): a credential carried in a URL never reaches report.json, and so no output rendered from it.
describe('URL credentials never reach the report', () => {
  const SECRET = 'eyJhbGciOiJIUzI1NiJ9.s3cret';
  const dump = (r: ReturnType<typeof build>): string => JSON.stringify(r);

  it('redacts the value of a sensitive query parameter in a finding url, message, request and details, and keeps the name', () => {
    const r = build([
      raw({
        checkId: 'failed-requests',
        target: `GET /api/export?access_token=${SECRET}`,
        url: `http://localhost:3100/a?token=${SECRET}&tab=2`,
        message: `GET /api/export?access_token=${SECRET} returned 500`,
        request: { method: 'GET', url: `http://localhost:3100/api/export?access_token=${SECRET}`, status: 500 },
        details: { html: `<a href="/dl?sig=${SECRET}&page=2">dl</a>` },
      }),
    ]);
    const f = r.findings[0]!;
    expect(f.url).toBe('http://localhost:3100/a?token=REDACTED&tab=2');
    expect(f.message).toBe('GET /api/export?access_token=REDACTED returned 500');
    expect(f.request?.url).toBe('http://localhost:3100/api/export?access_token=REDACTED');
    expect(f.details?.html).toBe('<a href="/dl?sig=REDACTED&page=2">dl</a>');
    expect(dump(r)).not.toContain(SECRET);
  });

  it('redacts user info in the run baseURL, a page url, a flow error and a warning, and keeps the host', () => {
    const base = 'https://ci:hunter2@preview.example.com';
    const r = buildReport(
      outcome([], {
        pages: [{ route: '/a', url: `${base}/a`, viewport: 375, kind: 'page', status: 200, durationMs: 1, metrics: {} }],
        flows: [{ specId: 'a', route: '/a', flowId: 'f', viewport: 375, status: 'error', attempts: 0, steps: [], modelCalls: 0, durationMs: 0, error: `Page did not load: ${base}/a?x=1 net::ERR` }],
        warnings: [`link to another origin ${base}/out not probed`],
      }),
      { ...meta, baseURL: base },
      { baseline: null, specs: [spec('a', 'approved')] },
    );
    expect(r.run.baseURL).toBe('https://REDACTED@preview.example.com');
    expect(r.pages[0]!.url).toBe('https://REDACTED@preview.example.com/a');
    expect(r.flows[0]!.error).toBe('Page did not load: https://REDACTED@preview.example.com/a?x=1 net::ERR');
    expect(r.warnings).toEqual(['link to another origin https://REDACTED@preview.example.com/out not probed']);
    expect(JSON.stringify(r)).not.toContain('hunter2');
  });

  it('leaves an ordinary URL and an insensitive query untouched (positive control)', () => {
    const url = 'http://localhost:3100/a?tab=2&page=3#top';
    const r = build([raw({ url, message: `see ${url} and mail me@example.com` })]);
    expect(r.findings[0]!.url).toBe(url);
    expect(r.findings[0]!.message).toBe(`see ${url} and mail me@example.com`);
  });

  it('keeps the fingerprint of the raw target, so a baseline written before redaction still matches', () => {
    const target = `GET /api/export?access_token=${SECRET}`;
    const fp = fingerprint('failed-requests', '/a', target);
    const baseline: Baseline = { version: 1, createdAt: 'x', entries: [{ fingerprint: fp, source: 'failed-requests', route: '/a', message: 'm' }] };
    const r = build([raw({ checkId: 'failed-requests', target })], [spec('a', 'approved')], baseline);
    expect(r.findings[0]).toMatchObject({ fingerprint: fp, status: 'baseline' });
  });
});
