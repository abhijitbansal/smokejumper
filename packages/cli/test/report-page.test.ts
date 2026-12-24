import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { pg, project, report, review } from './review-shared';

// What a terminal line drops must not reach the report page either: a direction mark turns the order of the letters after
// it, so one text can look like another, and ESC starts a command of a terminal that shows the file.

/** U+202E and ESC, built here so that neither stands in this file. */
const MARK = String.fromCodePoint(0x202e);
const ESC = String.fromCodePoint(0x1b);

describe('report.html', () => {
  it('holds no direction mark of a route and no escape of a finding', async () => {
    const p = await project(report([pg('/pricing', 375), pg(`/menu${MARK}txet`, 375)]));
    expect((await review(p.cwd, [p.dir])).code).toBe(0);
    const file = join(p.dir, 'review', 'answer.json');
    const finding = { route: '/pricing', category: 'layout', severity: 'low', confidence: 'high', title: 'Price is cut', detail: `The price ${ESC}[31m is cut.`, evidence: 'e' };
    await writeFile(file, JSON.stringify({ reviewer: {}, findings: [finding] }));
    const out = fakeIo(p.cwd);

    expect(await runCli(['review', p.dir, '--ingest', file], out.io)).toBe(0);

    const page = await readFile(join(p.dir, 'report.html'), 'utf8');
    // positive control: the finding and the route are on the page
    expect(page.includes('Price is cut')).toBe(true);
    expect(page.includes('txet')).toBe(true);
    expect(page.includes(MARK)).toBe(false);
    expect(page.includes(ESC)).toBe(false);
    // the lines of the page are still lines
    expect(page.split('\n').length).toBeGreaterThan(20);
  });
});
