import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PERF_RULES } from '../packages/spec/src/perf.ts';
import { PERF_RULE_IDS, gate, gatePerf, lintHeldOutPerf, lintManifest, scoreCliRun, scorePerf, scoreRun, type EvalFinding, type ManifestItem, type ScorePage } from '../scripts/eval-score.ts';

const bug = (over: Partial<ManifestItem> = {}): ManifestItem => ({
  id: 'bug-overflow',
  route: '/products',
  check: 'overflow',
  expected: 'finding',
  modes: ['crawl', 'run'],
  match: { selectorIncludes: 'card' },
  ...over,
});
const trap = (over: Partial<ManifestItem> = {}): ManifestItem => ({
  id: 'trap-carousel',
  route: '/',
  check: 'overflow',
  expected: 'no-finding',
  modes: ['crawl', 'run'],
  match: { selectorIncludes: 'carousel' },
  ...over,
});
const clean = (over: Partial<ManifestItem> = {}): ManifestItem => ({
  id: 'clean-login',
  route: '/login',
  check: '*',
  expected: 'clean',
  modes: ['crawl', 'run'],
  match: {},
  ...over,
});
const finding = (over: Partial<EvalFinding> = {}): EvalFinding => ({
  source: 'overflow',
  route: '/products',
  viewports: [375],
  status: 'new',
  gating: true,
  message: 'Text is clipped',
  selector: 'li.card > h2',
  ...over,
});
const pass = (route: string, over: Partial<ScorePage> = {}): ScorePage => ({ route, viewport: 1440, status: 200, ...over });
// By default a report models a complete run that reached every route these tests name.
const ROUTES = ['/', '/products', '/login', '/compare', '/cart', '/orders', '/slow'];
const report = (findings: EvalFinding[], exitCode = 1, pages: ScorePage[] = ROUTES.map((r) => pass(r)), budgetExhausted = false) => ({
  findings,
  pages,
  summary: { exitCode, budgetExhausted },
});
const opts = { mode: 'crawl' as const, flows: false, model: false };
// perf findings are advisory: never gating, never carrying a selector; the rule id is in details
const perfFinding = (over: Partial<EvalFinding> = {}): EvalFinding =>
  finding({ source: 'perf', gating: false, selector: undefined, message: 'x', details: { ruleId: 'large-js' }, ...over });
const perfBug = (over: Partial<ManifestItem> = {}): ManifestItem => bug({ id: 'bug-perf', check: 'perf', match: { rule: 'large-js' }, ...over });
const perfTrap = (over: Partial<ManifestItem> = {}): ManifestItem =>
  trap({ id: 'trap-perf', route: '/', check: 'perf', match: { rule: 'unused-js' }, ...over });

