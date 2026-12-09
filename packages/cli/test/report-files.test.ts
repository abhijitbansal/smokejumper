import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { failWithPartialReport, writeReportFiles } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';
import { richReport } from './report-fixture';

describe('writeReportFiles', () => {
  it('writes the four report files into the run directory', async () => {
    const dir = await tempProject();
    await writeReportFiles(dir, richReport(), {}, 'smokejumper/specs');
    expect((await readdir(dir)).sort()).toEqual(['junit.xml', 'report.html', 'report.json', 'summary.md']);
  });

  it('rejects when the run directory does not exist (control for the crash path below)', async () => {
    const dir = await tempProject();
    await expect(writeReportFiles(join(dir, 'missing'), richReport(), {}, 'smokejumper/specs')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('failWithPartialReport', () => {
  const crash = new Error('the browser disconnected');

  it('writes the partial report, says where, and rethrows the original reason', async () => {
    const dir = await tempProject();
    const f = fakeIo(dir);
    await expect(failWithPartialReport(f.io, dir, richReport(), {}, 'smokejumper/specs', crash)).rejects.toBe(crash);
    expect((await readdir(dir)).sort()).toEqual(['junit.xml', 'report.html', 'report.json', 'summary.md']);
    expect(f.stderr()).toBe(`partial report (3 page passes before the run stopped): ${join(dir, 'report.html')}\n`);
  });

  it('a failed write is a warning and never replaces the original reason', async () => {
    const dir = await tempProject();
    const f = fakeIo(dir);
    await expect(failWithPartialReport(f.io, join(dir, 'missing'), richReport(), {}, 'smokejumper/specs', crash)).rejects.toBe(crash);
    expect(f.stderr()).toMatch(/^warning: could not write the partial report: ENOENT: no such file or directory, open '.*report\.json'\n$/);
    expect(f.stderr()).not.toContain('partial report (');
  });
});
