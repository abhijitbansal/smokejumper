// What the tests of `ComparedRun.coverage` share: a report made by `buildReport`, with what it says of its specs and config put on
// it, and the coverage of a pair of them.
import type { AskedSpec, Report, RunSetting } from '@smokejumper/core';
import type { CoverageChange, CoverageDiff } from '@smokejumper/report';
import { coverageOf } from '../src/compare/coverage';
import { recordOf } from '../src/compare/record';
import { compareRuns } from '../src/compare/rule';
import { built, NOW, THEN, type BuiltOptions, type BuiltPage } from './compare-built';

/** A spec as `run.asked` holds it; its digest stands for its content, which `run` is no part of. */
export const spec = (id: string, route: string, over: Partial<AskedSpec> = {}): AskedSpec => ({
  id, route, run: 'yes', status: 'approved', flows: [], invariants: [], ignores: [], digest: `${id}-${JSON.stringify({ ...over, run: undefined })}`, ...over,
});

export const setting = (key: string, value: unknown, over: Partial<RunSetting> = {}): RunSetting => ({ key, value: JSON.stringify(value), state: 'changed', ...over });

export const at = (...routes: string[]): BuiltPage[] => routes.map((route) => ({ route, w: 375 }));

export interface Told extends BuiltOptions {
  asked?: AskedSpec[];
  moreSpecs?: number;
  settings?: RunSetting[];
  flags?: string[];
  run?: Partial<Report['run']>;
  exitCode?: 0 | 1 | 2 | 3;
}

/** A report of a run over these pages, saying this of its specs, its config and itself. */
export function reportOf(id: string, pages: readonly BuiltPage[], told: Told = {}): Report {
  const report = built(id, pages, told);
  const { asked, moreSpecs = 0, settings, flags = [], run = {}, exitCode } = told;
  return {
    ...report,
    summary: exitCode === undefined ? report.summary : { ...report.summary, exitCode },
    run: {
      ...report.run,
      ...(asked === undefined ? {} : { asked: { specs: asked, more: moreSpecs } }),
      ...(settings === undefined ? {} : { config: { file: null, settings, flags: flags.map((name) => ({ name, value: 'true' })), env: [] } }),
      ...run,
    },
  };
}

export function coverage(then: Report, now: Report): CoverageDiff {
  const [a, b] = [recordOf(then), recordOf(now)];
  return coverageOf(a, b, compareRuns(a, b));
}

/** The coverage of an earlier run of these pages and words against a later one. */
export const between = (then: [readonly BuiltPage[], Told?], now: [readonly BuiltPage[], Told?]): CoverageDiff =>
  coverage(reportOf(THEN, then[0], then[1]), reportOf(NOW, now[0], now[1]));

/** A change as one line: effect, kind, what it is about, how many, and why. */
export const line = (c: CoverageChange): string =>
  [c.effect, c.kind, c.subject, c.flow, String(c.count), c.names.join('|'), c.cause].filter((part) => part !== undefined && part !== '').join(' ');

export const lines = (diff: CoverageDiff): string[] => diff.changes.map(line);
