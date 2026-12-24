import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PageResult } from '@smokejumper/core';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, pageOf, twoRuns } from './analyze-fixture';
import { analyze, rewriteReport, statsOf } from './analyze-shared';

const LOG = 'requests/a@1440-flows.json';

/** The journeys of a route: a flow pass, whose request log is `requests/a@1440-flows.json` unless `over` says another. */
const journey = (over: Partial<PageResult> = {}): PageResult => pageOf('/a', 1440, { kind: 'flows', metrics: {}, requestLog: LOG, ...over });

/** `twoRuns()` with a journey of /a in the newer run; `analyze` has not run yet. */
async function withJourney(over: Partial<PageResult> = {}) {
  const p = await twoRuns();
  await rewriteReport(p.newer, [pageOf('/a', 1440), pageOf('/b', 1440), journey(over)]);
  return { cwd: p.cwd, dir: p.newer };
}
const writeLog = (dir: string): Promise<void> => writeFile(join(dir, LOG), JSON.stringify([entry({ url: 'http://localhost:3000/api/order', phase: 'flow:order:0' })]));
const packOf = async (dir: string) => ({
  md: await readFile(join(dir, 'analysis', 'pack.md'), 'utf8'),
  citable: (JSON.parse(await readFile(join(dir, 'analysis', 'pack.json'), 'utf8')) as { citable: string[] }).citable,
});

async function ingestCiting(p: { cwd: string; dir: string }, ...cites: string[]) {
  const anomaly = { route: '/a', viewport: 1440, kind: 'waterfall', severity: 'low', confidence: 'high', title: 'The order waits for the cart', evidence: 'In the journey the order call starts after the cart call ends.', cause: 'The page waits for the cart before it orders.', suggestion: 'Send both at once.', cites };
  const file = join(p.dir, 'analysis', 'answer.json');
  await mkdir(join(p.dir, 'analysis'), { recursive: true });
  await writeFile(file, JSON.stringify({ reviewer: {}, anomalies: [anomaly] }));
  return analyze(p.cwd, [p.dir, '--ingest', file]);
}

describe("analyze and the request log of a journey", () => {
  it('names the log under its route in pack.md and lists it as citable', async () => {
    const p = await withJourney();
    await writeLog(p.dir);
    const r = await analyze(p.cwd, [p.dir]);
    expect([r.code, r.stderr.includes('warning:')]).toEqual([0, false]);
    const { md, citable } = await packOf(p.dir);
    const routeA = md.slice(md.indexOf('### `/a`'), md.indexOf('### `/b`'));
    expect(routeA).toContain(`- Journey request logs (their requests are not in the numbers here): \`${LOG}\`\n`);
    expect(md.slice(md.indexOf('### `/b`'))).not.toContain('journey');
    expect(citable.filter((c) => c.endsWith('-flows.json'))).toEqual([LOG]);
  });

  it('takes an answer that cites it', async () => {
    const p = await withJourney();
    await writeLog(p.dir);
    await analyze(p.cwd, [p.dir]);
    const r = await ingestCiting(p, LOG);
    expect([r.code, r.stderr]).toEqual([0, '']);
    const report = JSON.parse(await readFile(join(p.dir, 'report.json'), 'utf8')) as { analysis: { anomalies: Array<{ cites: string[] }> } };
    expect(report.analysis.anomalies[0]?.cites).toEqual([LOG]);
  });

  it('keeps the requests of the journey out of the statistics', async () => {
    const p = await withJourney();
    await writeLog(p.dir);
    await analyze(p.cwd, [p.dir]);
    const stats = await statsOf(p.dir);
    expect(stats.pages.map((page) => page.requestLog)).toEqual(['requests/a@1440.json', 'requests/b@1440.json']);
    expect(JSON.stringify(stats)).not.toContain('/api/order');
  });

  it.each<[string, (file: string) => Promise<void>, string]>([
    ['is not there', async () => {}, 'request log not found'],
    [
      'is a link to a file outside the run',
      async (file) => {
        const secret = join(await makeTempDir('sj-outside-'), 'secret.json');
        await writeFile(secret, '[]');
        await symlink(secret, file);
      },
      'request log path outside the run directory',
    ],
    ['is a folder', async (file) => void (await mkdir(file)), 'request log could not be read'],
  ])('neither names nor takes a cite of a log that %s', async (_what, plant, reason) => {
    const p = await withJourney();
    await plant(join(p.dir, LOG));
    const r = await analyze(p.cwd, [p.dir]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(`warning: /a at 1440: ${LOG}: ${reason}\n`);
    const { md, citable } = await packOf(p.dir);
    expect(md).not.toContain('-flows');
    expect(citable).not.toContain(LOG);
    expect((await ingestCiting(p, LOG)).stderr).toContain(`anomalies[0].cites[0]: "${LOG}" is not a flag id or a file of this pack`);
  });

  it('leaves out a log whose name the tool does not write', async () => {
    const odd = 'requests/a b@1440-flows.json';
    const p = await withJourney({ requestLog: odd });
    await writeFile(join(p.dir, odd), '[]');
    await analyze(p.cwd, [p.dir]);
    const { md, citable } = await packOf(p.dir);
    expect(md).not.toContain('-flows');
    expect(citable).not.toContain(odd);
  });
});
