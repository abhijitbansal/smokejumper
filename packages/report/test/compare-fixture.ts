/**
 * Comparisons for the Compare tab (v0.4), in the shapes of `CompareExtras` (`packages/report/src/html/extras.ts`). `hostile*` builders put
 * markup in every text a comparison holds. `fullRun` fills every list to its cap with the longest message, as the size test needs.
 */
import type { Report } from '@smokejumper/core';
import {
  COMPARE_CONFIG_MAX, COMPARE_LIST_MAX, COMPARE_MESSAGE_MAX, COMPARE_RUNS_MAX, COVERAGE_CHANGES_MAX, COVERAGE_LINES_MAX, COVERAGE_NAMES_MAX, COVERAGE_SPECS_MAX, HISTORY_MAX, TRENDS_MAX,
  type CompareExtras, type ComparePage, type CompareProblem, type ComparedRun, type CoverageChange, type CoverageDiff, type HistoryPoint, type PageTrend, type SoftenedProblem, type SpecDiff,
} from '../src/html/extras';
import { finding, report } from './helpers';

export const HOSTILE = `<img src=x onerror=alert(1)>"'&amp;<script>alert(2)</script>`;

/** A run id of the pattern of a real run (`YYYYMMDD-HHMMSS-xxxx`). */
export const runId = (n: number): string => `202612${String(n).padStart(2, '0')}-100000-${(0xa000 + n).toString(16)}`;

export function problem(i: number, over: Partial<CompareProblem> = {}): CompareProblem {
  return { groupKey: `group-${i}`, source: 'overflow', level: 'must', route: `/shop/route-${i}`, routes: 1, viewports: [375], message: `Content ${i} does not fit the screen`, ...over };
}

export function pageRow(i: number, over: Partial<ComparePage> = {}): ComparePage {
  return {
    route: `/shop/route-${i}`, path: `/shop/route-${i}`, viewport: 375,
    before: { lcpMs: 1500, transferBytes: 1_200_000 }, now: { lcpMs: 3100, transferBytes: 2_500_000 }, changed: ['lcp', 'transfer'], ...over,
  };
}

const list = <T>(rows: T[], total = rows.length): { rows: T[]; total: number } => ({ rows, total });

/** An earlier run with every list empty, and the counts of a calm comparison. */
export function calmRun(n: number, over: Partial<ComparedRun> = {}): ComparedRun {
  return {
    ref: runId(n), startedAt: `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`, command: 'crawl', baseURL: 'http://localhost:3100', toolVersion: '0.0.0', verdict: 'FAIL',
    how: 'group', fresh: list([]), fixed: list([]), nowGating: list([]), still: 0, nowIgnored: 0, unseen: 0, notCompared: 0,
    notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0, rules: 0, cut: 0 }, slower: list([]), faster: list([]), transferCompared: true,
    config: { rows: [], total: 0 }, notes: [], ...over,
  };
}

/** A comparison with something in every list. `finding()` of the helpers has the id `abc123def456`, so the first new problem links to its card. */
export function busyRun(n: number, over: Partial<ComparedRun> = {}): ComparedRun {
  return calmRun(n, {
    fresh: list([problem(1, { id: 'abc123def456', routes: 3, moreRoutes: 2 }), problem(2, { level: 'should', source: 'a11y' })]),
    fixed: list([problem(3, { level: 'must' }), problem(4, { level: 'look' })]),
    nowGating: list([problem(5, { id: 'abc123def456', level: 'must' })]),
    slower: list([pageRow(6)]),
    faster: list([pageRow(7, { before: { lcpMs: 3100, transferBytes: 2_500_000 }, now: { lcpMs: 1500, transferBytes: 1_200_000 } })]),
    still: 12, nowIgnored: 1, unseen: 2, notCompared: 3,
    notChecked: { problems: 4, pages: 38, widths: 1, checks: 2, flows: 1, rules: 3, cut: 2 },
    config: { rows: [{ key: 'viewports', now: '[390]', then: '[375,768,1440]' }], total: 1 },
    commit: 'c0ffee1'.padEnd(40, '0'), branch: 'main',
    ...over,
  });
}

