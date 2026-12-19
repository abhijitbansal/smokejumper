import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { PageResult, Report, RequestLogEntry } from '@smokejumper/core';
import { renderJson } from '@smokejumper/report';
import { makeTempDir } from '../../../test/helpers/tmp';
import { richReport } from './report-fixture';

const ORIGIN = 'http://localhost:3000';
const GROUP = 'pr-42';
const OLDER_ID = '20261213-100000-a1b1';
const NEWER_ID = '20261213-101500-a1b2';

/** `GET http://localhost:3000/x`, 200, a fetch call of the load phase that took 20 ms and moved 1,024 bytes. */
export const entry = (over: Partial<RequestLogEntry> = {}): RequestLogEntry => ({
  method: 'GET',
  url: `${ORIGIN}/x`,
  status: 200,
  resourceType: 'fetch',
  phase: 'load',
  ms: 20,
  transferBytes: 1024,
  ...over,
});

const slugOf = (route: string): string => (route === '/' ? 'index' : route.slice(1).replace(/\//g, '_'));

/** A page pass of `route` at `viewport`: its request log is `requests/<slug>@<viewport>.json` and its LCP 900 ms. */
export const pageOf = (route: string, viewport: number, over: Partial<PageResult> = {}): PageResult => ({
  route,
  url: `${ORIGIN}${route}`,
  viewport,
  kind: 'page',
  status: 200,
  durationMs: 100,
  metrics: { lcpMs: 900, cls: 0, inpMs: null, ttfbMs: 30 },
  requestLog: `requests/${slugOf(route)}@${viewport}.json`,
  ...over,
});

/** `richReport()` with the run id, the pages and no findings; `summary` stays as `richReport()` has it (exit code 1). */
export const reportOf = (id: string, pages: PageResult[], over: Partial<Report> = {}): Report => {
  const base = richReport();
  return { ...base, run: { ...base.run, id }, pages, findings: [], ...over };
};

/**
 * Writes `<runsDir>/<ref>/report.json` (the format of `renderJson`), `report.html`, `summary.md`, `junit.xml` and each log of
 * `logs` (a path under the run directory to its content: a string is written as it is, any other value as JSON); returns the run directory.
 */
export async function writeRun(runsDir: string, ref: string, report: Report, logs: Record<string, unknown>): Promise<string> {
  const dir = join(runsDir, ref);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'report.json'), renderJson(report));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  await writeFile(join(dir, 'summary.md'), '# summary\n');
  await writeFile(join(dir, 'junit.xml'), '<testsuites/>\n');
  for (const [rel, content] of Object.entries(logs)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

const groupReport = (id: string): Report => reportOf(id, [pageOf('/a', 1440), pageOf('/b', 1440)], { run: { ...richReport().run, id, runName: GROUP } });

/**
 * A temp project with group pr-42 holding two runs of /a and /b at 1440 (ids 20261213-100000-a1b1 and 20261213-101500-a1b2)
 * and both latest.txt files. In the newer run /a also calls GET /api/extra.
 */
export async function twoRuns(): Promise<{ cwd: string; runsDir: string; older: string; newer: string }> {
  const cwd = await makeTempDir('sj-analyze-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  const older = await writeRun(runsDir, `${GROUP}/${OLDER_ID}`, groupReport(OLDER_ID), {
    'requests/a@1440.json': [entry()],
    'requests/b@1440.json': [entry()],
  });
  const newer = await writeRun(runsDir, `${GROUP}/${NEWER_ID}`, groupReport(NEWER_ID), {
    'requests/a@1440.json': [entry(), entry({ url: `${ORIGIN}/api/extra` })],
    'requests/b@1440.json': [entry()],
  });
  await writeFile(join(runsDir, 'latest.txt'), `${GROUP}/${NEWER_ID}\n`);
  await writeFile(join(runsDir, GROUP, 'latest.txt'), `${NEWER_ID}\n`);
  return { cwd, runsDir, older, newer };
}
