import { join } from 'node:path';
import type { Finding, PageResult, Report } from '@smokejumper/core';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, pageOf, reportOf, writeRun } from './analyze-fixture';
import { richReport } from './report-fixture';

export const GROUP = 'pr-42';
export const KB = 1024;

/** run id of a day of December 2026: `id(3)` is the third */
export const id = (day: number): string => `202612${String(day).padStart(2, '0')}-100000-a1b2`;
export const refOf = (day: number): string => `${GROUP}/${id(day)}`;

/** An overflow finding on `/a` at 375, which the pass of `/a` at 375 looks for; `n` makes its fingerprint and group key. */
export function overflow(n: number, over: Partial<Finding> = {}): Finding {
  return {
    id: `f${String(n).padStart(11, '0')}`,
    fingerprint: `${n}`.padEnd(64, 'a'),
    groupKey: `g${n}`.padEnd(64, 'b'),
    source: 'overflow',
    severity: 'high',
    status: 'new',
    gating: true,
    route: '/a',
    url: 'http://localhost:3000/a',
    viewports: [375],
    message: 'Text is clipped horizontally',
    evidence: {},
    ...over,
  };
}

/** One run of the world: a day, its findings and page passes, the request logs it writes, and what of its report to override. */
export interface Day {
  day: number;
  findings?: Finding[];
  pages?: PageResult[];
  logs?: Record<string, unknown>;
  over?: Partial<Report>;
}

export function reportOn({ day, findings = [], pages = [pageOf('/a', 375)], over = {} }: Day): Report {
  const base = richReport();
  const verdict = findings.some((f) => f.gating) ? 1 : 0;
  return reportOf(id(day), pages, {
    run: { ...base.run, id: id(day), runName: GROUP, command: 'run', baseURL: 'http://localhost:3000' },
    findings,
    summary: { ...base.summary, exitCode: verdict, pages: pages.length },
    ...over,
  });
}

/** A project with the runs of group pr-42 on these days; returns the project folder, the runs directory and the folder of each day. */
export async function writeDays(days: Day[]): Promise<{ cwd: string; runsDir: string; dirs: Map<number, string> }> {
  const cwd = await makeTempDir('sj-compare-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  const dirs = new Map<number, string>();
  for (const d of days) dirs.set(d.day, await writeRun(runsDir, refOf(d.day), reportOn(d), d.logs ?? { 'requests/a@375.json': [entry()] }));
  return { cwd, runsDir, dirs };
}
