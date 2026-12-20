import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dataValues, tab, textOf } from '../../report/test/helpers';
import { failWithPartialReport, writeReportFiles } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';
import { richReport, sheetExtras, sheetReport } from './report-fixture';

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

  it('writeReportFiles puts the extras in the page', async () => {
    const dir = await tempProject();
    await writeReportFiles(dir, sheetReport(), {}, 'smokejumper/specs', sheetExtras());
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    // two page passes of 31 requests and 1,153,434 bytes each, both with a failed call, on a route that has a heavy-page finding
    expect(textOf(tab(html, 'network'))).toContain('2 checks made 62 requests and moved 2.2 MB.');
    expect(dataValues(tab(html, 'network'), 'net-row')).toEqual(['failed', 'failed', 'heavy-page']);
    expect(html).not.toContain('No request-log summary is available for this report.');
    // control: without extras the page says it has no summary
    const bare = await tempProject();
    await writeReportFiles(bare, sheetReport(), {}, 'smokejumper/specs');
    const without = await readFile(join(bare, 'report.html'), 'utf8');
    expect(without).toContain('No request-log summary is available for this report.');
    expect(without).not.toContain('checks made');
  });
});

describe('failWithPartialReport', () => {
  const crash = new Error('the browser disconnected');

  it('writes the partial report, says where, and rethrows the original reason', async () => {
    const dir = await tempProject();
    const f = fakeIo(dir);
    await expect(failWithPartialReport(f.io, dir, richReport(), {}, 'smokejumper/specs', crash)).rejects.toBe(crash);
    expect((await readdir(dir)).sort()).toEqual(['junit.xml', 'report.html', 'report.json', 'summary.md']);
    expect(f.stderr()).toBe(`partial report (3 routes at 1 screen size, 1 check, plus 1 user journey before the run stopped): ${join(dir, 'report.html')}\n`);
  });

  it('the partial report carries the extras too', async () => {
    const dir = await tempProject();
    const f = fakeIo(dir);
    await expect(failWithPartialReport(f.io, dir, sheetReport(), {}, 'smokejumper/specs', crash, sheetExtras())).rejects.toBe(crash);
    expect(textOf(tab(await readFile(join(dir, 'report.html'), 'utf8'), 'network'))).toContain('2 checks made 62 requests');
  });

  it('a failed write is a warning and never replaces the original reason', async () => {
    const dir = await tempProject();
    const f = fakeIo(dir);
    await expect(failWithPartialReport(f.io, join(dir, 'missing'), richReport(), {}, 'smokejumper/specs', crash)).rejects.toBe(crash);
    expect(f.stderr()).toMatch(/^warning: could not write the partial report: ENOENT: no such file or directory, open '.*report\.json'\n$/);
    expect(f.stderr()).not.toContain('partial report (');
  });
});