export function historyOf(n: number, over: (i: number) => Partial<HistoryPoint> = () => ({})): HistoryPoint[] {
  return Array.from({ length: n }, (_, i): HistoryPoint => ({
    ref: runId(n - i), startedAt: `2026-12-${String(n - i).padStart(2, '0')}T10:00:00.000Z`, verdict: i === 0 ? 'FAIL' : 'PASS', must: i, should: i * 2,
    medianLcpMs: 2000 + i * 100, pages: 3, current: i === 0, ...over(i),
  }));
}

export function trend(i: number, over: Partial<PageTrend> = {}): PageTrend {
  return { route: `/shop/route-${i}`, path: `/shop/route-${i}`, viewport: 375, metric: 'lcp', values: [1500, 1600, 1500, 3100], median: 1500, current: 3100, state: 'slower', ...over };
}

export function compareOf(runs: ComparedRun[], over: Partial<CompareExtras> = {}): CompareExtras {
  return { runs, selected: null, history: historyOf(3), historyCut: false, trends: [], trendsTotal: 0, ...over };
}

/** The page the comparisons are drawn on: one finding with the id `abc123def456`, a Must fix. */
export const pageReport = (): Report => report([finding()]);

/** A list at its cap, every message at its longest and every route name long. */
function fullProblems(kind: string, level: CompareProblem['level'], total: number): { rows: CompareProblem[]; total: number } {
  const rows = Array.from({ length: COMPARE_LIST_MAX }, (_, i) =>
    problem(i, { groupKey: `${kind}-${i}`, level, message: `${kind} ${i} `.padEnd(COMPARE_MESSAGE_MAX, 'm'), route: `/very/long/route/${kind}/${i}/`.padEnd(200, 'r'), routes: 50, moreRoutes: 49, viewports: [375, 768, 1440] }));
  return { rows, total };
}

/** What was checked (D419) at every cap: 60 changes of 10 long names, 30 specs of 40 lines of 300 characters, and both lists full. */
function fullCoverage(): CoverageDiff {
  const long = (prefix: string, length: number): string => prefix.padEnd(length, 'c');
  const names = (i: number): string[] => Array.from({ length: COVERAGE_NAMES_MAX }, (_, n) => long(`/checked/${i}/${n}/`, 200));
  const changes = Array.from({ length: COVERAGE_CHANGES_MAX }, (_, i): CoverageChange => ({ effect: i < 30 ? 'less' : 'softer', kind: 'invariant', subject: `spec-${i}`, route: long(`/r/${i}/`, 200), count: 99, names: names(i) }));
  const specs = Array.from({ length: COVERAGE_SPECS_MAX }, (_, s): SpecDiff => ({
    id: long(`spec-${s}-`, 100), route: long(`/spec/${s}/`, 200), change: 'changed', more: 99,
    lines: Array.from({ length: COVERAGE_LINES_MAX }, (_, i) => ({ sign: i % 2 === 0 ? '-' : '+', part: 'step', flow: long(`flow-${i}-`, 100), text: long(`step ${s}.${i} `, 300) })),
  }));
  const softened = Array.from({ length: COMPARE_LIST_MAX }, (_, i): SoftenedProblem => ({ ...problem(i, { groupKey: `soft-${i}`, message: long(`soft ${i} `, COMPARE_MESSAGE_MAX), route: long(`/soft/${i}/`, 200), routes: 50 }), because: 'baseline' }));
  return {
    changes, totals: { less: 400, softer: 400, narrowed: 0, more: 0, stricter: 0, neutral: 0 }, comparable: true, specsRecorded: { then: true, now: true }, specs, specsTotal: 300,
    softened: list(softened, 400), ignoredNow: list(softened.map(({ because: _, ...p }) => ({ ...p, level: 'ignored' as const })), 400),
  };
}