describe('scoreRun', () => {
  it('counts a finding that matches a bug toward recall', () => {
    const s = scoreRun(report([finding()]), [bug()], opts);
    expect(s).toMatchObject({ applicable: 1, found: ['bug-overflow'], missed: [], recall: 1, falsePositives: [], trapHits: [], exitCode: 1, cleanRouteFindings: 0 });
    expect(gate(s).pass).toBe(true);
  });

  it('matches on check, route, selector, rule, request, url, message and viewport', () => {
    const items: ManifestItem[] = [
      bug({ id: 'wrong-route', route: '/other' }),
      bug({ id: 'wrong-check', check: 'vitals' }),
      bug({ id: 'wrong-selector', match: { selectorIncludes: 'nope' } }),
      bug({ id: 'wrong-viewport', viewports: [1440] }),
      bug({ id: 'right-viewport', viewports: [375] }),
      bug({ id: 'rule', check: 'a11y', match: { rule: 'label' } }),
      bug({ id: 'request', check: 'failed-requests', match: { request: 'GET /api/x' } }),
      bug({ id: 'url', check: 'broken-links', match: { url: '/blog/missing' } }),
      bug({ id: 'message', check: 'console', match: { messageIncludes: 'boom' } }),
    ];
    const findings: EvalFinding[] = [
      finding(),
      finding({ source: 'a11y', details: { ruleId: 'label' } }),
      finding({ source: 'failed-requests', request: { method: 'GET', url: 'http://h/api/x?y=1', status: 404 } }),
      finding({ source: 'broken-links', details: { url: 'http://h/blog/missing-post' } }),
      finding({ source: 'console', message: 'Uncaught boom' }),
    ];
    const s = scoreRun(report(findings), items, opts);
    expect(s.found.sort()).toEqual(['message', 'request', 'right-viewport', 'rule', 'url']);
    expect(s.missed.sort()).toEqual(['wrong-check', 'wrong-route', 'wrong-selector', 'wrong-viewport']);
  });

  it('counts a missing bug against recall and fails the gate', () => {
    const s = scoreRun(report([]), [bug()], opts);
    expect(s).toMatchObject({ recall: 0, missed: ['bug-overflow'] });
    expect(gate(s)).toMatchObject({ pass: false });
    expect(gate(s).reasons.join()).toMatch(/recall/);
  });

  it('counts an unmatched finding as a false positive and fails the gate', () => {
    const s = scoreRun(report([finding(), finding({ route: '/cart', selector: 'x' })]), [bug()], opts);
    expect(s.recall).toBe(1);
    expect(s.falsePositives).toHaveLength(1);
    expect(gate(s)).toMatchObject({ pass: false });
    expect(gate(s).reasons.join()).toMatch(/false positive/);
  });

  it('lists the trap id when a trap is hit', () => {
    const s = scoreRun(report([finding(), finding({ route: '/', selector: 'div.carousel' })]), [bug(), trap()], opts);
    expect(s.falsePositives).toHaveLength(1);
    expect(s.trapHits).toEqual(['trap-carousel']);
    expect(gate(s).pass).toBe(false);
  });

  it('lists a trap hit by a non-gating finding, because trap matching ignores gating', () => {
    const s = scoreRun(report([finding(), finding({ route: '/', selector: 'div.carousel', gating: false })]), [bug(), trap()], opts);
    expect(s.trapHits).toEqual(['trap-carousel']);
    expect(gate(s).pass).toBe(false);
  });

  it('never counts a suppressed finding, so an allowed trap passes', () => {
    const s = scoreRun(report([finding(), finding({ source: 'failed-requests', route: '/orders', status: 'suppressed', gating: false })]), [bug()], opts);
    expect(s.falsePositives).toEqual([]);
    expect(gate(s).pass).toBe(true);
  });

  it('does not count an item outside the mode, and a finding for it is a false positive', () => {
    const runOnly = bug({ id: 'run-only', modes: ['run'], check: 'console', match: { messageIncludes: 'x' } });
    const none = scoreRun(report([]), [bug(), runOnly], opts);
    expect(none.applicable).toBe(1);
    expect(none.missed).toEqual(['bug-overflow']);
    const run = scoreRun(report([]), [runOnly], { ...opts, mode: 'run' });
    expect(run.missed).toEqual(['run-only']);
    const stray = scoreRun(report([finding({ source: 'console', route: '/products', message: 'x' })]), [runOnly], opts);
    expect(stray.falsePositives).toHaveLength(1);
  });

  it('skips items that need flows or a model unless they are enabled', () => {
    const items = [
      bug({ id: 'flow-bug', modes: ['run'], needs: 'flows', check: 'console', match: { messageIncludes: 'a' } }),
      bug({ id: 'judge-bug', modes: ['run'], needs: 'model', check: 'judge', match: { messageIncludes: 'b' } }),
    ];
    expect(scoreRun(report([]), items, { mode: 'run', flows: false, model: false }).applicable).toBe(0);
    expect(scoreRun(report([]), items, { mode: 'run', flows: true, model: false }).applicable).toBe(1);
    expect(scoreRun(report([]), items, { mode: 'run', flows: true, model: true }).applicable).toBe(2);
  });

  it('treats no applicable bugs as full recall', () => {
    expect(scoreRun(report([], 0), [trap()], opts).recall).toBe(1);
  });

  it('rejects a planted bug found only as a non-gating finding', () => {
    const items = [bug({ id: 'bug-sideways-table', route: '/compare', match: { selectorIncludes: 'table' } })];
    const s = scoreRun(report([finding({ route: '/compare', selector: 'table', gating: false })]), items, opts);
    expect(s.recall).toBe(0);
    expect(s.missed).toEqual(['bug-sideways-table']);
    expect(gate(s).pass).toBe(false);
  });

  it('a bug found only non-gating is a miss but not a false positive', () => {
    const s = scoreRun(report([finding({ gating: false })]), [bug()], opts);
    expect(s.missed).toEqual(['bug-overflow']);
    expect(s.falsePositives).toEqual([]);
    expect(gate(s).reasons).toEqual(['recall 0%, missed: bug-overflow']);
  });

  it('a bug found only at the wrong viewport set is a miss but not a false positive', () => {
    const items = [bug({ id: 'bug-sideways-table', route: '/compare', viewports: [375, 768], match: { selectorIncludes: 'table' } })];
    const s = scoreRun(report([finding({ route: '/compare', selector: 'table', viewports: [375, 1440] })]), items, opts);
    expect(s.missed).toEqual(['bug-sideways-table']);
    expect(s.falsePositives).toEqual([]);
  });

  it('rejects a planted bug found only as a baseline finding', () => {
    const s = scoreRun(report([finding({ status: 'baseline' })]), [bug()], opts);
    expect(s.missed).toEqual(['bug-overflow']);
    expect(gate(s).pass).toBe(false);
  });

  it('rejects a wrong viewport set', () => {
    const items = [bug({ id: 'bug-sideways-table', route: '/compare', viewports: [375, 768], match: { selectorIncludes: 'table' } })];
    const wrong = scoreRun(report([finding({ route: '/compare', selector: 'table', viewports: [375, 1440] })]), items, opts);
    expect(wrong.missed).toEqual(['bug-sideways-table']);
    const superset = scoreRun(report([finding({ route: '/compare', selector: 'table', viewports: [375, 768, 1440] })]), items, opts);
    expect(superset.missed).toEqual(['bug-sideways-table']);
    const subset = scoreRun(report([finding({ route: '/compare', selector: 'table', viewports: [375] })]), items, opts);
    expect(subset.missed).toEqual(['bug-sideways-table']);
  });

  it('accepts the exact viewport set in any order', () => {
    const items = [bug({ id: 'bug-sideways-table', route: '/compare', viewports: [375, 768], match: { selectorIncludes: 'table' } })];
    const s = scoreRun(report([finding({ route: '/compare', selector: 'table', viewports: [768, 375] })]), items, opts);
    expect(s.found).toEqual(['bug-sideways-table']);
  });

  it('rejects exit code 0 with planted bugs', () => {
    const s = scoreRun(report([finding()], 0), [bug()], opts);
    expect(s.recall).toBe(1);
    expect(s.exitCode).toBe(0);
    expect(gate(s)).toEqual({ pass: false, reasons: ['planted bugs present but the run exited 0'] });
  });

  it('rejects exit code 2 with planted bugs', () => {
    const s = scoreRun(report([finding()], 2), [bug()], opts);
    expect(gate(s).reasons).toEqual(['planted bugs present but the run exited 2']);
  });

  it('rejects a finding on a clean control route', () => {
    const f = finding({ route: '/login', source: 'console', selector: undefined, message: 'Uncaught boom' });
    const s = scoreRun(report([finding(), f]), [bug(), clean()], opts);
    expect(s.cleanRouteFindings).toBe(1);
    expect(gate(s).pass).toBe(false);
    expect(gate(s).reasons.join()).toMatch(/1 finding\(s\) on clean control route\(s\): \/login/);
  });

  it('passes a clean control route with no findings and ignores clean items outside the mode', () => {
    const f = finding({ route: '/login', source: 'console', selector: undefined, message: 'Uncaught boom' });
    const ok = scoreRun(report([finding()]), [bug(), clean()], opts);
    expect(ok.cleanRouteFindings).toBe(0);
    expect(gate(ok).pass).toBe(true);
    const runOnlyClean = clean({ modes: ['run'] });
    expect(scoreRun(report([finding(), f]), [bug(), runOnlyClean], opts).cleanRouteFindings).toBe(0);
    expect(scoreRun(report([finding(), f]), [bug(), runOnlyClean], { ...opts, mode: 'run' }).cleanRouteFindings).toBe(1);
  });

  it('does not count a suppressed finding on a clean control route', () => {
    const f = finding({ route: '/login', status: 'suppressed', gating: false });
    expect(scoreRun(report([finding(), f]), [bug(), clean()], opts).cleanRouteFindings).toBe(0);
  });

  it('does not require exit code 1 when no bug is planted', () => {
    const s = scoreRun(report([], 0), [trap(), clean()], opts);
    expect(gate(s)).toEqual({ pass: true, reasons: [] });
  });

  describe('a run that did not complete (exit 1 hides every exit 3 cause, because the planted bugs gate)', () => {
    it('fails the gate when a clean control page had a check throw, though every bug was found', () => {
      const pages = [pass('/products'), pass('/login', { incomplete: ['a11y', 'vitals'] })];
      const s = scoreRun(report([finding()], 1, pages), [bug(), clean()], opts);
      expect(s).toMatchObject({ recall: 1, exitCode: 1, cleanRouteFindings: 0, falsePositives: [] });
      const g = gate(s);
      expect(g.pass).toBe(false);
      expect(g.reasons[0]).toMatch(/did not complete/);
      expect(g.reasons[0]).toContain('/login');
      expect(g.reasons[0]).toContain('a11y, vitals');
    });

    it('fails the gate when the time budget skipped a trap page', () => {
      const pages = [pass('/products'), pass('/', { status: null, skipped: 'time' })];
      const g = gate(scoreRun(report([finding()], 1, pages), [bug(), trap()], opts));
      expect(g.pass).toBe(false);
      expect(g.reasons.join()).toMatch(/did not complete.*\/.*time budget/);
    });

    it('names every incomplete pass, with its viewport', () => {
      const pages = [pass('/a', { viewport: 375, incomplete: ['console'] }), pass('/b', { viewport: 768, skipped: 'time' })];
      const s = scoreRun(report([finding()], 1, pages), [bug()], opts);
      expect(s.incompletePasses).toEqual(['/a @375: check threw: console', '/b @768: skipped for the time budget']);
    });

    it('fails the gate when the run exhausted its budget', () => {
      const g = gate(scoreRun(report([finding()], 1, [pass('/products')], true), [bug()], opts));
      expect(g.pass).toBe(false);
      expect(g.reasons.join()).toMatch(/budget/);
    });

    it('passes when every page pass completed', () => {
      const pages = [pass('/products'), pass('/login', { incomplete: [] })];
      expect(gate(scoreRun(report([finding()], 1, pages), [bug(), clean()], opts))).toEqual({ pass: true, reasons: [] });
    });
  });

  describe('a clean control or trap whose route no completed pass reached (it would score green having tested nothing)', () => {
    it('fails the gate naming a clean control the crawl never reached', () => {
      const s = scoreRun(report([finding()], 1, [pass('/products')]), [bug(), clean()], opts);
      expect(s).toMatchObject({ recall: 1, cleanRouteFindings: 0, falsePositives: [], unvisited: ['clean-login'] });
      expect(gate(s)).toEqual({ pass: false, reasons: ['clean control(s) and trap(s) whose route no completed page pass reached: clean-login'] });
    });

    it('fails the gate naming a trap whose route was never checked', () => {
      const s = scoreRun(report([finding()], 1, [pass('/products')]), [bug(), trap()], opts);
      expect(s.unvisited).toEqual(['trap-carousel']);
      expect(gate(s).reasons.join()).toContain('reached: trap-carousel');
    });

    it('does not count a pass that was skipped, that had a check throw, or whose navigation failed', () => {
      const pages = [pass('/', { status: null, skipped: 'time' }), pass('/login', { incomplete: ['console'] }), pass('/slow', { status: null })];
      const items = [trap(), clean(), clean({ id: 'clean-slow', route: '/slow' })];
      expect(scoreRun(report([finding()], 1, pages), [bug(), ...items], opts).unvisited).toEqual(['trap-carousel', 'clean-login', 'clean-slow']);
    });

    it('counts a route reached by one completed pass even when another viewport of it was skipped', () => {
      const pages = [pass('/login', { viewport: 375 }), pass('/login', { viewport: 1440, skipped: 'time', status: null })];
      expect(scoreRun(report([finding()], 1, pages), [bug(), clean()], opts).unvisited).toEqual([]);
    });

    it('asks only for the items that apply to the mode', () => {
      const runOnly = [trap({ modes: ['run'] }), clean({ modes: ['run'] })];
      const pages = [pass('/products')];
      expect(scoreRun(report([finding()], 1, pages), [bug(), ...runOnly], opts).unvisited).toEqual([]);
      expect(scoreRun(report([finding()], 1, pages), [bug(), ...runOnly], { ...opts, mode: 'run' }).unvisited).toEqual(['trap-carousel', 'clean-login']);
    });

    it('does not ask a planted bug to be visited: a missed bug is a recall failure of its own', () => {
      const s = scoreRun(report([], 1, []), [bug()], opts);
      expect(s.unvisited).toEqual([]);
      expect(gate(s).reasons).toEqual(['recall 0%, missed: bug-overflow']);
    });

    it('passes when every clean control and trap route has a completed pass', () => {
      const s = scoreRun(report([finding()], 1, [pass('/products'), pass('/login'), pass('/')]), [bug(), clean(), trap()], opts);
      expect(s.unvisited).toEqual([]);
      expect(gate(s)).toEqual({ pass: true, reasons: [] });
    });
  });

  describe('pending items', () => {
    const pending = bug({ id: 'bug-later', route: '/slow', check: 'vitals', match: { messageIncludes: 'lcp' }, pending: true });

    it('a pending planted bug that is not found does not fail the gate', () => {
      const s = scoreRun(report([finding()]), [bug(), pending], opts);
      expect(s).toMatchObject({ applicable: 1, recall: 1, found: ['bug-overflow'], missed: [], pending: { found: 0, total: 1 } });
      expect(gate(s)).toEqual({ pass: true, reasons: [] });
    });

    it('a pending planted bug that is found is not a false positive, and fails the gate until the flag is removed', () => {
      const f = finding({ source: 'vitals', route: '/slow', message: 'lcp 4s', selector: undefined });
      const s = scoreRun(report([finding(), f]), [bug(), pending], opts);
      expect(s.pending).toEqual({ found: 1, total: 1 });
      expect(s.falsePositives).toEqual([]);
      expect(gate(s).pass).toBe(false);
      expect(gate(s).reasons.join(' ')).toMatch(/1 pending item\(s\) are now detected/);
    });

    it('a pending item outside the mode is not in the pending total', () => {
      const s = scoreRun(report([finding()]), [bug(), { ...pending, modes: ['run'] }], opts);
      expect(s.pending).toEqual({ found: 0, total: 0 });
    });

    it('a pending bug reported non-gating is not a false positive and does not fail the gate', () => {
      const f = finding({ source: 'vitals', route: '/slow', message: 'lcp 4s', selector: undefined, gating: false });
      const s = scoreRun(report([finding(), f]), [bug(), pending], opts);
      expect(s.falsePositives).toEqual([]);
      expect(s.pending).toEqual({ found: 0, total: 1 });
      expect(gate(s)).toEqual({ pass: true, reasons: [] });
    });

    it('a pending bug reported as baseline or at another viewport set is not a false positive', () => {
      const baseline = finding({ source: 'vitals', route: '/slow', message: 'lcp 4s', selector: undefined, status: 'baseline' });
      const pinned = { ...pending, viewports: [375] };
      const wrongViewports = finding({ source: 'vitals', route: '/slow', message: 'lcp 4s', selector: undefined, viewports: [1440] });
      const s = scoreRun(report([finding(), baseline, wrongViewports]), [bug(), pinned], opts);
      expect(s.falsePositives).toEqual([]);
      expect(gate(s).pass).toBe(true);
    });

    it('pending items alone do not demand exit code 1', () => {
      const s = scoreRun(report([], 0), [pending], opts);
      expect(gate(s).pass).toBe(true);
    });
  });
});

