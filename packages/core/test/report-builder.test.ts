import { describe, expect, it } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { buildReport, exitCodeFor, fingerprint, ReportSchema, type Baseline, type JudgeInput, type ReportMeta, type RunOutcome } from '../src/index';

const meta: ReportMeta = {
  toolVersion: '0.0.0',
  runId: 'r1',
  mode: 'run',
  baseURL: 'http://localhost:3100',
  devServer: false,
  judge: 'off',
  modelCalls: 0,
  costUsd: 0,
};

const spec = (id: string, status: 'draft' | 'approved'): Spec =>
  parseSpec(`---\nroute: /${id}\npurpose: p\nstatus: ${status}\n---\n`, `/r/${id}.md`, '/r').spec;

type Raw = RunOutcome['findings'][number];
const raw = (over: Partial<Raw> = {}): Raw => ({
  checkId: 'overflow',
  severity: 'high',
  gating: true,
  message: 'm',
  target: 'clip:.card',
  route: '/a',
  url: 'http://localhost:3100/a',
  viewport: 375,
  specId: 'a',
  evidence: {},
  ...over,
});
const outcome = (findings: Raw[], over: Partial<RunOutcome> = {}): RunOutcome => ({
  pages: [],
  findings,
  flows: [],
  judgments: [],
  judgeInputs: [],
  warnings: [],
  startedAt: '2026-12-03T12:00:00.000Z',
  durationMs: 5,
  budgetExhausted: false,
  ...over,
});
const build = (findings: Raw[], specs: Spec[] = [spec('a', 'approved')], baseline: Baseline | null = null, over: Partial<RunOutcome> = {}) =>
  buildReport(outcome(findings, over), meta, { baseline, specs });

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

describe('impact escalation rules in the report schema', () => {
  const withRule = (rule: string) =>
    buildReport(outcome([]), {
      ...meta,
      impact: {
        affected: ['a'],
        reason: { a: ['app/about/page.tsx'] },
        escalated: true,
        escalations: [{ file: 'app/about/page.tsx', rule: rule as 'global', detail: 'why' }],
        changedFiles: [{ path: 'app/about/page.tsx', status: 'M' }],
        ignoredFiles: [],
        newRoutes: [],
        warnings: [],
      },
    }, { baseline: null, specs: [spec('a', 'approved')] });

  // buildReport validates the report it builds, so a rule the schema does not list throws.
  it('accepts basepath-unknown', () => {
    const report = withRule('basepath-unknown');
    expect(report.impact?.escalations.map((e) => e.rule)).toEqual(['basepath-unknown']);
    expect(ReportSchema.safeParse(report).success).toBe(true);
  });

  it('still rejects a rule it does not know (control)', () => {
    expect(() => withRule('no-such-rule')).toThrow(/Invalid option/);
  });
});

describe('impact warnings in report.warnings (Task 3.4)', () => {
  const impact = (warnings: string[]) => ({
    affected: ['a'],
    reason: { a: ['lib/orphan.ts'] },
    escalated: true,
    escalations: [{ file: 'lib/orphan.ts', rule: 'unmapped' as const, detail: 'reaches no route' }],
    changedFiles: [{ path: 'lib/orphan.ts', status: 'M' as const }],
    ignoredFiles: [],
    newRoutes: [],
    warnings,
  });
  const withImpact = (warnings: string[], over: Partial<ReportMeta> = {}, run: string[] = []) =>
    buildReport(outcome([], { warnings: run }), { ...meta, impact: impact(warnings), ...over }, { baseline: null, specs: [spec('a', 'approved')] });

  it('appends the impact warnings after the run warnings', () => {
    const r = withImpact(['unmapped change: lib/orphan.ts (reaches no route); running all specs'], {}, ['a run warning']);
    expect(r.warnings).toEqual(['a run warning', 'unmapped change: lib/orphan.ts (reaches no route); running all specs']);
    expect(ReportSchema.safeParse(r).success).toBe(true);
  });

  it('keeps the crash line last', () => {
    const r = withImpact(['impact warning'], { crash: 'browser closed' }, ['a run warning']);
    expect(r.warnings).toEqual(['a run warning', 'impact warning', 'run stopped early: browser closed']);
  });

  it('adds nothing when the impact has no warnings or the run has no impact (positive control)', () => {
    expect(withImpact([], {}, ['a run warning']).warnings).toEqual(['a run warning']);
    expect(build([]).warnings).toEqual([]);
  });
});

