import { describe, expect, it } from 'vitest';
import { gate, scoreRun, type EvalFinding, type ManifestItem } from '../scripts/eval-score.ts';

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
const finding = (over: Partial<EvalFinding> = {}): EvalFinding => ({
  source: 'overflow',
  route: '/products',
  viewports: [375],
  status: 'new',
  message: 'Text is clipped',
  selector: 'li.card > h2',
  ...over,
});
const opts = { mode: 'crawl' as const, flows: false, model: false };

describe('scoreRun', () => {
  it('counts a finding that matches a bug toward recall', () => {
    const s = scoreRun({ findings: [finding()] }, [bug()], opts);
    expect(s).toMatchObject({ applicable: 1, found: ['bug-overflow'], missed: [], recall: 1, falsePositives: [], trapHits: [] });
    expect(gate(s).pass).toBe(true);
  });

  it('matches on check, route, selector, rule, request, url, message and viewport', () => {
    const items: ManifestItem[] = [
      bug({ id: 'wrong-route', route: '/other' }),
      bug({ id: 'wrong-check', check: 'vitals' }),
      bug({ id: 'wrong-selector', match: { selectorIncludes: 'nope' } }),
      bug({ id: 'wrong-viewport', viewports: [1440] }),
      bug({ id: 'right-viewport', viewports: [375, 768] }),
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
    const s = scoreRun({ findings }, items, opts);
    expect(s.found.sort()).toEqual(['message', 'request', 'right-viewport', 'rule', 'url']);
    expect(s.missed.sort()).toEqual(['wrong-check', 'wrong-route', 'wrong-selector', 'wrong-viewport']);
  });

  it('counts a missing bug against recall and fails the gate', () => {
    const s = scoreRun({ findings: [] }, [bug()], opts);
    expect(s).toMatchObject({ recall: 0, missed: ['bug-overflow'] });
    expect(gate(s)).toMatchObject({ pass: false });
    expect(gate(s).reasons.join()).toMatch(/recall/);
  });

  it('counts an unmatched finding as a false positive and fails the gate', () => {
    const s = scoreRun({ findings: [finding(), finding({ route: '/cart', selector: 'x' })] }, [bug()], opts);
    expect(s.recall).toBe(1);
    expect(s.falsePositives).toHaveLength(1);
    expect(gate(s)).toMatchObject({ pass: false });
    expect(gate(s).reasons.join()).toMatch(/false positive/);
  });

  it('lists the trap id when a trap is hit', () => {
    const s = scoreRun({ findings: [finding(), finding({ route: '/', selector: 'div.carousel' })] }, [bug(), trap()], opts);
    expect(s.falsePositives).toHaveLength(1);
    expect(s.trapHits).toEqual(['trap-carousel']);
    expect(gate(s).pass).toBe(false);
  });

  it('never counts a suppressed finding, so an allowed trap passes', () => {
    const s = scoreRun({ findings: [finding(), finding({ source: 'failed-requests', route: '/orders', status: 'suppressed' })] }, [bug()], opts);
    expect(s.falsePositives).toEqual([]);
    expect(gate(s).pass).toBe(true);
  });

  it('does not count an item outside the mode, and a finding for it is a false positive', () => {
    const runOnly = bug({ id: 'run-only', modes: ['run'], check: 'console', match: {} });
    const none = scoreRun({ findings: [] }, [bug(), runOnly], opts);
    expect(none.applicable).toBe(1);
    expect(none.missed).toEqual(['bug-overflow']);
    const run = scoreRun({ findings: [] }, [runOnly], { ...opts, mode: 'run' });
    expect(run.missed).toEqual(['run-only']);
    const stray = scoreRun({ findings: [finding({ source: 'console', route: '/products' })] }, [runOnly], opts);
    expect(stray.falsePositives).toHaveLength(1);
  });

  it('skips items that need flows or a model unless they are enabled', () => {
    const items = [bug({ id: 'flow-bug', modes: ['run'], needs: 'flows', check: 'console', match: {} }), bug({ id: 'judge-bug', modes: ['run'], needs: 'model', check: 'judge', match: {} })];
    expect(scoreRun({ findings: [] }, items, { mode: 'run', flows: false, model: false }).applicable).toBe(0);
    expect(scoreRun({ findings: [] }, items, { mode: 'run', flows: true, model: false }).applicable).toBe(1);
    expect(scoreRun({ findings: [] }, items, { mode: 'run', flows: true, model: true }).applicable).toBe(2);
  });

  it('treats no applicable bugs as full recall', () => {
    expect(scoreRun({ findings: [] }, [trap()], opts).recall).toBe(1);
  });
});
