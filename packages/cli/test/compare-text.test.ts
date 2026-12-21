import { describe, expect, it } from 'vitest';
import type { CompareProblem, ComparedRun, HistoryPoint } from '@smokejumper/report';
import { compareLines, historyLines, nearestRoutes, routeLines, type RoutePoint } from '../src/compare/text';

const problem = (over: Partial<CompareProblem> = {}): CompareProblem => ({
  groupKey: 'g',
  source: 'overflow',
  level: 'must',
  route: '/checkout',
  routes: 1,
  viewports: [375],
  message: 'Text is clipped',
  ...over,
});

function run(over: Partial<ComparedRun> = {}): ComparedRun {
  const none = { rows: [], total: 0 };
  return {
    ref: 'pr-42/20261216-100000-a1b1',
    startedAt: '2026-12-16T10:00:00.000Z',
    command: 'run',
    baseURL: 'http://localhost:3000',
    toolVersion: '0.4.0',
    verdict: 'PASS',
    how: 'group',
    fresh: none,
    fixed: none,
    nowGating: none,
    still: 0,
    nowIgnored: 0,
    unseen: 0,
    notCompared: 0,
    notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0, rules: 0, cut: 0 },
    slower: none,
    faster: none,
    transferCompared: false,
    config: { rows: [], total: 0 },
    notes: [],
    ...over,
  };
}

const NOW = 'pr-42/20261218-100000-a1b3';

describe('compareLines: the short result of a comparison', () => {
  it('names the two runs, the older as then, and says how it was chosen', () => {
    const [first] = compareLines(run(), NOW);
    expect(first).toBe(`compare: ${NOW} (now) with pr-42/20261216-100000-a1b1 (then), the previous run of the group`);
    expect(compareLines(run({ how: 'chosen' }), NOW)[0]).toContain('the run you chose');
    expect(compareLines(run({ how: 'command-and-base-url' }), NOW)[0]).toContain('the previous run of the same command and address');
  });

  it('counts each result on a line of its own, in the order of the design, and says there is nothing when there is nothing', () => {
    const lines = compareLines(
      run({
        fresh: { rows: [problem()], total: 2 },
        fixed: { rows: [problem({ level: 'should' })], total: 1 },
        nowGating: { rows: [problem()], total: 1 },
        still: 4,
        nowIgnored: 3,
      }),
      NOW,
    );
    expect(lines.filter((l) => /^[a-z ,]+:/.test(l))).toEqual([
      expect.stringContaining('compare:'),
      'new: 2 problems',
      'fixed: 1 problem',
      'fails the run now, and did not then: 1 problem',
      'still there: 4 problems',
      'ignored now: 3 problems',
    ]);
    expect(compareLines(run(), NOW).slice(1)).toEqual(['new: none', 'fixed: none', 'still there: none']);
  });

  it('finding M6: problems that are ignored now are counted on a line of their own, also when none is still there', () => {
    const only = compareLines(run({ still: 0, nowIgnored: 3 }), NOW);
    expect(only).toContain('still there: none');
    expect(only).toContain('ignored now: 3 problems');
    expect(compareLines(run({ nowIgnored: 1 }), NOW)).toContain('ignored now: 1 problem');
    expect(compareLines(run({ still: 2 }), NOW).join('\n')).not.toContain('ignored now');
  });

  it('lists a row with its level, check, route, how many more routes and the message', () => {
    const lines = compareLines(run({ fresh: { rows: [problem({ routes: 3, moreRoutes: 2, viewports: [375, 1440] })], total: 1 } }), NOW);
    expect(lines).toContain('  must overflow /checkout and on 2 more routes (375, 1440): Text is clipped');
  });

  it('shows 5 rows of a list and counts the rest', () => {
    const rows = Array.from({ length: 8 }, (_, i) => problem({ groupKey: `g${i}`, route: `/r${i}` }));
    const lines = compareLines(run({ fresh: { rows, total: 8 } }), NOW);
    expect(lines.filter((l) => l.startsWith('  must'))).toHaveLength(5);
    expect(lines).toContain('  and 3 more');
  });

  it('says why a problem is not checked, in words, and what was not compared or not seen', () => {
    const lines = compareLines(run({ notChecked: { problems: 5, pages: 38, widths: 1, checks: 2, flows: 1, rules: 0, cut: 0 }, notCompared: 2, unseen: 3 }), NOW);
    expect(lines).toContain('not checked in this run: 5 problems (this run did not have 38 pages, 1 screen size on some pages and 2 checks of the earlier run; 1 flow of the earlier run did not run as far)');
    expect(lines).toContain('not compared: 2 problems (a list was cut in one of the runs, or a limit that can hide them differs)');
    expect(lines).toContain('not seen before: 3 problems (the earlier run did not look for them)');
  });

  it.each([
    ['rules that are off now', { rules: 3, cut: 0 }, '(3 rules that were on are off now)'],
    ['one rule that is off now', { rules: 1, cut: 0 }, '(1 rule that was on is off now)'],
    ['a list that was cut', { rules: 0, cut: 2 }, '(a list was cut on 2 routes)'],
    ['flows that did not run as far', { rules: 0, cut: 0, flows: 2 }, '(2 flows of the earlier run did not run as far)'],
    ['all of it, with a page that this run did not load', { rules: 2, cut: 1, pages: 4, flows: 1 }, '(this run did not have 4 pages of the earlier run; 1 flow of the earlier run did not run as far; 2 rules that were on are off now; a list was cut on 1 route)'],
  ])('finding F9: says what this run did less when it has %s, with no problem counted', (_name, over, tail) => {
    const lines = compareLines(run({ notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0, ...over } }), NOW);
    expect(lines).toContain(`not checked in this run: 0 problems ${tail}`);
  });

  it('finding F9e: says nothing of what was not checked when nothing is missing (control)', () => {
    expect(compareLines(run(), NOW).join('\n')).not.toContain('not checked in this run');
  });

  it('lists pages that got slower and faster with the LCP of both runs, and the transfer when it was compared', () => {
    const page = (changed: Array<'lcp' | 'transfer'>) => ({ route: '/a', path: '/a', viewport: 375, before: { lcpMs: 1000, transferBytes: 100 * 1024 }, now: { lcpMs: 1500, transferBytes: 300 * 1024 }, changed });
    const lines = compareLines(run({ slower: { rows: [page(['lcp', 'transfer'])], total: 1 }, faster: { rows: [page(['lcp'])], total: 1 }, transferCompared: true }), NOW);
    expect(lines).toContain('slower: 1 page');
    expect(lines).toContain('  /a at 375: LCP 1000 ms to 1500 ms; transfer 100 KB to 300 KB');
    expect(lines).toContain('faster: 1 page');
    expect(lines).toContain('  /a at 375: LCP 1000 ms to 1500 ms');
  });

  it('lists the settings that differ, and says when a run did not store its settings', () => {
    expect(compareLines(run({ config: { rows: [{ key: 'perf.slowApiMs', now: '800', then: '500' }], total: 1 } }), NOW)).toContain('  perf.slowApiMs: 500 then, 800 now');
    expect(compareLines(run(), NOW).join('\n')).not.toContain('settings');
    const unstored = compareLines(run({ config: null }), NOW);
    expect(unstored).toContain('settings: not compared, a run did not store its settings');
    expect(unstored.join('\n')).not.toContain('settings that differ');
  });

  it('says in one line each how the two runs differ', () => {
    const lines = compareLines(run({ notes: ['tool-version', 'no-record', 'auth'] }), NOW);
    expect(lines).toContain('note: the tool changed between these runs, so a list may differ for that reason');
    expect(lines).toContain('note: a run was made before 0.4 and did not record what it looked at, so the comparison is weaker');
    expect(lines).toContain('note: the two runs used a different sign-in');
  });

  it('prints a value from a report as one plain line', () => {
    const lines = compareLines(run({ fresh: { rows: [problem({ message: 'bad\n::error::pwned\u001b[31m', route: '/x\ny' })], total: 1 } }), NOW);
    for (const line of lines) {
      expect(line).not.toContain('\n');
      expect(line).not.toContain('\u001b');
    }
    expect(lines.join(' ')).toContain('::error::pwned');
  });
});