describe('what the run skipped (D304)', () => {
  const withSkips = (over: Partial<RunOutcome>, m: Partial<ReportMeta> = {}) =>
    buildReport(outcome([], over), { ...meta, ...m }, { baseline: null, specs: [spec('a', 'approved')] });

  it('writes run.safety with sorted paths and a count of the rest', () => {
    const paths = Array.from({ length: 53 }, (_, i) => `/delete/${String(i).padStart(2, '0')}`);
    const report = withSkips({ skippedPaths: paths });
    expect(report.run.safety).toEqual({ skippedPaths: paths.slice(0, 50), more: 3 });
    expect(report.warnings).toContain(`signed-in safety: 53 path(s) were not requested: ${paths.slice(0, 10).join(', ')} and 43 more`);
    expect(ReportSchema.safeParse(report).success).toBe(true);
  });

  it('names every path in the warning, without "and N more", when there are 10 or fewer', () => {
    const report = withSkips({ skippedPaths: ['/logout', '/users/sign_out'] });
    expect(report.run.safety).toEqual({ skippedPaths: ['/logout', '/users/sign_out'], more: 0 });
    expect(report.warnings).toEqual(['signed-in safety: 2 path(s) were not requested: /logout, /users/sign_out']);
  });

  it('writes no run.safety and no warning when nothing was skipped', () => {
    expect(withSkips({ skippedPaths: [] }).run.safety).toBeUndefined();
    const none = withSkips({});
    expect(none.run.safety).toBeUndefined();
    expect(none.warnings).toEqual([]);
  });

  it('puts the safety warning, then the excluded warning, after every warning the run already had, a stall included', () => {
    const stall = 'the page did not answer a read within 20 s (links); it was closed and its other reads were skipped';
    const report = withSkips({ warnings: [stall, 'first'], skippedPaths: ['/logout'], excludedPaths: ['/admin'] }, { crash: 'browser closed' });
    expect(report.warnings).toEqual([
      stall,
      'first',
      'signed-in safety: 1 path(s) were not requested: /logout',
      'excluded: 1 path(s) matched an exclude glob and were not visited: /admin',
      'run stopped early: browser closed',
    ]);
  });

  it('names the paths an exclude glob kept the crawl from visiting, and writes no report field for them', () => {
    const report = withSkips({ excludedPaths: ['/Admin/users', '/admin'] });
    expect(report.warnings).toEqual(['excluded: 2 path(s) matched an exclude glob and were not visited: /Admin/users, /admin']);
    expect(report.run.safety).toBeUndefined();
  });

  it('cuts the excluded warning at 10 paths and counts the rest', () => {
    const paths = Array.from({ length: 12 }, (_, i) => `/admin/${String(i).padStart(2, '0')}`);
    expect(withSkips({ excludedPaths: paths }).warnings).toEqual([
      `excluded: 12 path(s) matched an exclude glob and were not visited: ${paths.slice(0, 10).join(', ')} and 2 more`,
    ]);
  });
});

describe('the sign-in a crawl used (D322)', () => {
  const build = (over: Partial<RunOutcome>) => buildReport(outcome([], over), meta, { baseline: null, specs: [spec('a', 'approved')] });

  it('writes run.crawlAuth with the name the outcome carries, and the schema keeps it', () => {
    const report = build({ crawlAuth: 'user' });
    expect(report.run.crawlAuth).toBe('user');
    const parsed = ReportSchema.safeParse(report);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.run.crawlAuth).toBe('user');
  });

  it('writes no run.crawlAuth when the outcome has none', () => {
    expect('crawlAuth' in build({}).run).toBe(false);
  });
});

