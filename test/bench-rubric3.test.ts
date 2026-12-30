import { describe, expect, it } from 'vitest';
import type { SetupLabels, Severity } from '../bench/labels';
import { foundByWeight, setupPerAgent, withoutListedSmall } from '../bench/rubric3';
import type { Listed } from '../bench/score';

const item = (list: 'A' | 'B', severity: Severity, hit: boolean): Listed => ({ site: 'alpha', list, item: `${list}-${severity}-${hit}`, severity, hit });

describe('foundByWeight: real problems are found (20), by severity', () => {
  it('counts a high one 3, a medium one 2 and a low one 1, and takes the mean of both lists', () => {
    // list A finds 3 + 1 of 6, list B 2 of 3
    const items = [item('A', 'high', true), item('A', 'medium', false), item('A', 'low', true), item('B', 'medium', true), item('B', 'low', false)];
    expect(foundByWeight(items)).toBeCloseTo(20 * ((4 / 6 + 2 / 3) / 2), 9);
  });
  it('a critical one counts like a high one', () => {
    expect(foundByWeight([item('A', 'critical', true), item('A', 'high', false)])).toBe(10);
  });
  it('a missed low one costs less than a missed high one', () => {
    const missing = (severity: Severity): number => foundByWeight((['high', 'medium', 'low'] as const).map((s) => item('A', s, s !== severity)));
    expect([missing('low'), missing('medium'), missing('high')].map((points) => Number(points.toFixed(2)))).toEqual([16.67, 13.33, 10]);
  });
  it('a list without an item is left out, and no list at all gives 0', () => {
    expect(foundByWeight([item('B', 'low', true)])).toBe(20);
    expect(foundByWeight([])).toBe(0);
  });
});

describe('withoutListedSmall: no second penalty', () => {
  const row = (id: string, label: 'real' | 'trivial' | 'false', line?: string) => ({ id, site: 'alpha', label, defect: 1, ...(line === undefined ? {} : { line }) });
  it('leaves out a trivial finding that names a listed problem, and nothing else', () => {
    const rows = [row('R1', 'trivial'), row('R2', 'trivial'), row('R3', 'real'), row('R4', 'false'), row('R5', 'trivial', 'line 1')];
    expect(withoutListedSmall(rows, new Set(['alpha R1', 'alpha R3', 'alpha R4', 'alpha R5', 'beta R2'])).map(({ id }) => id)).toEqual(['R2', 'R3', 'R4', 'R5']);
  });
});

describe('setupPerAgent: setup is easy (10), for one user', () => {
  const sources = new Map([
    ['S1', { site: 'alpha', variant: 'before' as const }], ['S2', { site: 'alpha', variant: 'before' as const }], ['S3', { site: 'beta', variant: 'before' as const }],
    ['S4', { site: 'alpha', variant: 'before2' as const }], ['S5', { site: 'alpha', variant: 'after' as const }],
  ]);
  const obstacles = [{ n: 1, name: 'one', weight: 3, blocked: true }, { n: 2, name: 'two', weight: 2, blocked: true }, { n: 3, name: 'three', weight: 3, blocked: false }];
  const note = (id: string, obstacle: number[], kind: 'tool' | 'site' = 'tool') => ({ id, kind, obstacle });
  const labels = (notes: SetupLabels['notes'], of: SetupLabels['obstacles'] = obstacles): SetupLabels => ({ notes, obstacles: of });

  it('takes the full weight of what blocked the agent of a site, each once, and the mean over the agents', () => {
    const result = setupPerAgent(labels([note('S1', [1, 3]), note('S2', [1, 2]), note('S3', [2]), note('S4', [2]), note('S5', [3])]), sources, ['alpha', 'beta']);
    expect(result!.before).toEqual([5, 8]);
    expect(result!.after).toEqual([10, 10]);
  });
  it('one agent with many obstacles has 0 and takes nothing from another', () => {
    const heavy = Array.from({ length: 5 }, (_, i) => ({ n: i, name: `o${i}`, weight: 3, blocked: true }));
    expect(setupPerAgent(labels([note('S1', [0, 1, 2, 3, 4])], heavy), sources, ['alpha', 'beta'])!.before).toEqual([0, 10]);
  });
  it('leaves out what is a fault of the site or the agent’s own program', () => {
    expect(setupPerAgent(labels([note('S1', [1], 'site')]), sources, ['alpha'])!.before).toEqual([10]);
  });
  it('gives every agent the full points where the notes hold no obstacle at all', () => {
    expect(setupPerAgent(labels([note('S1', [], 'site'), note('S5', [], 'site')], []), sources, ['alpha', 'beta'])).toEqual({ before: [10, 10], after: [10, 10] });
  });
  it('has no figure for labels that do not say who was blocked', () => {
    expect(setupPerAgent(labels([note('S1', [1])], [{ n: 1, name: 'one', weight: 3 }]), sources, ['alpha'])).toBeUndefined();
    expect(setupPerAgent(labels([], []), sources, ['alpha'])).toBeUndefined();
  });
});
