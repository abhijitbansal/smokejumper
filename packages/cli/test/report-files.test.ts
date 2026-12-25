import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfigFile } from '@smokejumper/spec';
import { dataValues, tab, textOf } from '../../report/test/helpers';
import { shareCopies, shareName } from '../src/commands/run-files';
import { failWithPartialReport, writeReportFiles } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';
import { richReport, sheetExtras, sheetReport } from './report-fixture';
import { heldReport } from './share-copy-helpers';
import { DEFAULT_FOLDER } from './specs-folder-default';

describe('shareName', () => {
  it.each([
    // the run id holds the name already: the file name says it once (D416)
    ['20261219-221500-pat-tester-a1b2', 'Pat.Tester', 'smokejumper-20261219-221500-pat-tester-a1b2.html'],
    // the run id cuts the name at 20 characters, and the file name still says it once
    ['20261219-221500-aaaaaaaaaaaaaaaaaaaa-a1b2', 'A'.repeat(30), 'smokejumper-20261219-221500-aaaaaaaaaaaaaaaaaaaa-a1b2.html'],
    // a run id of 0.3 holds the name of the computer, so the user's still goes in front
    ['20261219-221500-dev-mbp-a1b2', 'pat.tester', 'smokejumper-pat-tester-20261219-221500-dev-mbp-a1b2.html'],
    ['20261219-221500-a1b2', null, 'smokejumper-20261219-221500-a1b2.html'],
    ['20261219-221500-a1b2', '---', 'smokejumper-20261219-221500-a1b2.html'],
    ['20261219-221500-a1b2', 'CORP\\Pat.Tester', 'smokejumper-pat-tester-20261219-221500-a1b2.html'],
  ] as const)('shareName(%j, %j) is %j', (id, user, want) => expect(shareName(id, user)).toBe(want));

  it('cuts the name part at 63 characters, the most that shareCopies matches', () => {
    expect(shareName('20261219-221500-a1b2', 'a'.repeat(70))).toBe(`smokejumper-${'a'.repeat(63)}-20261219-221500-a1b2.html`);
  });
});

describe('shareCopies', () => {
  const id = '20261219-221500-dev-mbp-a1b2';

  it('lists a copy with and without a name in it, and not a link, another run\'s copy or report.html', async () => {
    const dir = await tempProject();
    await writeFile(join(dir, `smokejumper-${id}.html`), 'x');
    await writeFile(join(dir, `smokejumper-dev-mbp-${id}.html`), 'x');
    await writeFile(join(dir, 'smokejumper-20261219-221500-dev-mbp-ffff.html'), 'x'); // another run
    await writeFile(join(dir, 'report.html'), 'x');
    await writeFile(join(dir, 'target.html'), 'x');
    await symlink(join(dir, 'target.html'), join(dir, `smokejumper-other-${id}.html`));
    await mkdir(join(dir, `smokejumper-folder-${id}.html`));
    await writeFile(join(dir, `smokejumper-UPPER-${id}.html`), 'x'); // not a slug
    await writeFile(join(dir, `smokejumper-${'a'.repeat(64)}-${id}.html`), 'x'); // longer than 63
    expect(await shareCopies(dir, id)).toEqual([`smokejumper-${id}.html`, `smokejumper-dev-mbp-${id}.html`]);
  });

  it('lists nothing for a folder with no copy, and for a folder that is missing', async () => {
    const dir = await tempProject();
    expect(await shareCopies(dir, id)).toEqual([]);
    expect(await shareCopies(join(dir, 'missing'), id)).toEqual([]);
  });
});

