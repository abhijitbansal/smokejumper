import { describe, expect, it } from 'vitest';
import { buildReport, exitCodeFor, fingerprint, ReportSchema, type Baseline, type JudgeInput, type RunOutcome } from '../src/index';
import { build, flowOf, meta, outcome, pageOf, raw, spec, type Raw } from './report-builder-helpers';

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

  it('counts apart, among those, the flows stopped by a name that several elements have', () => {
    const steps = [{ index: 0, text: 'Click x', status: 'skipped-no-model' as const, cause: 'ambiguous' as const }];
    const flows = [
      flowOf({ flowId: 'pick', status: 'skipped-no-model', steps }),
      flowOf({ flowId: 'type', status: 'skipped-no-model' }),
      flowOf({ flowId: 'draft', specId: 'd', status: 'skipped-no-model', steps }),
    ];
    const r = build([], [spec('a', 'approved'), spec('d', 'draft')], null, { flows });
    expect(r.summary.flows).toMatchObject({ needModel: 2, ambiguous: 1 });
    expect(ReportSchema.parse(r).flows[0]?.steps[0]?.cause).toBe('ambiguous');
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
