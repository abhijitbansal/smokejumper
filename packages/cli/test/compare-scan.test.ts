import { mkdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { scanEarlier, SCAN_BYTES, SCAN_FOLDERS, SCAN_MATCHES, unreadableEarlier, type CurrentRun } from '../src/compare/scan';
import { makeTempDir } from '../../../test/helpers/tmp';
import { pageOf, reportOf, writeRun } from './analyze-fixture';
import { richReport } from './report-fixture';

const GROUP = 'pr-42';
const BASE = 'http://localhost:3100';
/** run ids that sort by day: `id(3)` is the third of December 2026 */
const id = (day: number, n = 0): string => `202612${String(day).padStart(2, '0')}-1000${String(n).padStart(2, '0')}-a1b${n % 10}`;

function reportAt(runId: string, over: { name?: string | null; baseURL?: string; command?: 'run' | 'crawl'; message?: string } = {}): Report {
  const base = richReport();
  const finding = { ...base.findings[0], message: over.message ?? 'Text is clipped' } as Report['findings'][number];
  return reportOf(runId, [pageOf('/a', 375)], {
    run: { ...base.run, id: runId, runName: over.name ?? null, command: over.command ?? 'run', baseURL: over.baseURL ?? BASE },
    findings: [finding],
  });
}

async function runsDirWith(refs: ReadonlyArray<{ ref: string; report: Report }>): Promise<string> {
  const runsDir = join(await makeTempDir('sj-compare-scan-'), 'runs');
  for (const { ref, report } of refs) await writeRun(runsDir, ref, report, {});
  return runsDir;
}

const current = (over: Partial<CurrentRun> = {}): CurrentRun => ({ id: id(20), name: GROUP, command: 'run', baseURL: BASE, ...over });

describe('scanEarlier: the earlier runs of the group or the site, in one bounded pass', () => {
  it('keeps the runs of the group newest first, as digests, and says the group matched', async () => {
    const runsDir = await runsDirWith([id(3), id(5), id(4)].map((day) => ({ ref: `${GROUP}/${day}`, report: reportAt(day, { name: GROUP }) })));
    const scan = await scanEarlier(runsDir, current());
    expect(scan.runs.map((r) => r.rec.ref)).toEqual([`${GROUP}/${id(5)}`, `${GROUP}/${id(4)}`, `${GROUP}/${id(3)}`]);
    expect(scan.how).toBe('group');
    expect(scan.cut).toBe(false);
    expect(scan.runs[0]?.dir).toBe(join(runsDir, GROUP, id(5)));
  });

  // `ci.test: both` files the specs and the crawl of one job under one name, and only one of the two may have been signed in
  it('ignores the run that the same job did beside it, and takes the one before', async () => {
    const runsDir = await runsDirWith([id(3), id(5)].map((day) => ({ ref: `${GROUP}/${day}`, report: reportAt(day, { name: GROUP }) })));
    expect((await scanEarlier(runsDir, current({ beside: id(5) }))).runs.map((r) => r.rec.runId)).toEqual([id(3)]);
  });

  it('ignores a run that is not older than the current one', async () => {
    const runsDir = await runsDirWith([id(3), id(21)].map((day) => ({ ref: `${GROUP}/${day}`, report: reportAt(day, { name: GROUP }) })));
    expect((await scanEarlier(runsDir, current())).runs.map((r) => r.rec.runId)).toEqual([id(3)]);
  });

  it('without a group it takes the runs of the same command and base URL, and ignores another site (control: the same site is kept)', async () => {
    const runsDir = await runsDirWith([
      { ref: id(3), report: reportAt(id(3)) },
      { ref: id(4), report: reportAt(id(4), { baseURL: 'http://other.test' }) },
      { ref: id(5), report: reportAt(id(5), { command: 'crawl' }) },
    ]);
    const scan = await scanEarlier(runsDir, current({ name: null }));
    expect(scan.runs.map((r) => r.rec.runId)).toEqual([id(3)]);
    expect(scan.how).toBe('command-and-base-url');
  });

  it('a group with no earlier run falls back to the same command and base URL, whatever group holds it', async () => {
    const runsDir = await runsDirWith([{ ref: id(3), report: reportAt(id(3)) }]);
    const scan = await scanEarlier(runsDir, current());
    expect(scan.runs.map((r) => r.rec.runId)).toEqual([id(3)]);
    expect(scan.how).toBe('command-and-base-url');
  });

  it('a group run is preferred to a newer run of the same site outside the group', async () => {
    const runsDir = await runsDirWith([
      { ref: `${GROUP}/${id(3)}`, report: reportAt(id(3), { name: GROUP }) },
      { ref: id(9), report: reportAt(id(9)) },
    ]);
    expect((await scanEarlier(runsDir, current())).runs.map((r) => r.rec.runId)).toEqual([id(3)]);
  });

  it('a plan pack and a run with no pages are not earlier runs', async () => {
    const runsDir = await runsDirWith([{ ref: `${GROUP}/${id(3)}`, report: reportAt(id(3), { name: GROUP }) }]);
    await mkdir(join(runsDir, GROUP, id(5), 'plan'), { recursive: true });
    await writeFile(join(runsDir, GROUP, id(5), 'plan', 'pack.json'), JSON.stringify({ baseURL: BASE, routes: [] }));
    const empty = reportAt(id(4), { name: GROUP });
    await writeRun(runsDir, `${GROUP}/${id(4)}`, { ...empty, summary: { ...empty.summary, pages: 0 } }, {});
    const scan = await scanEarlier(runsDir, current());
    expect(scan.runs.map((r) => r.rec.runId)).toEqual([id(3)]);
    expect(scan.warnings).toEqual([]);
  });

  it('opens at most the folder bound, counted from the newest older folder, and says it stopped short', async () => {
    const runsDir = await runsDirWith(Array.from({ length: 6 }, (_, i) => ({ ref: `${GROUP}/${id(i + 1)}`, report: reportAt(id(i + 1), { name: GROUP }) })));
    const scan = await scanEarlier(runsDir, current(), { folders: 4, matches: 20, bytes: SCAN_BYTES });
    expect(scan.runs.map((r) => r.rec.runId)).toEqual([id(6), id(5), id(4), id(3)]);
    expect(scan.cut).toBe(true);
  });

  it('keeps at most the match bound and says it stopped short', async () => {
    const runsDir = await runsDirWith(Array.from({ length: 6 }, (_, i) => ({ ref: `${GROUP}/${id(i + 1)}`, report: reportAt(id(i + 1), { name: GROUP }) })));
    const scan = await scanEarlier(runsDir, current(), { folders: 60, matches: 2, bytes: SCAN_BYTES });
    expect(scan.runs.map((r) => r.rec.runId)).toEqual([id(6), id(5)]);
    expect(scan.cut).toBe(true);
  });

  it('stops before it reads a report.json that would pass the byte budget, and says it stopped short', async () => {
    const runsDir = await runsDirWith([id(3), id(4), id(5)].map((day) => ({ ref: `${GROUP}/${day}`, report: reportAt(day, { name: GROUP }) })));
    const { size } = await stat(join(runsDir, GROUP, id(5), 'report.json'));
    const scan = await scanEarlier(runsDir, current(), { folders: 60, matches: 20, bytes: size * 2 + 1 });
    expect(scan.runs.map((r) => r.rec.runId)).toEqual([id(5), id(4)]);
    expect(scan.cut).toBe(true);
  });

  it('uses the bounds the design names: 60 folders, 20 matching runs, 60 MB', () => {
    expect([SCAN_FOLDERS, SCAN_MATCHES, SCAN_BYTES]).toEqual([60, 20, 60 * 1024 * 1024]);
  });

  it('a report.json that is not JSON is a warning in the form the page reads, and the scan goes on', async () => {
    const runsDir = await runsDirWith([{ ref: `${GROUP}/${id(3)}`, report: reportAt(id(3), { name: GROUP }) }]);
    await mkdir(join(runsDir, GROUP, id(4)), { recursive: true });
    await writeFile(join(runsDir, GROUP, id(4), 'report.json'), 'not json');
    const scan = await scanEarlier(runsDir, current());
    expect(scan.runs.map((r) => r.rec.runId)).toEqual([id(3)]);
    expect(scan.warnings).toEqual([`${GROUP}/${id(4)}: report.json could not be read`]);
    expect(unreadableEarlier(scan.warnings, id(20), GROUP)).toBe(true);
  });

  it('an unreadable report of another group is not "the earlier run" of this one (control: one of this group is)', () => {
    const warnings = [`other/${id(4)}: report.json could not be read`];
    expect(unreadableEarlier(warnings, id(20), GROUP)).toBe(false);
    expect(unreadableEarlier([`${GROUP}/${id(4)}: report.json could not be read`], id(20), GROUP)).toBe(true);
    expect(unreadableEarlier([`${GROUP}/${id(40)}: report.json could not be read`], id(20), GROUP)).toBe(false);
  });

  it('a report.json that is a symbolic link is not read, and its target is not opened', async () => {
    const runsDir = await runsDirWith([{ ref: `${GROUP}/${id(3)}`, report: reportAt(id(3), { name: GROUP }) }]);
    const outside = join(await makeTempDir('sj-compare-outside-'), 'report.json');
    await writeFile(outside, JSON.stringify(reportAt(id(4), { name: GROUP, message: 'LEAKED FROM OUTSIDE' })));
    await mkdir(join(runsDir, GROUP, id(4)), { recursive: true });
    await symlink(outside, join(runsDir, GROUP, id(4), 'report.json'));
    const scan = await scanEarlier(runsDir, current());
    expect(scan.runs.map((r) => r.rec.runId)).toEqual([id(3)]);
    expect(JSON.stringify(scan.runs)).not.toContain('LEAKED FROM OUTSIDE');
    expect(scan.warnings).toEqual([`${GROUP}/${id(4)}: report.json could not be read`]);
  });

  it('the digest of a run is redacted: a token in a message is not kept', async () => {
    const runsDir = await runsDirWith([{ ref: `${GROUP}/${id(3)}`, report: reportAt(id(3), { name: GROUP }) }]);
    const raw = reportAt(id(3), { name: GROUP, message: 'failed https://user:hunter2@host.test/x?token=abc123def456' });
    await writeFile(join(runsDir, GROUP, id(3), 'report.json'), JSON.stringify(raw));
    const text = JSON.stringify((await scanEarlier(runsDir, current())).runs[0]?.rec.findings);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('abc123def456');
  });

  it('a runs folder that is not there has no earlier run and no warning', async () => {
    const scan = await scanEarlier(join(await makeTempDir('sj-compare-scan-'), 'nothing'), current());
    expect(scan).toMatchObject({ runs: [], warnings: [], cut: false, how: null });
  });
});
