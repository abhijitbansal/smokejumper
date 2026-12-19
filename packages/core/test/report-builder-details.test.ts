import { describe, expect, it } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { buildReport, exitCodeFor, ReportSchema, type FlowResult, type ImpactSummary, type Judgment, type ReportMeta, type RunOutcome } from '../src/index';

const meta: ReportMeta = { toolVersion: '1.2.3', runId: 'r1', mode: 'run', baseURL: 'http://x', devServer: true, judge: 'advisory', modelCalls: 4, costUsd: 0.25 };
const spec = (id: string, status: 'draft' | 'approved'): Spec =>
  parseSpec(`---\nroute: /${id}\npurpose: p\nstatus: ${status}\n---\n`, `/r/${id}.md`, '/r').spec;

type Raw = RunOutcome['findings'][number];
const raw = (over: Partial<Raw> = {}): Raw => ({
  checkId: 'overflow', severity: 'high', gating: true, message: 'm', target: 't', route: '/a', url: 'http://x/a', viewport: 375, specId: 'a', evidence: {}, ...over,
});
const outcome = (over: Partial<RunOutcome> = {}): RunOutcome => ({
  pages: [], findings: [], flows: [], judgments: [], judgeInputs: [], warnings: ['w1'], startedAt: '2026-12-03T12:00:00.000Z', durationMs: 77, budgetExhausted: false, ...over,
});
const flow = (status: FlowResult['status']): FlowResult => ({ specId: 'a', route: '/a', flowId: 'f', viewport: 1440, status, attempts: 1, steps: [], modelCalls: 0, durationMs: 1 });
const judgment = (verdict: Judgment['verdict']): Judgment => ({ specId: 'a', route: '/a', invariant: 'i', verdict, reason: 'r', evidence: {} });
const build = (o: RunOutcome, specs: Spec[] = [spec('a', 'approved')], m: ReportMeta = meta) => buildReport(o, m, { baseline: null, specs });

describe('buildReport run and summary fields', () => {
  it('copies run metadata, tool version, warnings, cost and model calls', () => {
    const r = build(outcome());
    expect(r.tool).toEqual({ name: 'smokejumper', version: '1.2.3' });
    expect(r.run).toEqual({ id: 'r1', mode: 'run', command: 'run', runName: null, startedAt: '2026-12-03T12:00:00.000Z', durationMs: 77, baseURL: 'http://x', devServer: true, judge: 'advisory' });
    expect(r.warnings).toEqual(['w1']);
    expect(r.summary).toMatchObject({ modelCalls: 4, costUsd: 0.25, pages: 0, budgetExhausted: false });
  });

  it('buildReport carries the run name and the command of the meta, and ReportSchema keeps both', () => {
    const r = build(outcome(), [spec('a', 'approved')], { ...meta, mode: 'run', command: 'baseline', runName: 'pr-42' });
    expect(r.run).toMatchObject({ mode: 'run', command: 'baseline', runName: 'pr-42' });
    expect(ReportSchema.parse(r).run).toMatchObject({ command: 'baseline', runName: 'pr-42' });
  });

  it('buildReport defaults the command to the mode of a crawl and the run name to null', () => {
    const r = build(outcome(), [], { ...meta, mode: 'crawl' });
    expect(r.run).toMatchObject({ mode: 'crawl', command: 'crawl', runName: null });
  });

  it('ReportSchema reads a 0.1.0 report, which has no run.runName and no run.command', () => {
    const { runName: _runName, command: _command, ...legacyRun } = build(outcome()).run;
    const parsed = ReportSchema.safeParse({ ...build(outcome()), run: legacyRun });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect('command' in parsed.data.run).toBe(false);
    expect('runName' in parsed.data.run).toBe(false);
  });

  it('ReportSchema refuses a run.command it does not know, and accepts each it does', () => {
    const r = build(outcome());
    expect(ReportSchema.safeParse({ ...r, run: { ...r.run, command: 'plan' } }).success).toBe(false);
    for (const command of ['run', 'crawl', 'baseline']) {
      expect(ReportSchema.safeParse({ ...r, run: { ...r.run, command } }).success).toBe(true);
    }
  });

  it('adds changed and impact only when given, and newRoutes come from meta, else from the impact, else empty', () => {
    const impact: ImpactSummary = { affected: ['a'], reason: { a: ['f.ts'] }, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: ['/new'], warnings: [] };
    expect(build(outcome()).run).not.toHaveProperty('changed');
    expect(build(outcome())).not.toHaveProperty('impact');
    expect(build(outcome()).newRoutes).toEqual([]);
    const withImpact = build(outcome(), [], { ...meta, changed: { base: 'main' }, impact });
    expect(withImpact.run.changed).toEqual({ base: 'main' });
    expect(withImpact.impact).toEqual(impact);
    expect(withImpact.newRoutes).toEqual(['/new']);
    expect(build(outcome(), [], { ...meta, impact, newRoutes: ['/explicit'] }).newRoutes).toEqual(['/explicit']);
  });

  it('counts flows by status: passed, healed, failed (failed and error), skipped (budget and no model)', () => {
    const flows = ['passed', 'passed', 'healed', 'failed', 'error', 'skipped-budget', 'skipped-no-model'].map((s) => flow(s as FlowResult['status']));
    expect(build(outcome({ flows })).summary.flows).toEqual({ passed: 2, healed: 1, failed: 2, skipped: 2, flaky: 0, needModel: 1 });
  });

  it('counts judgments by verdict', () => {
    const judgments = ['pass', 'pass', 'fail', 'unsure', 'skipped-budget', 'skipped-budget', 'skipped-budget'].map((v) => judgment(v as Judgment['verdict']));
    expect(build(outcome({ judgments })).summary.judgments).toEqual({ pass: 2, fail: 1, unsure: 1, skipped: 3 });
  });

  it('exits 3 for a judgment skipped for budget, and 0 for a failed judgment', () => {
    expect(build(outcome({ judgments: [judgment('skipped-budget')] })).summary.exitCode).toBe(3);
    expect(build(outcome({ judgments: [judgment('fail')] })).summary.exitCode).toBe(0);
    expect(exitCodeFor(build(outcome({ judgments: [judgment('skipped-budget')] })))).toBe(3);
  });

  it('counts findings by status in the summary', () => {
    const r = build(outcome({ findings: [raw({ target: 'a' }), raw({ target: 'b', gating: false, suppressedBy: { pattern: 'x' } }), raw({ target: 'c', gating: false })] }));
    expect(r.summary).toMatchObject({ findings: 3, new: 2, suppressed: 1, baseline: 0, gating: 1 });
  });
});