// What `runCli` fills for one CLI run: the scoring wiring of `eval` reads exactly these fields.
const cliRun = (over: Partial<Parameters<typeof scoreCliRun>[0]> = {}): Parameters<typeof scoreCliRun>[0] => ({
  mode: 'crawl',
  findings: [finding()],
  passes: ROUTES.map((r) => pass(r)),
  exitCode: 1,
  budgetExhausted: false,
  ...over,
});

describe('scoreCliRun', () => {
  it('passes a run that is complete, exited 1 and found every planted bug', () => {
    const s = scoreCliRun(cliRun(), [bug(), clean()]);
    expect(s).toMatchObject({ applicable: 1, found: ['bug-overflow'], exitCode: 1, budgetExhausted: false, incompletePasses: [], unvisited: [] });
    expect(gate(s)).toEqual({ pass: true, reasons: [] });
  });

  it('fails the gate when the run exhausted its budget, though every bug was found and every page completed', () => {
    const s = scoreCliRun(cliRun({ budgetExhausted: true }), [bug()]);
    expect(s).toMatchObject({ recall: 1, exitCode: 1, incompletePasses: [] });
    const g = gate(s);
    expect(g.pass).toBe(false);
    expect(g.reasons.join(' ')).toContain('exhausted its budget');
  });

  it('fails the gate when a clean-route pass was skipped for time, though every bug was found', () => {
    const passes = [pass('/products'), pass('/login', { status: null, skipped: 'time' })];
    const g = gate(scoreCliRun(cliRun({ passes }), [bug(), clean()]));
    expect(g.pass).toBe(false);
    expect(g.reasons.join(' ')).toContain('did not complete');
  });

  it('counts a bug that needs flows as applicable in mode run and not in mode crawl', () => {
    const flowBug = bug({ id: 'flow-bug', modes: ['crawl', 'run'], needs: 'flows', check: 'console', match: { messageIncludes: 'a' } });
    expect(scoreCliRun(cliRun({ mode: 'run' }), [flowBug]).applicable).toBe(1);
    expect(scoreCliRun(cliRun({ mode: 'crawl' }), [flowBug]).applicable).toBe(0);
  });

  it('does not count a bug that needs the model in either mode, because an eval run has no model', () => {
    const judgeBug = bug({ id: 'judge-bug', modes: ['crawl', 'run'], needs: 'model', check: 'judge', match: { messageIncludes: 'b' } });
    expect(scoreCliRun(cliRun({ mode: 'run' }), [judgeBug]).applicable).toBe(0);
    expect(scoreCliRun(cliRun({ mode: 'crawl' }), [judgeBug]).applicable).toBe(0);
  });

  it('reads the exit code of the run, so a run that exited 0 with planted bugs fails the gate', () => {
    const g = gate(scoreCliRun(cliRun({ exitCode: 0 }), [bug()]));
    expect(g.reasons).toEqual(['planted bugs present but the run exited 0']);
  });
});