describe('historyLines and routeLines', () => {
  const point = (ref: string, over: Partial<HistoryPoint> = {}): HistoryPoint => ({ ref, startedAt: '2026-12-16T10:00:00.000Z', verdict: 'PASS', must: 0, should: 1, medianLcpMs: 1200, pages: 3, current: false, ...over });

  it('a table of the runs, oldest first, the newest marked, with a dash where a run has no LCP', () => {
    const text = historyLines([point('r1', { medianLcpMs: null, verdict: 'FAIL', must: 2 }), point('r2', { current: true })]).join('\n');
    expect(text).toMatch(/REF\s+STARTED\s+VERDICT\s+MUST\s+SHOULD\s+PAGES\s+MEDIAN LCP/);
    expect(text).toMatch(/r1\s+2026-12-16T10:00:00.000Z\s+FAIL\s+2\s+1\s+3\s+-\n?/);
    expect(text).toMatch(/r2 \(latest\)\s+2026-12-16T10:00:00.000Z\s+PASS\s+0\s+1\s+3\s+1200 ms/);
    expect(text).not.toContain('r1 (latest)');
  });

  it('a route: one table per screen size with LCP, CLS, INP and transfer, and a dash for a value a run does not have', () => {
    const points: RoutePoint[] = [
      { ref: 'r1', startedAt: '2026-12-16T10:00:00.000Z', viewport: 375, lcpMs: 900, cls: 0.01, inpMs: null, transferBytes: 2048 },
      { ref: 'r2', startedAt: '2026-12-17T10:00:00.000Z', viewport: 375, lcpMs: 1100, cls: 0, inpMs: 80, transferBytes: null },
      { ref: 'r2', startedAt: '2026-12-17T10:00:00.000Z', viewport: 1440, lcpMs: 700, cls: 0, inpMs: 40, transferBytes: 4096 },
    ];
    const lines = routeLines('/a', points);
    expect(lines[0]).toBe('route /a');
    expect(lines).toContain('375 px');
    expect(lines).toContain('1440 px');
    const text = lines.join('\n');
    expect(text).toMatch(/r1\s+2026-12-16T10:00:00.000Z\s+900 ms\s+0.01\s+-\s+2 KB/);
    expect(text).toMatch(/r2\s+2026-12-17T10:00:00.000Z\s+1100 ms\s+0\s+80 ms\s+-/);
  });
});

describe('nearestRoutes', () => {
  const routes = ['/checkout', '/cart', '/checkout/confirm', '/products/[id]', '/about'];

  it('lists the routes nearest to a typo first, at most 5', () => {
    expect(nearestRoutes('/chekout', routes)[0]).toBe('/checkout');
    expect(nearestRoutes('/x', routes).length).toBeLessThanOrEqual(5);
  });

  it('is a stable list: the same input gives the same order, ties by text', () => {
    expect(nearestRoutes('/cat', routes)).toEqual(nearestRoutes('/cat', [...routes].reverse()));
  });

  it('is empty when there are no routes', () => {
    expect(nearestRoutes('/a', [])).toEqual([]);
  });
});