describe('buildReport merged finding', () => {
  it('takes the highest severity of the group, and the message, selector, request, details and evidence of the first (narrowest) viewport', () => {
    const r = build(outcome({
      findings: [
        raw({ viewport: 1440, severity: 'critical', message: 'wide', selector: '.wide', evidence: { screenshot: 'wide.png' } }),
        raw({ viewport: 375, severity: 'low', message: 'narrow', selector: '.narrow', request: { method: 'GET', url: 'u', status: 404 }, details: { k: 1 }, evidence: { screenshot: 'narrow.png' } }),
        raw({ viewport: 768, severity: 'medium' }),
      ],
    }));
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      severity: 'critical', message: 'narrow', selector: '.narrow', request: { method: 'GET', url: 'u', status: 404 }, details: { k: 1 },
      evidence: { screenshot: 'narrow.png' }, viewports: [375, 768, 1440],
    });
  });

  it('keeps severity when a later raw is equal or lower, and omits optional fields that no raw has', () => {
    const r = build(outcome({ findings: [raw({ severity: 'medium', viewport: 375 }), raw({ severity: 'medium', viewport: 768 })] }));
    expect(r.findings[0]!.severity).toBe('medium');
    for (const key of ['selector', 'request', 'suppression', 'details']) expect(r.findings[0]).not.toHaveProperty(key);
  });

  it('sorts viewports numerically, not as text', () => {
    const r = build(outcome({ findings: [raw({ viewport: 1000 }), raw({ viewport: 200 }), raw({ viewport: 3000 })] }));
    expect(r.findings[0]!.viewports).toEqual([200, 1000, 3000]);
  });

  it('records the suppression of the raw that carried one', () => {
    const r = build(outcome({ findings: [raw({ gating: false, suppressedBy: { pattern: '.card', reason: 'known' } })] }));
    expect(r.findings[0]).toMatchObject({ status: 'suppressed', suppression: { pattern: '.card', reason: 'known' } });
  });

  it('does not gate when every raw of the group comes from a draft spec, and gates for an approved or unknown spec (D142)', () => {
    const specs = [spec('a', 'approved'), spec('d', 'draft')];
    const draftOnly = build(outcome({ findings: [raw({ specId: 'd', viewport: 375 }), raw({ specId: 'd', viewport: 768 })] }), specs);
    expect(draftOnly.findings[0]!.gating).toBe(false);
    const mixed = build(outcome({ findings: [raw({ specId: 'a', viewport: 375 }), raw({ specId: 'd', viewport: 768 })] }), specs);
    expect(mixed.findings[0]!.gating).toBe(true);
    expect(build(outcome({ findings: [raw({ specId: 'a' })] }), specs).findings[0]!.gating).toBe(true);
    expect(build(outcome({ findings: [raw({ specId: 'ghost' })] }), specs).findings[0]!.gating).toBe(true);
    expect(build(outcome({ findings: [raw({ specId: undefined })] }), specs).findings[0]!.gating).toBe(true);
  });

  it('does not gate when the check marked the raw non-gating, even if nothing suppressed it', () => {
    expect(build(outcome({ findings: [raw({ gating: false })] })).findings[0]).toMatchObject({ status: 'new', gating: false });
  });

  it('a finding gates if one viewport gates and another was a non-gating raw', () => {
    expect(build(outcome({ findings: [raw({ viewport: 375, gating: false }), raw({ viewport: 768, gating: true })] })).findings[0]!.gating).toBe(true);
  });
});