describe('writeReportFiles', () => {
  it('writes the four report files and one shareable copy into the run directory', async () => {
    const dir = await tempProject();
    await writeReportFiles(dir, richReport(), {}, DEFAULT_FOLDER);
    expect((await readdir(dir)).sort()).toEqual(['junit.xml', 'report.html', 'report.json', 'smokejumper-20261206-090000-abcd.html', 'summary.md']);
  });

  it('a run writes report.html and one shareable copy named with the user, and the page names it', async () => {
    const dir = await tempProject();
    await writeReportFiles(dir, richReport(), {}, DEFAULT_FOLDER, undefined, 'Pat.Tester');
    const copies = (await readdir(dir)).filter((n) => n.startsWith('smokejumper-'));
    expect(copies).toEqual(['smokejumper-pat-tester-20261206-090000-abcd.html']);
    const page = await readFile(join(dir, 'report.html'), 'utf8');
    expect(page).toContain(`<a class="send-open" href="${copies[0]}">`);
    const copy = await readFile(join(dir, copies[0] as string), 'utf8');
    expect(heldReport(copy)).toEqual(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')));
    expect(/<title>[^<]*<\/title>/.exec(copy)?.[0]).toBe(/<title>[^<]*<\/title>/.exec(page)?.[0]);
  });

  it('with no user (runIdHost: false) the copy name holds no name (control)', async () => {
    const dir = await tempProject();
    await writeReportFiles(dir, richReport(), {}, DEFAULT_FOLDER, undefined, null);
    expect((await readdir(dir)).filter((n) => n.startsWith('smokejumper-'))).toEqual(['smokejumper-20261206-090000-abcd.html']);
  });

  it('rejects when the run directory does not exist (control for the crash path below)', async () => {
    const dir = await tempProject();
    await expect(writeReportFiles(join(dir, 'missing'), richReport(), {}, DEFAULT_FOLDER)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writeReportFiles puts the extras in the page', async () => {
    const dir = await tempProject();
    await writeReportFiles(dir, sheetReport(), {}, DEFAULT_FOLDER, sheetExtras());
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    // two page passes of 31 requests and 1,153,434 bytes each, both with a failed call, on a route that has a heavy-page finding
    expect(textOf(tab(html, 'network'))).toContain('2 checks made 62 requests and moved 2.2 MB.');
    expect(dataValues(tab(html, 'network'), 'net-row')).toEqual(['failed', 'failed', 'heavy-page']);
    expect(html).not.toContain('No request-log summary is available for this report.');
    // control: without extras the page says it has no summary
    const bare = await tempProject();
    await writeReportFiles(bare, sheetReport(), {}, DEFAULT_FOLDER);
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
    await expect(failWithPartialReport(f.io, dir, richReport(), {}, DEFAULT_FOLDER, crash)).rejects.toBe(crash);
    expect((await readdir(dir)).sort()).toEqual(['junit.xml', 'report.html', 'report.json', 'smokejumper-20261206-090000-abcd.html', 'summary.md']);
    expect(f.stderr()).toBe(`partial report (3 routes at 1 screen size, 1 check, plus 1 user journey (1 failed) before the run stopped): ${join(dir, 'report.html')}\n`);
  });

  it('the partial report carries the extras too', async () => {
    const dir = await tempProject();
    const f = fakeIo(dir);
    await expect(failWithPartialReport(f.io, dir, sheetReport(), {}, DEFAULT_FOLDER, crash, sheetExtras())).rejects.toBe(crash);
    expect(textOf(tab(await readFile(join(dir, 'report.html'), 'utf8'), 'network'))).toContain('2 checks made 62 requests');
  });

  it('the summary.md of a partial report does not name a specs folder that came from the environment', async () => {
    const dir = await tempProject({ 'smokejumper.config.yaml': 'baseURL: http://127.0.0.1:1\nspecsDir: ${SJ_DIR}\n' });
    const env = { SJ_DIR: 'qa/from-the-environment' };
    const config = await loadConfigFile(join(dir, 'smokejumper.config.yaml'), env);
    const report = { ...richReport(), newRoutes: ['/promo'], drafts: [{ route: '/promo', file: 'drafts/promo.md', drafted: 'model' as const }] };

    await expect(failWithPartialReport(fakeIo(dir).io, dir, report, {}, { config, env }, crash)).rejects.toBe(crash);

    const line = (await readFile(join(dir, 'summary.md'), 'utf8')).split('\n').find((l) => l.startsWith('The draft text is not shown here.'));
    expect(line).toBe('The draft text is not shown here. Draft it again with `smokejumper plan /promo` (the spec goes in your specs folder).');
  });

  it('a failed write is a warning and never replaces the original reason', async () => {
    const dir = await tempProject();
    const f = fakeIo(dir);
    await expect(failWithPartialReport(f.io, join(dir, 'missing'), richReport(), {}, DEFAULT_FOLDER, crash)).rejects.toBe(crash);
    expect(f.stderr()).toMatch(/^warning: could not write the partial report: ENOENT: no such file or directory, open '.*report\.json'\n$/);
    expect(f.stderr()).not.toContain('partial report (');
  });
});