/** One earlier run with every list at its cap: 20 rows in each of five lists, 200-character messages and 30 settings. */
export function fullRun(n: number): ComparedRun {
  const rows = (kind: string): ComparePage[] => Array.from({ length: COMPARE_LIST_MAX }, (_, i) => pageRow(i, { path: `/shop/${kind}/${i}?page=${i}`.padEnd(200, 'p') }));
  return calmRun(n, {
    fresh: fullProblems('new', 'must', 400), fixed: fullProblems('fixed', 'should', 300), nowGating: fullProblems('gating', 'must', 100),
    slower: list(rows('slower'), 250), faster: list(rows('faster'), 250), still: 900, nowIgnored: 10, unseen: 20, notCompared: 30,
    notChecked: { problems: 5, pages: 100, widths: 2, checks: 3, flows: 4, rules: 6, cut: 7 },
    config: { rows: Array.from({ length: COMPARE_CONFIG_MAX }, (_, i) => ({ key: `section.setting-${i}`.padEnd(100, 'k'), now: 'n'.repeat(200), then: 't'.repeat(200) })), total: 90 },
    notes:['tool-version', 'base-url', 'command', 'incomplete', 'auth', 'http-access', 'dev-server', 'viewports', 'no-record'],
    toolVersion: '0.3.0', baseURL: `https://example.test/${'a'.repeat(150)}`, commit: 'c0ffee1'.padEnd(40, '0'), branch: 'b'.repeat(100),
  });
}

/** The extras at every bound: 10 full runs, 20 history points, 20 trends with 20 values. */
export function fullCompare(): CompareExtras {
  const runs = Array.from({ length: COMPARE_RUNS_MAX }, (_, i) => fullRun(i + 1));
  const trends = Array.from({ length: TRENDS_MAX }, (_, i) => trend(i, { path: `/shop/trend/${i}`.padEnd(200, 't'), metric: (['lcp', 'cls', 'inp', 'transfer'] as const)[i % 4]!, values: Array.from({ length: HISTORY_MAX }, (_, v) => (v % 7 === 3 ? null : 1000 + v * 10)), state: (['slower', 'faster', 'steady'] as const)[i % 3]! }));
  return compareOf(runs, { history: historyOf(HISTORY_MAX), historyCut: true, trends, trendsTotal: 45 });
}

/** `fullCompare` with what was checked (D419) at every cap too: the coverage of each run, 200 long entries each way under each setting, and the counts of the history. */
export function coveredCompare(): CompareExtras {
  const full = fullCompare();
  const entries = (letter: string): string[] => Array.from({ length: 200 }, () => letter.repeat(200));
  const withEntries = (config: ComparedRun['config']): ComparedRun['config'] => (config === null ? null : { ...config, rows: config.rows.map((r) => ({ ...r, added: entries('a'), removed: entries('r') })) });
  const covered = (run: ComparedRun): ComparedRun => ({ ...run, coverage: fullCoverage(), config: withEntries(run.config) });
  return { ...full, runs: full.runs.map(covered), history: full.history.map((point) => ({ ...point, checked: { routes: 300, flows: 900, steps: 9000 } })) };
}

/** Markup in every text a comparison holds. */
export function hostileRun(n: number): ComparedRun {
  const p = (i: number): CompareProblem => problem(i, { groupKey: HOSTILE, source: HOSTILE, route: HOSTILE, message: HOSTILE, id: HOSTILE });
  return busyRun(n, {
    ref: `${HOSTILE}${n}`, command: HOSTILE, baseURL: HOSTILE, toolVersion: HOSTILE, branch: HOSTILE, commit: HOSTILE,
    fresh: list([p(1)]), fixed: list([p(2)]), nowGating: list([p(3)]),
    slower: list([pageRow(4, { path: HOSTILE, route: HOSTILE })]), faster: list([pageRow(5, { path: HOSTILE, route: HOSTILE })]),
    config: { rows: [{ key: HOSTILE, now: HOSTILE, then: HOSTILE }], total: 1 },
    notes: ['tool-version', 'base-url', 'command'],
  });
}