describe('the http access a run sent (D357)', () => {
  const build = (over: Partial<ReportMeta>) => buildReport(outcome([], {}), { ...meta, ...over }, { baseline: null, specs: [spec('a', 'approved')] });

  it('writes run.httpAccess true when the run sent a header or basic auth, and the schema keeps it', () => {
    const report = build({ httpAccess: true });
    expect(report.run.httpAccess).toBe(true);
    const parsed = ReportSchema.safeParse(report);
    expect(parsed.success && parsed.data.run.httpAccess).toBe(true);
  });

  it('writes no run.httpAccess when the run sent none (positive control)', () => {
    expect('httpAccess' in build({}).run).toBe(false);
  });

  it('the schema refuses a run.httpAccess that is not true', () => {
    const report = build({ httpAccess: true });
    expect(ReportSchema.safeParse({ ...report, run: { ...report.run, httpAccess: false } }).success).toBe(false);
  });
});

describe('the git state of the working tree a run read (D346)', () => {
  const COMMIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const build = (over: Partial<ReportMeta>) => buildReport(outcome([], {}), { ...meta, ...over }, { baseline: null, specs: [spec('a', 'approved')] });
  // a reader that refuses a key this version does not know: a key the schema silently strips would pass the default schema
  const StrictSchema = ReportSchema.extend({ run: ReportSchema.shape.run.strict() });
  const dirtyGit = { commit: COMMIT, branch: 'main', dirty: true, changedFiles: 3 };

  it('writes run.git and run.gitReason from the meta, and the strict schema keeps both', () => {
    const report = build({ git: { commit: COMMIT, branch: 'main', dirty: null, changedFiles: null }, gitReason: 'timeout' });
    expect(report.run.git).toEqual({ commit: COMMIT, branch: 'main', dirty: null, changedFiles: null });
    expect(report.run.gitReason).toBe('timeout');
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes the reason index-flags for a commit whose uncommitted state the index hides, and the strict schema keeps it', () => {
    const report = build({ git: { commit: COMMIT, branch: 'main', dirty: null, changedFiles: null }, gitReason: 'index-flags' });
    expect(report.run.gitReason).toBe('index-flags');
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes the reason filters for a commit whose only modified files use a git filter and were not compared, and the strict schema keeps it', () => {
    const report = build({ git: { commit: COMMIT, branch: 'main', dirty: null, changedFiles: null }, gitReason: 'filters' });
    expect(report.run.gitReason).toBe('filters');
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  // R4-B3: the files git-lfs covers that were not compared reach report.json, not only the terminal line (`--quiet` drops that)
  it.each([
    ['a dirty count', { ...dirtyGit, changedFiles: 1, notCompared: 2 }, undefined],
    ['dirty null with the reason filters', { commit: COMMIT, branch: 'main', dirty: null, changedFiles: null, notCompared: 2 }, 'filters' as const],
  ])('writes run.git.notCompared with %s, and the schema keeps it in what it parses', (_name, git, gitReason) => {
    const report = build({ git, ...(gitReason ? { gitReason } : {}) });
    expect(report.run.git).toEqual(git);
    const parsed = StrictSchema.safeParse(JSON.parse(JSON.stringify(report)));
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.run.git).toEqual(git);
  });

  it.each([0, -1, 1.5, '2'])('refuses run.git.notCompared %j: it is a count of at least one, or absent', (notCompared) => {
    const report = build({ git: { ...dirtyGit, notCompared: 1 } });
    const bad = { ...report, run: { ...report.run, git: { ...dirtyGit, notCompared } } };
    expect(ReportSchema.safeParse(bad).success).toBe(false);
  });

  it('writes a dirty count with no reason', () => {
    const report = build({ git: dirtyGit });
    expect(report.run.git).toEqual(dirtyGit);
    expect('gitReason' in report.run).toBe(false);
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes git: null with its reason, and the strict schema keeps it', () => {
    const report = build({ git: null, gitReason: 'not-a-repo' });
    expect(report.run.git).toBeNull();
    expect(report.run.gitReason).toBe('not-a-repo');
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes neither key when the meta has none, as a report of 0.2 has none', () => {
    const report = build({});
    expect('git' in report.run).toBe(false);
    expect('gitReason' in report.run).toBe(false);
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('keeps a commit as it is through the redaction of the whole report', () => {
    expect(build({ git: dirtyGit }).run.git?.commit).toBe(COMMIT);
  });

  it.each([
    ['a 64-character commit (SHA-256 object format)', 'f'.repeat(64)],
    ['a 40-character commit', '0'.repeat(40)],
  ])('the schema accepts %s', (_name, commit) => {
    expect(StrictSchema.safeParse(build({ git: { ...dirtyGit, commit } })).success).toBe(true);
  });

  describe('a report on disk that holds a value the schema must refuse', () => {
    const good = (): Record<string, any> => JSON.parse(JSON.stringify(build({ git: dirtyGit })));
    it('parses the unchanged copy (control)', () => {
      expect(ReportSchema.safeParse(good()).success).toBe(true);
    });
    it.each([
      ['a gitReason outside the list', (r: Record<string, any>) => (r.run.gitReason = 'because')],
      ['a commit that is not a string', (r: Record<string, any>) => (r.run.git.commit = 42)],
      ['a commit of 39 hex characters', (r: Record<string, any>) => (r.run.git.commit = COMMIT.slice(1))],
      ['a commit of 41 hex characters', (r: Record<string, any>) => (r.run.git.commit = `${COMMIT}0`)],
      ['a commit in capital letters', (r: Record<string, any>) => (r.run.git.commit = COMMIT.toUpperCase())],
      ['a commit of 40 characters with a backtick in it', (r: Record<string, any>) => (r.run.git.commit = `${COMMIT.slice(1)}\``)],
      ['a commit with a newline after 40 hex characters', (r: Record<string, any>) => (r.run.git.commit = `${COMMIT}\n`)],
      ['a negative count of changed files', (r: Record<string, any>) => (r.run.git.changedFiles = -1)],
      ['a fractional count of changed files', (r: Record<string, any>) => (r.run.git.changedFiles = 1.5)],
      ['a dirty flag that is not a boolean', (r: Record<string, any>) => (r.run.git.dirty = 'yes')],
    ])('does not parse %s', (_name, damage) => {
      const report = good();
      damage(report);
      expect(ReportSchema.safeParse(report).success).toBe(false);
    });
  });

  it('stores a branch of 500 characters cut, with the note capText adds, and the stored report parses', () => {
    const report = build({ git: { ...dirtyGit, branch: `feature/${'b'.repeat(492)}` } });
    const stored = report.run.git?.branch ?? '';
    expect(stored.startsWith(`feature/${'b'.repeat(292)}…[+200 characters #`)).toBe(true);
    expect(stored).toMatch(/…\[\+200 characters #[0-9a-f]{8}\]$/);
    expect(ReportSchema.safeParse(report).success).toBe(true);
  });

  it('leaves a branch that readRunGit already cut as it is, with one note only', () => {
    const cut = `${'b'.repeat(200)}…[+30 characters #0123abcd]`;
    expect(build({ git: { ...dirtyGit, branch: cut } }).run.git?.branch).toBe(cut);
  });

  it('masks a secret in a branch name, as it does in every string of the report', () => {
    expect(build({ git: { ...dirtyGit, branch: 'feature?token=abc123456' } }).run.git?.branch).toBe('feature?token=REDACTED');
  });
});

describe('the version of the app under test (D347)', () => {
  const build = (over: Partial<ReportMeta>) => buildReport(outcome([], {}), { ...meta, ...over }, { baseline: null, specs: [spec('a', 'approved')] });
  // a reader that refuses a key this version does not know: a key the schema silently strips would pass the default schema
  const StrictSchema = ReportSchema.extend({ run: ReportSchema.shape.run.strict() });
  const app = { version: '1.4.2', source: 'config' } as const;

  it('writes run.app from the meta, and the strict schema keeps it', () => {
    const report = build({ app });
    expect(report.run.app).toEqual({ version: '1.4.2', source: 'config' });
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes no run.app when the meta has none', () => {
    const report = build({});
    expect('app' in report.run).toBe(false);
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it.each(['env', 'config', 'package.json', 'meta', 'next-data', 'header', 'ai'] as const)('the schema accepts the source %s', (source) => {
    expect(StrictSchema.safeParse(build({ app: { version: '1.4.2', source } })).success).toBe(true);
  });

  describe('a report on disk that holds an app the schema must refuse', () => {
    const good = (): Record<string, any> => JSON.parse(JSON.stringify(build({ app })));
    it('parses the unchanged copy (control)', () => {
      expect(ReportSchema.safeParse(good()).success).toBe(true);
    });
    it.each([
      ['markdown, a link and a mention in the version', (r: Record<string, any>) => (r.run.app.version = 'x` [l](http://evil) @team')],
      ['a version of 65 characters', (r: Record<string, any>) => (r.run.app.version = 'x'.repeat(65))],
      ['a version with a newline after a valid start', (r: Record<string, any>) => (r.run.app.version = '1.0\n::error::x')],
      ['an empty version', (r: Record<string, any>) => (r.run.app.version = '')],
      ['a version that is not a string', (r: Record<string, any>) => (r.run.app.version = 1)],
      ['a source that is not one of the seven', (r: Record<string, any>) => (r.run.app.source = 'page')],
      ['no source', (r: Record<string, any>) => delete r.run.app.source],
    ])('does not parse %s', (_name, damage) => {
      const report = good();
      damage(report);
      expect(ReportSchema.safeParse(report).success).toBe(false);
    });
  });

  it('keeps a version through the redaction of the whole report', () => {
    expect(build({ app: { version: 'a1b2c3d', source: 'meta' } }).run.app).toEqual({ version: 'a1b2c3d', source: 'meta' });
  });
});

describe('the page limit a crawl met (D309)', () => {
  const build = (over: Partial<RunOutcome>) => buildReport(outcome([], over), meta, { baseline: null, specs: [spec('a', 'approved')] });

  it('writes run.crawl with the limit and the count the outcome carries, and the schema keeps both', () => {
    const report = build({ crawl: { maxPages: 2, moreFound: 4 } });
    expect(report.run.crawl).toEqual({ maxPages: 2, moreFound: 4 });
    const parsed = ReportSchema.safeParse(report);
    expect(parsed.success && parsed.data.run.crawl).toEqual({ maxPages: 2, moreFound: 4 });
  });

  it('writes no run.crawl when the outcome has none', () => {
    expect('crawl' in build({}).run).toBe(false);
  });

  it.each([
    ['a limit of 0', { maxPages: 0, moreFound: 0 }],
    ['a negative count', { maxPages: 2, moreFound: -1 }],
    ['a fractional count', { maxPages: 2, moreFound: 1.5 }],
  ])('the report schema refuses %s', (_name, crawl) => {
    expect(() => build({ crawl })).toThrow(/crawl/); // buildReport parses its own output
  });
});

const pageOf =(over: Partial<RunOutcome['pages'][number]> = {}): RunOutcome['pages'][number] => ({
  route: '/a', url: 'http://localhost:3100/a', viewport: 375, kind: 'page', status: 200, durationMs: 1, metrics: {}, ...over,
});

const flowOf = (over: Partial<RunOutcome['flows'][number]> = {}): RunOutcome['flows'][number] => ({
  specId: 'a', route: '/a', flowId: 'f', viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 0, ...over,
});

describe('flow counts in the summary', () => {
  it('counts approved flows that need a model apart from skips, and flaky flows', () => {
    const flows = [
      flowOf({ flowId: 'one', status: 'skipped-no-model' }),
      flowOf({ flowId: 'two', status: 'skipped-no-model' }),
      flowOf({ flowId: 'draft', specId: 'd', status: 'skipped-no-model' }),
      flowOf({ flowId: 'budget', status: 'skipped-budget' }),
      flowOf({ flowId: 'flaky', attempts: 2, flaky: true }),
      flowOf({ flowId: 'steady' }),
    ];
    const r = build([], [spec('a', 'approved'), spec('d', 'draft')], null, { flows });
    expect(r.summary.flows).toEqual({ passed: 2, healed: 0, failed: 0, skipped: 4, flaky: 1, needModel: 2 });
    expect(ReportSchema.safeParse(r).success).toBe(true);
  });

  it('keeps the flaky flag on the report flow', () => {
    const r = build([], [spec('a', 'approved')], null, { flows: [flowOf({ attempts: 2, flaky: true })] });
    expect(r.flows[0]).toMatchObject({ status: 'passed', attempts: 2, flaky: true });
    expect(r.summary.exitCode).toBe(0);
  });
});

describe('judgeInputs in the report (D236)', () => {
  const input: JudgeInput = {
    specId: 'a', route: '/a', url: 'http://localhost:3100/a', viewport: 1440,
    screenshot: 'screenshots/a-judge.png', snapshot: 'snapshots/a-judge.yml', reason: 'no model',
  };

  it('buildReport writes judgeInputs only when there are some', () => {
    const none = build([], [spec('a', 'approved')], null, { judgeInputs: [] });
    expect('judgeInputs' in none).toBe(false);
    const some = build([], [spec('a', 'approved')], null, { judgeInputs: [input, { ...input, specId: 'b', reason: 'budget' }] });
    expect(some.judgeInputs).toEqual([input, { ...input, specId: 'b', reason: 'budget' }]);
  });

  it('judgeInputs change neither the summary nor the exit code', () => {
    const without = build([], [spec('a', 'approved')]);
    const withInputs = build([], [spec('a', 'approved')], null, { judgeInputs: [input] });
    expect(withInputs.summary).toEqual(without.summary);
    expect(withInputs.summary.exitCode).toBe(0);
  });

  it('ReportSchema parses a report with and without judgeInputs, and rejects a reason it does not know', () => {
    const withInputs = build([], [spec('a', 'approved')], null, { judgeInputs: [input] });
    expect(ReportSchema.safeParse(withInputs).success).toBe(true);
    expect(ReportSchema.safeParse(build([], [spec('a', 'approved')])).success).toBe(true);
    const bad = { ...withInputs, judgeInputs: [{ ...input, reason: 'because' }] };
    expect(ReportSchema.safeParse(bad).success).toBe(false);
    const missing = { ...withInputs, judgeInputs: [{ specId: 'a' }] };
    expect(ReportSchema.safeParse(missing).success).toBe(false);
  });
});

describe('a crashed run (meta.crash)', () => {
  const crashed = (findings: Raw[], over: Partial<RunOutcome> = {}) =>
    buildReport(outcome(findings, over), { ...meta, crash: 'Target page, context or browser has been closed' }, { baseline: null, specs: [spec('a', 'approved')] });

  it('exits 2 and names the error in the warnings, after the warnings the run already had', () => {
    const r = crashed([], { warnings: ['an earlier warning'] });
    expect(r.summary.exitCode).toBe(2);
    expect(r.warnings).toEqual(['an earlier warning', 'run stopped early: Target page, context or browser has been closed']);
    expect(ReportSchema.safeParse(r).success).toBe(true);
  });

  it('exits 2 even when a finding gates, and keeps that finding', () => {
    const r = crashed([raw()]);
    expect(r.summary).toMatchObject({ exitCode: 2, gating: 1, findings: 1 });
  });

  it('a run without meta.crash is unchanged (positive control)', () => {
    const r = build([]);
    expect(r.summary.exitCode).toBe(0);
    expect(r.warnings).toEqual([]);
  });
});

describe('exitCodeFor (D20)', () => {
  it.each<[string, Partial<RunOutcome>, Raw[], 0 | 1 | 3]>([
    ['nothing', {}, [], 0],
    ['a gating finding', {}, [raw()], 1],
    ['budget exhausted', { budgetExhausted: true }, [], 3],
    ['gating beats budget', { budgetExhausted: true }, [raw()], 1],
    ['a page skipped for time', { pages: [{ route: '/a', url: 'u', viewport: 375, kind: 'page', status: null, durationMs: 0, metrics: {}, skipped: 'time' }] }, [], 3],
    ['a flow skipped for budget', { flows: [{ specId: 'a', route: '/a', flowId: 'f', viewport: 1440, status: 'skipped-budget', attempts: 0, steps: [], modelCalls: 0, durationMs: 0 }] }, [], 3],
    ['no model and no cache for an approved flow spec', { flows: [flowOf({ status: 'skipped-no-model' })] }, [], 3],
    ['gating beats a flow that needs a model', { flows: [flowOf({ status: 'skipped-no-model' })] }, [raw()], 1],
    ['a draft spec flow that needs a model', { flows: [flowOf({ specId: 'd', status: 'skipped-no-model' })] }, [], 0],
    ['a draft and an approved flow that need a model', { flows: [flowOf({ specId: 'd', status: 'skipped-no-model' }), flowOf({ flowId: 'g', status: 'skipped-no-model' })] }, [], 3],
    ['only suppressed findings', {}, [raw({ gating: false, suppressedBy: { pattern: 'x' } })], 0],
    ['an approved spec page with an incomplete check', { pages: [pageOf({ specId: 'a', incomplete: ['console'] })] }, [], 3],
    ['a crawl page (no spec) with an incomplete check', { pages: [pageOf({ incomplete: ['a11y', 'console'] })] }, [], 3],
    ['gating beats an incomplete check', { pages: [pageOf({ specId: 'a', incomplete: ['console'] })] }, [raw()], 1],
    ['a page with every check complete', { pages: [pageOf({ specId: 'a' })] }, [], 0],
    ['a page whose incomplete list is empty', { pages: [pageOf({ specId: 'a', incomplete: [] })] }, [], 0],
    ['an incomplete check on a draft spec page', { pages: [pageOf({ specId: 'd', incomplete: ['console'] })] }, [], 0],
  ])('%s', (_name, over, findings, code) => {
    const specs = [spec('a', 'approved'), spec('d', 'draft')];
    expect(build(findings, specs, null, over).summary.exitCode).toBe(code);
    expect(exitCodeFor(build(findings, specs, null, over))).toBe(code);
  });

  it('drops the incomplete list from a draft spec page, so no report of it shows an error either', () => {
    const pages = [pageOf({ specId: 'd', incomplete: ['console'] }), pageOf({ specId: 'a', viewport: 1440, incomplete: ['a11y'] })];
    const r = build([], [spec('a', 'approved'), spec('d', 'draft')], null, { pages });
    expect(r.pages.map((p) => p.incomplete)).toEqual([undefined, ['a11y']]);
  });

  it('an incomplete draft page beside an incomplete approved page exits 3', () => {
    const pages = [pageOf({ specId: 'd', incomplete: ['console'] }), pageOf({ specId: 'a', viewport: 1440, incomplete: ['a11y'] })];
    expect(build([], [spec('a', 'approved'), spec('d', 'draft')], null, { pages }).summary.exitCode).toBe(3);
  });

  it('keeps the incomplete list on the report page and passes the schema', () => {
    const r = build([], [spec('a', 'approved')], null, { pages: [pageOf({ specId: 'a', incomplete: ['console'] })] });
    expect(r.pages[0]!.incomplete).toEqual(['console']);
    expect(ReportSchema.safeParse(r).success).toBe(true);
  });
});

describe('groupKey: one template defect on many routes (Task 5.2)', () => {
  const FOOTER = 'clip:footer .legal';
  const routes = Array.from({ length: 20 }, (_, i) => `/p${i + 1}`);
  const footerRaws = routes.map((route) => raw({ route, url: `http://localhost:3100${route}`, target: FOOTER }));

  it('gives the same defect on 20 routes one groupKey, sha256(checkId NUL normalizeTarget(target) NUL rule), and keeps all 20 findings', () => {
    const r = build(footerRaws);
    expect(r.findings).toHaveLength(20);
    expect(new Set(r.findings.map((f) => f.groupKey))).toEqual(
      new Set(['469c3466853bc9aca74d9c5e13e7e05d9958104fac45fb599a65e57a6ebedc14']),
    );
    expect(r.summary).toMatchObject({ findings: 20, gating: 20 });
  });

  it('separates a different target, a different check and a different a11y rule', () => {
    const r = build([
      raw({ route: '/p1', target: FOOTER }),
      raw({ route: '/p1', target: 'clip:header .nav' }),
      raw({ route: '/p1', checkId: 'console', target: FOOTER }),
      raw({ route: '/p2', checkId: 'a11y', target: 'color-contrast footer a', details: { ruleId: 'color-contrast' } }),
      raw({ route: '/p3', checkId: 'a11y', target: 'color-contrast footer a', details: { ruleId: 'link-name' } }),
    ]);
    expect(new Set(r.findings.map((f) => f.groupKey)).size).toBe(5);
    const contrast = r.findings.find((f) => f.source === 'a11y' && f.details?.ruleId === 'color-contrast');
    expect(contrast?.groupKey).toBe('b30a0b5bdabeb732eb7f94dceef21c6133b2250d1d2f97418a0606768880b5d7');
  });

  it('groups targets that differ only by origin, query value or a build hash, as fingerprints do', () => {
    const r = build([
      raw({ route: '/p1', checkId: 'failed-requests', target: 'GET /_next/static/chunks/app-0123456789abcdef.js 404' }),
      raw({ route: '/p2', checkId: 'failed-requests', target: 'GET /_next/static/chunks/app-fedcba9876543210.js 404' }),
    ]);
    expect(r.findings).toHaveLength(2);
    expect(r.findings[0]!.groupKey).toMatch(/^[0-9a-f]{64}$/);
    expect(r.findings[0]!.groupKey).toBe(r.findings[1]!.groupKey);
  });

  it('baseline fingerprints are unchanged by grouping: each of the 20 routes keeps its own pre-grouping fingerprint and matches a baseline written before it', () => {
    const fresh = build(footerRaws);
    expect(fresh.findings.find((f) => f.route === '/p1')?.fingerprint).toBe(
      'd1fdf522040b7350871b42a8bb6775dcc02a5969d152bf08ec1beb6627e752d2',
    );
    expect(new Set(fresh.findings.map((f) => f.fingerprint)).size).toBe(20);
    expect(fresh.findings.map((f) => f.fingerprint).sort()).toEqual(
      routes.map((route) => fingerprint('overflow', route, FOOTER)).sort(),
    );
    const baseline: Baseline = {
      version: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      entries: routes.map((route) => ({ fingerprint: fingerprint('overflow', route, FOOTER), source: 'overflow', route, message: 'm' })),
    };
    const known = build(footerRaws, [spec('a', 'approved')], baseline);
    expect(known.findings.map((f) => f.status)).toEqual(Array(20).fill('baseline'));
    expect(known.summary).toMatchObject({ findings: 20, baseline: 20, new: 0, gating: 0, exitCode: 0 });
  });

  it('gives a flow or page failure a groupKey per route, so only a check defect merges across routes', () => {
    const flow = (route: string) => raw({ route, url: `http://localhost:3100${route}`, checkId: 'flow', target: 'flow:login:2' });
    const page = (route: string) => raw({ route, url: `http://localhost:3100${route}`, checkId: 'page', target: 'unreachable' });
    const r = build([flow('/a'), flow('/b'), page('/a'), page('/b'), raw({ route: '/a', target: FOOTER }), raw({ route: '/b', target: FOOTER })]);
    const keys = (source: string) => r.findings.filter((f) => f.source === source).map((f) => f.groupKey);
    expect(new Set(keys('flow')).size).toBe(2);
    expect(new Set(keys('page')).size).toBe(2);
    expect(new Set(keys('overflow')).size).toBe(1);
  });

  it('the report with groupKey still parses', () => {
    expect(ReportSchema.safeParse(build(footerRaws)).success).toBe(true);
  });
});
