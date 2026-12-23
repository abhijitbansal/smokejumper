import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { PageResult } from '@smokejumper/core';
import type { AnalysisStats } from '../src/analyze/types';
import { runCli } from '../src/program';
import { reportOf, writeRun } from './analyze-fixture';
import { fakeIo } from './fake-io';
import { withoutAttachedLine } from './attached-line';

export const OLDER_REF = 'pr-42/20261213-100000-a1b1';

export const NEWER_REF = 'pr-42/20261213-101500-a1b2';

/** 20 MB, written out so a wrong constant in the code under test is not copied here */
export const TWENTY_MB = 20 * 1024 * 1024;

/** What a run directory of `twoRuns` holds before `analyze` has written to it. */
export const RUN_FILES = ['junit.xml', 'report.html', 'report.json', 'requests', 'summary.md'];

export const FILES = ['anomalies.schema.json', 'pack.json', 'pack.md', 'stats.json'];

export async function analyze(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['analyze', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: withoutAttachedLine(f.stderr()) };
}

export async function statsOf(runDir: string): Promise<AnalysisStats> {
  return JSON.parse(await readFile(join(runDir, 'analysis', 'stats.json'), 'utf8')) as AnalysisStats;
}

/** The report of a run directory again, with these pages; the request logs stay as they are. */
export const rewriteReport = (dir: string, pages: PageResult[]) => writeRun(dirname(dir), basename(dir), reportOf(basename(dir), pages), {});

export const readAnalysis = async (runDir: string): Promise<Record<string, string>> =>
  Object.fromEntries(await Promise.all(FILES.map(async (name) => [name, await readFile(join(runDir, 'analysis', name), 'utf8')] as const)));