describe('lintManifest', () => {
  it('rejects a planted bug item with an empty match object', () => {
    const errors = lintManifest([bug({ id: 'bug-loose', match: {} }), bug({ id: 'bug-ok' })]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('bug-loose');
    expect(errors[0]).toMatch(/empty match/);
  });

  it('allows an empty match on a no-finding trap and a clean control item', () => {
    expect(lintManifest([trap({ id: 'trap-wide', match: {} }), clean()])).toEqual([]);
  });

  it('reports every offending bug item', () => {
    const errors = lintManifest([bug({ id: 'bug-one', match: {} }), bug({ id: 'bug-two', match: {} })]);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('bug-one');
    expect(errors[1]).toContain('bug-two');
  });

  it('rejects a pending item that does not say why no check sees it yet', () => {
    const errors = lintManifest([bug({ id: 'bug-later', pending: true })]);
    expect(errors).toEqual(['manifest item bug-later: a pending item needs a pendingReason that says why no check detects it yet']);
  });

  it('rejects a pending item whose reason is blank', () => {
    const errors = lintManifest([bug({ id: 'bug-later', pending: true, pendingReason: '   ' })]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('bug-later');
  });

  it('accepts a pending item with a reason', () => {
    expect(lintManifest([bug({ id: 'bug-later', pending: true, pendingReason: 'no occlusion check yet' })])).toEqual([]);
  });

  it('rejects a pendingReason left on an item that is no longer pending', () => {
    const errors = lintManifest([bug({ id: 'bug-now-found', pendingReason: 'no occlusion check yet' })]);
    expect(errors).toEqual(['manifest item bug-now-found: has a pendingReason but is not pending; remove the reason with the flag']);
  });

  describe('match keys', () => {
    const accepted = 'selectorIncludes, request, rule, url, messageIncludes';

    it('rejects an unknown match key, which scoring would ignore and so accept any finding of the check', () => {
      expect(lintManifest([bug({ id: 'bug-typo', match: { selectorInclude: 'x' } as never })])).toEqual([
        `manifest item bug-typo: unknown match key "selectorInclude"; accepted: ${accepted}`,
      ]);
    });

    it('rejects an empty-string match value, which includes() matches against every message', () => {
      expect(lintManifest([bug({ id: 'bug-blank', match: { messageIncludes: '' } })])).toEqual(['manifest item bug-blank: match.messageIncludes is an empty string']);
    });

    it.each([
      ['a no-finding trap', trap({ id: 'trap-typo', match: { selectorInclude: 'x' } as never })],
      ['a clean control', clean({ id: 'clean-typo', match: { rule: 'a', nope: 'b' } as never })],
    ])('checks the match keys of %s as well', (_kind, item) => {
      expect(lintManifest([item]).some((e) => e.includes('unknown match key'))).toBe(true);
    });

    // Meval2 review #3 and #6: ' ' matches nearly every message, and a number is ignored or throws in scoring
    it.each([
      ['a space', ' '],
      ['tabs and a newline', '\t\n '],
    ])('rejects a blank value of %s, which includes() matches against almost every message', (_name, blank) => {
      expect(lintManifest([bug({ id: 'bug-space', match: { messageIncludes: blank } })])).toEqual(['manifest item bug-space: match.messageIncludes is blank (only whitespace)']);
    });

    it.each([
      ['a number', 5, '5'],
      ['null', null, 'null'],
      ['a list', ['a'], '["a"]'],
      ['an object', { a: 1 }, '{"a":1}'],
      ['a boolean', false, 'false'],
    ])('rejects %s as a match value', (_name, value, shown) => {
      expect(lintManifest([bug({ id: 'bug-type', match: { url: value } as never })])).toEqual([`manifest item bug-type: match.url must be a string, got ${shown}`]);
    });

    it('accepts a value with spaces around real text (positive control)', () => {
      expect(lintManifest([bug({ id: 'bug-pad', match: { messageIncludes: ' redirected ' } })])).toEqual([]);
    });

    it.each([
      ['missing', undefined, 'undefined'],
      ['null', null, 'null'],
      ['a string', 'x', '"x"'],
      ['a list', [], '[]'],
    ])('reports an item whose match is %s instead of throwing', (_name, match, shown) => {
      const message = `manifest item bug-nomatch: match must be an object (use {} for none), got ${shown}`;
      expect(lintManifest([bug({ id: 'bug-nomatch', match: match as never })])).toEqual([message]);
      expect(lintManifest([trap({ id: 'bug-nomatch', match: match as never })])).toEqual([message]);
      expect(lintManifest([clean({ id: 'bug-nomatch', match: match as never })])).toEqual([message]);
    });

    it('still lints the other items when one has no match', () => {
      const errors = lintManifest([bug({ id: 'bug-nomatch', match: undefined as never }), bug({ id: 'bug-loose', match: {} })]);
      expect(errors).toHaveLength(2);
      expect(errors[0]).toContain('bug-nomatch');
      expect(errors[1]).toContain('bug-loose');
    });

    it('rejects an empty-string value on a no-finding trap', () => {
      expect(lintManifest([trap({ id: 'trap-blank', match: { request: '' } })])).toEqual(['manifest item trap-blank: match.request is an empty string']);
    });

    it('accepts every documented match key with a value', () => {
      const match = { selectorIncludes: 'a', request: 'GET /x', rule: 'label', url: '/u', messageIncludes: 'm' };
      expect(lintManifest([bug({ id: 'bug-all', match })])).toEqual([]);
    });
  });

  describe('expected, modes and needs', () => {
    it.each([
      ['expected: "finding " (a trailing space)', bug({ id: 'bug-sp', expected: 'finding ' as never }), 'manifest item bug-sp: expected must be finding, no-finding or clean, got "finding "'],
      ['expected missing', bug({ id: 'bug-none', expected: undefined as never }), 'manifest item bug-none: expected must be finding, no-finding or clean, got "undefined"'],
      ['modes with a typo', bug({ id: 'bug-mode', modes: ['crwal'] as never }), 'manifest item bug-mode: modes must be a non-empty list of crawl or run, got ["crwal"]'],
      ['modes empty', bug({ id: 'bug-nomodes', modes: [] }), 'manifest item bug-nomodes: modes must be a non-empty list of crawl or run, got []'],
      ['needs with a typo', bug({ id: 'bug-needs', needs: 'flow' as never }), 'manifest item bug-needs: needs must be flows or model when set, got "flow"'],
    ])('rejects %s', (_name, item, message) => {
      expect(lintManifest([item])).toEqual([message]);
    });

    it('accepts needs flows, needs model and no needs, and either mode alone', () => {
      const items = [
        bug({ id: 'bug-flows', needs: 'flows', modes: ['run'] }),
        bug({ id: 'bug-model', needs: 'model', modes: ['run'] }),
        bug({ id: 'bug-crawl', modes: ['crawl'] }),
      ];
      expect(lintManifest(items)).toEqual([]);
    });
  });

  describe('check "*" and clean items', () => {
    it('rejects a clean item that names a check, which scoring ignores', () => {
      expect(lintManifest([clean({ id: 'clean-x', check: 'overflow' })])).toEqual(['manifest item clean-x: a clean item must use check "*", got "overflow"']);
    });

    it('rejects a clean item with a non-empty match, which scoring ignores', () => {
      expect(lintManifest([clean({ id: 'clean-y', match: { rule: 'label' } })])).toEqual(['manifest item clean-y: a clean item must have an empty match, got rule']);
    });

    it('rejects check "*" on a no-finding trap, which could never match a finding', () => {
      expect(lintManifest([trap({ id: 'trap-star', check: '*' })])).toEqual(['manifest item trap-star: check "*" is only allowed on a clean item']);
    });

    it('rejects check "*" on a planted bug', () => {
      expect(lintManifest([bug({ id: 'bug-star', check: '*' })])).toEqual(['manifest item bug-star: check "*" is only allowed on a clean item']);
    });

    it('accepts a clean item with check "*" and an empty match', () => {
      expect(lintManifest([clean()])).toEqual([]);
    });
  });

  describe('perf items', () => {
    const rules =
      'oversized-image, uncompressed-text, no-cache-static, large-js, heavy-page, slow-api, render-blocking, lazy-offscreen, unused-js, slow-load, slow-request, budget-lcp, budget-cls, budget-transfer, budget-requests';

    it.each([
      ['no match.rule', perfBug({ match: { messageIncludes: 'x' } })],
      ['an unknown rule', perfBug({ match: { rule: 'huge-js' } })],
      ['a trap with no match.rule', perfTrap({ id: 'bug-perf', match: {} })],
    ])('rejects a perf item with %s', (_name, item) => {
      expect(lintManifest([item])).toEqual([`manifest item bug-perf: a perf item needs match.rule, one of ${rules}`]);
    });

    it('lists exactly the rule ids the perf check can report, in the order of the spec package', () => {
      expect(PERF_RULE_IDS).toEqual([...PERF_RULES]);
    });

    it('accepts a perf bug and a perf trap that name one of the 13 rules, and a clean control', () => {
      const budget = perfBug({ id: 'bug-budget', match: { rule: 'budget-requests' } });
      expect(lintManifest([perfBug(), perfTrap(), budget, clean()])).toEqual([]);
    });
  });

  it('accepts the buggy-shop manifest, as eval lints it at run time', () => {
    const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'buggy-shop', 'manifest.json');
    expect(lintManifest(JSON.parse(readFileSync(file, 'utf8')) as ManifestItem[])).toEqual([]);
  });
});

describe('lintHeldOutPerf', () => {
  it('names every perf item of the held-out manifest, and nothing else', () => {
    expect(lintHeldOutPerf([bug(), perfBug({ id: 'bug-perf' }), clean(), perfTrap({ id: 'trap-perf' })])).toEqual([
      'held-out-vite does not score perf; remove bug-perf',
      'held-out-vite does not score perf; remove trap-perf',
    ]);
    expect(lintHeldOutPerf([bug(), trap(), clean()])).toEqual([]);
  });
});

describe('perf findings are scored apart from the gate', () => {
  it('scoreRun leaves a perf finding out of false positives and of clean-route findings', () => {
    const s = scoreRun(report([finding(), perfFinding({ route: '/login' })]), [bug(), clean()], opts);
    expect(s).toMatchObject({ falsePositives: [], cleanRouteFindings: 0, cleanRouteHits: [] });
    expect(gate(s).pass).toBe(true);
  });

  it('scoreRun does not count a perf manifest item toward recall', () => {
    const s = scoreRun(report([finding()]), [bug(), perfBug()], opts);
    expect(s).toMatchObject({ applicable: 1, found: ['bug-overflow'], missed: [], recall: 1 });
  });

  it('scoreRun does not list a perf trap or bug as unvisited', () => {
    const pages = ROUTES.filter((r) => r !== '/').map((r) => pass(r));
    const s = scoreRun(report([finding()], 1, pages), [bug(), perfTrap({ route: '/perf/ok' })], opts);
    expect(s.unvisited).toEqual([]);
  });

  describe('scorePerf', () => {
    it('counts a non-gating perf finding on the planted route as found', () => {
      const s = scorePerf(report([perfFinding()]), [perfBug()], 'crawl');
      expect(s).toMatchObject({ applicable: 1, found: ['bug-perf'], missed: [], recall: 1, falsePositives: [], trapHits: [], unreached: [] });
    });

    it('counts a baseline finding on any viewport set as found: only content decides', () => {
      const s = scorePerf(report([perfFinding({ status: 'baseline', viewports: [1440] })]), [perfBug({ viewports: [375] })], 'crawl');
      expect(s).toMatchObject({ found: ['bug-perf'], recall: 1 });
    });

    it.each([
      ['a suppressed finding', perfFinding({ status: 'suppressed' }), 0],
      ['a wrong rule', perfFinding({ details: { ruleId: 'unused-js' } }), 1],
      ['a wrong route', perfFinding({ route: '/cart' }), 1],
    ])('does not count %s', (_name, f, falsePositives) => {
      const s = scorePerf(report([f]), [perfBug()], 'crawl');
      expect(s).toMatchObject({ applicable: 1, found: [], missed: ['bug-perf'], recall: 0 });
      expect(s.falsePositives).toHaveLength(falsePositives);
    });

    it('reports an unplanted perf finding as a false positive and names the trap it hit', () => {
      const f = perfFinding({ route: '/', details: { ruleId: 'unused-js' } });
      const s = scorePerf(report([f]), [perfTrap()], 'crawl');
      expect(s.falsePositives).toEqual([f]);
      expect(s.trapHits).toEqual(['trap-perf']);
    });

    it('reports a perf finding on a clean control route as a false positive', () => {
      const f = perfFinding({ route: '/login' });
      const s = scorePerf(report([f]), [perfBug(), clean()], 'crawl');
      expect(s.falsePositives).toEqual([f]);
      expect(s.trapHits).toEqual([]);
    });

    it('ignores findings of other checks and items of other modes', () => {
      const s = scorePerf(report([finding()]), [bug(), perfBug({ modes: ['run'] })], 'crawl');
      expect(s).toMatchObject({ applicable: 0, found: [], missed: [], recall: 1, falsePositives: [], trapHits: [] });
    });

    it('does not treat a finding that matches a planted item of another mode as planted', () => {
      const s = scorePerf(report([perfFinding()]), [perfBug({ modes: ['run'] })], 'crawl');
      expect(s.falsePositives).toHaveLength(1);
    });

    it('lists a perf bug and a perf trap whose route no completed page pass reached', () => {
      const pages = [pass('/'), pass('/perf/bug', { status: null }), pass('/perf/skip', { skipped: 'time' }), pass('/perf/threw', { incomplete: ['perf'] })];
      const items = [
        perfTrap({ id: 'trap-null', route: '/perf/bug' }),
        perfBug({ id: 'bug-skipped', route: '/perf/skip' }),
        perfTrap({ id: 'trap-threw', route: '/perf/threw' }),
        perfTrap({ id: 'trap-ok', route: '/' }),
        perfTrap({ id: 'trap-other-mode', route: '/perf/elsewhere', modes: ['run'] }),
      ];
      expect(scorePerf(report([], 1, pages), items, 'crawl').unreached).toEqual(['trap-null', 'bug-skipped', 'trap-threw']);
    });
  });

  describe('gatePerf', () => {
    it('passes a run that found every planted item with no false positive', () => {
      expect(gatePerf(scorePerf(report([perfFinding()]), [perfBug(), perfTrap()], 'crawl'))).toEqual({ pass: true, reasons: [] });
    });

    it('fails on a miss and on a false positive, with the reasons in order', () => {
      const f = perfFinding({ route: '/', details: { ruleId: 'unused-js' } });
      const g = gatePerf(scorePerf(report([f]), [perfBug(), perfTrap()], 'crawl'));
      expect(g).toEqual({
        pass: false,
        reasons: ['perf recall 0%, missed: bug-perf', '1 perf false positive(s), trap hits: trap-perf: unused-js / x'],
      });
    });

    it('names a false positive that hit no trap without a trap list', () => {
      const f = perfFinding({ route: '/cart' });
      expect(gatePerf(scorePerf(report([f]), [], 'crawl')).reasons).toEqual(['1 perf false positive(s): large-js /cart x']);
    });

    it('lists a perf trap whose route no page pass completed, and fails on it', () => {
      const trapOnOk = perfTrap({ route: '/perf/ok' });
      const unreached = scorePerf(report([]), [trapOnOk], 'crawl');
      expect(unreached.unreached).toEqual(['trap-perf']);
      expect(gatePerf(unreached)).toEqual({ pass: false, reasons: ['perf item(s) not reached: trap-perf'] });
      const reached = scorePerf(report([], 1, [pass('/perf/ok')]), [trapOnOk], 'crawl');
      expect(reached.unreached).toEqual([]);
      expect(gatePerf(reached).pass).toBe(true);
    });
  });
});
