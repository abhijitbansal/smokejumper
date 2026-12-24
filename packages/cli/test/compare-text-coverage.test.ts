/**
 * The terminal's side of a coverage comparison (D419): what `smokejumper compare` prints, the end of the `compare:` line of a
 * run, and the checked counts of `history`.
 */
import { describe, expect, it } from 'vitest';
import type { ComparedRun, CompareExtras, CoverageChange, CoverageDiff, CoverageEffect, HistoryPoint, SpecDiff } from '@smokejumper/report';
import { compareText } from '../src/compare/line';
import { compareLines, historyLines } from '../src/compare/text';

const change = (kind: CoverageChange['kind'], effect: CoverageEffect, over: Partial<CoverageChange> = {}): CoverageChange => ({ effect, kind, subject: '', count: 1, names: [], ...over });

function coverageOf(changes: CoverageChange[], over: Partial<CoverageDiff> = {}): CoverageDiff {
  const n = (effect: CoverageEffect): number => changes.filter((c) => c.effect === effect).length;
  return {
    changes, totals: { less: n('less'), softer: n('softer'), narrowed: n('narrowed'), more: n('more'), stricter: n('stricter'), neutral: n('neutral') },
    comparable: true, specsRecorded: { then: true, now: true }, specs: [], specsTotal: 0,
    softened: { rows: [], total: 0 }, ignoredNow: { rows: [], total: 0 }, ...over,
  };
}

const empty = { rows: [], total: 0 };
const run = (over: Partial<ComparedRun> = {}): ComparedRun => ({
  ref: 'then-ref', startedAt: '2026-12-01T10:00:00.000Z', command: 'run', baseURL: 'http://localhost:3000', toolVersion: '0.4.0', verdict: 'FAIL', how: 'group',
  fresh: empty, fixed: empty, nowGating: empty, still: 0, nowIgnored: 0, unseen: 0, notCompared: 0,
  notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0, rules: 0, cut: 0 }, slower: empty, faster: empty, transferCompared: true,
  config: { rows: [], total: 0 }, notes: [], ...over,
});

const LESS = change('route', 'less', { count: 3, names: ['/a', '/b', '/c'], cause: 'exclude' });
const SOFT = change('budget', 'softer', { subject: 'cart', route: '/cart', names: ['lcpMs'], then: '2500' });
const block = (lines: readonly string[]): string[] => lines.slice(1, lines.indexOf('new: none'));