describe('buildReport urls of a group (D311)', () => {
  const at = (path: string, over: Partial<Raw> = {}): Raw => raw({ checkId: 'a11y', route: '/p/[id]', url: `http://x${path}`, target: 'label #q', details: { ruleId: 'label' }, ...over });

  it('a finding grouped over three URLs of one route lists them sorted', () => {
    const r = build(outcome({ findings: [at('/p/3'), at('/p/1'), at('/p/2')] }));
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.urls).toEqual(['http://x/p/1', 'http://x/p/2', 'http://x/p/3']);
  });

  it('a finding seen at one URL has no urls key, even at two viewports', () => {
    expect(build(outcome({ findings: [at('/p/1')] })).findings[0]).not.toHaveProperty('urls');
    expect(build(outcome({ findings: [at('/p/1', { viewport: 375 }), at('/p/1', { viewport: 1440 })] })).findings[0]).not.toHaveProperty('urls');
  });

  it('urls lists each URL once and stops at 20, keeping the first 20 in sorted order', () => {
    const findings = Array.from({ length: 25 }, (_, i) => at(`/p/${String(i).padStart(2, '0')}`));
    const urls = build(outcome({ findings: [...findings, at('/p/00', { viewport: 1440 })] })).findings[0]!.urls!;
    expect(urls).toHaveLength(20);
    expect(urls[0]).toBe('http://x/p/00');
    expect(urls[19]).toBe('http://x/p/19');
  });

  it('URLs that differ only in a sensitive query value are one URL, so the group has no urls key', () => {
    const r = build(outcome({ findings: [at('/reset?token=aaa'), at('/reset?token=bbb')] }));
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).not.toHaveProperty('urls');
  });

  it('urls are distinct and sorted as written in the report, not as they were seen (redaction can reorder)', () => {
    // raw order is token=a&z=1 < token=z&z=0, redacted order is the reverse
    const r = build(outcome({ findings: [at('/r?token=a&z=1'), at('/r?token=z&z=0'), at('/r?token=q&z=1'), at('/r?other=1')] }));
    const urls = r.findings[0]!.urls!;
    expect(urls).toEqual([...new Set(urls)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(urls).toEqual(['http://x/r?other=1', 'http://x/r?token=REDACTED&z=0', 'http://x/r?token=REDACTED&z=1']);
  });

  it('ReportSchema refuses more than 20 urls and keeps a report without the key valid', () => {
    const r = build(outcome({ findings: [at('/p/1'), at('/p/2')] }));
    const tooMany = Array.from({ length: 21 }, (_, i) => `http://x/${i}`);
    expect(ReportSchema.safeParse({ ...r, findings: [{ ...r.findings[0]!, urls: tooMany }] }).success).toBe(false);
    const { urls: _urls, ...without } = r.findings[0]!;
    expect(ReportSchema.safeParse({ ...r, findings: [without] }).success).toBe(true);
  });
});

describe('buildReport drafts (D131)', () => {
  const drafts = [
    { route: '/b', file: 'drafts/b.md', drafted: 'model' as const },
    { route: '/a', file: 'drafts/a.md', drafted: 'skeleton' as const },
  ];

  it('carries the drafts in the order given, field for field', () => {
    const r = build(outcome(), [], { ...meta, drafts });
    expect(r.drafts).toEqual(drafts);
  });

  it('omits the field when there are none, whether the meta has no drafts or an empty list', () => {
    expect(build(outcome())).not.toHaveProperty('drafts');
    expect(build(outcome(), [], { ...meta, drafts: [] })).not.toHaveProperty('drafts');
  });

  it('never gates, never counts as a finding and leaves the exit code alone', () => {
    const clean = build(outcome(), [], { ...meta, drafts });
    expect(clean.summary).toMatchObject({ findings: 0, new: 0, gating: 0, exitCode: 0 });
    const gated = build(outcome({ findings: [raw()] }), [spec('a', 'approved')], { ...meta, drafts });
    expect(gated.summary).toMatchObject({ findings: 1, gating: 1, exitCode: 1 });
    const without = build(outcome({ findings: [raw()] }), [spec('a', 'approved')]);
    expect({ ...gated.summary }).toEqual({ ...without.summary });
  });

  it('does not touch newRoutes: drafts and routes are separate fields', () => {
    const r = build(outcome(), [], { ...meta, newRoutes: ['/a', '/b', '/items/[id]'], drafts });
    expect(r.newRoutes).toEqual(['/a', '/b', '/items/[id]']);
    expect(r.drafts).toHaveLength(2);
  });

  it('is validated: a draft with an unknown drafted value, a missing file or a wrong type fails the report', () => {
    for (const bad of [
      [{ route: '/a', file: 'drafts/a.md', drafted: 'human' }],
      [{ route: '/a', drafted: 'model' }],
      [{ route: 1, file: 'x', drafted: 'model' }],
    ]) {
      expect(() => build(outcome(), [], { ...meta, drafts: bad as never }), JSON.stringify(bad)).toThrow();
    }
  });
});