describe('compareLines: what was checked', () => {
  it('prints the headline first, then less, softer and the rest under their own titles', () => {
    const changes = [LESS, SOFT, change('spec', 'narrowed', { count: 2 }), change('route', 'more'), change('budget', 'stricter', { route: '/pay', names: ['cls'], now: '0.1' })];
    const lines = compareLines(run({ coverage: coverageOf(changes) }), 'now-ref', 'PASS');
    expect(block(lines)).toEqual([
      'Passes now, but it checked less and judged more softly than the earlier run. 3 routes were left out by exclude and the LCP budget of /cart was removed.',
      'checked less:',
      '  3 routes were left out by exclude: /a, /b, /c',
      'judged more softly:',
      '  the LCP budget of /cart was removed',
      'also changed:',
      '  2 specs were not chosen for this run',
      '  1 more route was checked',
      '  the CLS budget of /pay was added',
    ]);
  });

  it('says nothing of a pass when the verdict of this run is not given', () => {
    expect(compareLines(run({ coverage: coverageOf([LESS]) }), 'now-ref')[1]).toBe('This run checked less than the earlier run. 3 routes were left out by exclude.');
  });

  it('prints no headline and still lists the changes when the runs cannot be compared', () => {
    const lines = compareLines(run({ coverage: coverageOf([LESS], { comparable: false }) }), 'now-ref', 'PASS');
    expect(block(lines)).toEqual(['checked less:', '  3 routes were left out by exclude: /a, /b, /c']);
  });

  it('prints 5 rows of a group and counts the rest, the ones the data cut off too', () => {
    const changes = Array.from({ length: 7 }, (_, i) => change('rule', 'less', { count: i + 1 }));
    const lines = compareLines(run({ coverage: coverageOf(changes, { totals: { less: 9, softer: 0, narrowed: 0, more: 0, stricter: 0, neutral: 0 } }) }), 'now-ref', 'PASS');
    const from = lines.indexOf('checked less:');
    expect(lines.slice(from, lines.indexOf('new: none'))).toEqual(['checked less:', '  1 rule was turned off', '  2 rules were turned off', '  3 rules were turned off', '  4 rules were turned off', '  5 rules were turned off', '  and 4 more']);
  });

  const spec = (id: string, lines: number, more = 0): SpecDiff => ({
    id, route: `/${id}`, change: 'changed', more, lines: Array.from({ length: lines }, (_, i) => ({ sign: '-' as const, part: 'step' as const, flow: 'pay', text: `step ${i + 1}` })),
  });

  it('prints the lines of a changed spec with their signs, 5 of them, and counts the rest', () => {
    const lines = compareLines(run({ coverage: coverageOf([], { specs: [spec('cart', 7, 3)], specsTotal: 1 }) }), 'now-ref', 'PASS');
    expect(block(lines)).toEqual([
      'spec cart (/cart): changed, 10 lines',
      '  - step of pay: step 1',
      '  - step of pay: step 2',
      '  - step of pay: step 3',
      '  - step of pay: step 4',
      '  - step of pay: step 5',
      '  and 5 more lines',
    ]);
  });

  it('prints 5 specs and counts the rest', () => {
    const specs = Array.from({ length: 6 }, (_, i) => spec(`s${i}`, 0));
    const lines = compareLines(run({ coverage: coverageOf([], { specs, specsTotal: 11 }) }), 'now-ref', 'PASS');
    expect(lines.filter((line) => line.startsWith('spec '))).toHaveLength(5);
    expect(lines).toContain('and 6 more specs differ');
  });

  it('says that the earlier run did not record its specs', () => {
    const lines = compareLines(run({ coverage: coverageOf([], { specsRecorded: { then: false, now: true } }) }), 'now-ref', 'PASS');
    expect(block(lines)).toEqual([]);
    expect(lines.at(-1)).toBe('note: The earlier run did not record its specs, so a change of a spec does not show here.');
  });

  it('lists under the settings the entries that were put in and taken out', () => {
    const config = { rows: [{ key: 'exclude', now: '40 entries', then: '2 entries', added: ['/a/**', '/b/**', '/c/**', '/d/**', '/e/**', '/f/**'], removed: ['/old'] }], total: 1 };
    const lines = compareLines(run({ config }), 'now-ref');
    expect(lines.slice(lines.indexOf('settings that differ: 1'))).toEqual([
      'settings that differ: 1',
      '  exclude: 2 entries then, 40 entries now',
      '    put in: /a/**, /b/**, /c/**, /d/**, /e/** and 1 more',
      '    taken out: /old',
    ]);
  });

  it('keeps a text of a report on its own line', () => {
    const changes = [change('rule', 'less', { names: ['x\n::error::pwned\u001b[31m'] })];
    const specs = [{ id: 'a\nb', route: '/x\u001b[31m', change: 'changed' as const, lines: [{ sign: '+' as const, part: 'step' as const, text: 'go\r\n::warning::no' }], more: 0 }];
    const lines = compareLines(run({ coverage: coverageOf(changes, { specs, specsTotal: 1 }) }), 'now-ref', 'PASS');
    expect(lines.filter((line) => /[\r\n\u001b]/.test(line))).toEqual([]);
    expect(lines.filter((line) => line.startsWith('::'))).toEqual([]);
  });

  it('prints the same lines as before for a comparison with no coverage', () => {
    expect(compareLines(run(), 'now-ref', 'PASS')).toEqual(['compare: now-ref (now) with then-ref (then), the previous run of the group', 'new: none', 'fixed: none', 'still there: none']);
  });
});

describe('compareText: the end of the compare line of a run', () => {
  const extras = (compared: ComparedRun): CompareExtras => ({ runs: [compared], selected: null, history: [], historyCut: false, trends: [], trendsTotal: 0 });
  const BASE = '0 new findings, 0 fixed, 0 still there since then-ref';

  it('ends with the counts of what was checked less and judged more softly', () => {
    const changes = [LESS, change('step', 'less', { count: 2, flow: 'pay' }), SOFT];
    expect(compareText(extras(run({ coverage: coverageOf(changes) })))).toBe(`${BASE}; checked less: 3 routes, 2 steps; judged more softly: 1 budget`);
  });

  it.each<[string, CoverageDiff]>([
    ['nothing changed', coverageOf([])],
    ['only this call left specs out', coverageOf([change('spec', 'narrowed'), change('route', 'more')])],
    ['the runs cannot be compared', coverageOf([LESS], { comparable: false })],
  ])('adds nothing when %s', (_name, coverage) => {
    expect(compareText(extras(run({ coverage })))).toBe(BASE);
  });

  it('prints nothing at all across tool versions', () => {
    expect(compareText(extras(run({ notes: ['tool-version'], coverage: coverageOf([LESS]) })))).toBeUndefined();
  });
});

describe('historyLines: what each run was asked to check', () => {
  const point = (ref: string, over: Partial<HistoryPoint> = {}): HistoryPoint => ({ ref, startedAt: '2026-12-01T10:00:00.000Z', verdict: 'PASS', must: 0, should: 0, medianLcpMs: null, pages: 3, current: false, ...over });

  it('has a CHECKED column with the counts, and a dash where a run has none', () => {
    const lines = historyLines([point('a'), point('b', { checked: { routes: 4, flows: null, steps: null } }), point('c', { current: true, checked: { routes: 2, flows: 1, steps: 9 } })]);
    expect(lines.map((line) => line.split(/ {2,}/).at(-1))).toEqual(['CHECKED', '-', '4 routes', '2 routes, 1 flow, 9 steps']);
  });

  it('has no CHECKED column when no run holds the counts', () => {
    expect(historyLines([point('a')])[0]).toMatch(/MEDIAN LCP$/);
  });
});
