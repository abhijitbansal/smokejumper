import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ReportSchema } from '@smokejumper/core';
import { buildReportExtras } from '../src/commands/report-extras';
import { choiceText, CHOICE_FILE } from '../src/compare/choice';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { overflow, refOf, writeDays, type Day } from './compare-world';

const DAYS: Day[] = [
  { day: 3, findings: [overflow(1)] },
  { day: 5, findings: [overflow(2)] },
  { day: 9, findings: [overflow(2), overflow(3)] },
];

async function redraw(days: Awaited<ReturnType<typeof writeDays>>, warnings: string[]) {
  const dir = days.dirs.get(9) as string;
  const report = ReportSchema.parse(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')));
  const place = { runsDir: days.runsDir, id: report.run.id, name: report.run.runName ?? null };
  return buildReportExtras(dir, report, { place, onWarning: (text) => warnings.push(text) });
}

describe('a page drawn again keeps the run chosen with compare', () => {
  it('review or analyze draws the page with the chosen run first, not the default pick', async () => {
    const days = await writeDays(DAYS);
    const f = fakeIo(days.cwd);
    expect(await runCli(['compare', '--with', refOf(3)], f.io)).toBe(0);
    const warnings: string[] = [];
    const extras = await redraw(days, warnings);
    expect([extras.compare?.selected, extras.compare?.runs.find((r) => r.ref === refOf(3))?.how, warnings]).toEqual([refOf(3), 'chosen', []]);
  });

  it('control: without compare.json the default pick is selected', async () => {
    const days = await writeDays(DAYS);
    const extras = await redraw(days, []);
    expect([extras.compare?.selected, extras.compare?.runs[0]?.how]).toEqual([refOf(5), 'group']);
  });

  it('a chosen run that is gone falls back to the default pick with one warning', async () => {
    const days = await writeDays(DAYS);
    await writeFile(join(days.dirs.get(9) as string, CHOICE_FILE), choiceText(refOf(3)));
    await rm(days.dirs.get(3) as string, { recursive: true });
    const warnings: string[] = [];
    const extras = await redraw(days, warnings);
    expect(extras.compare?.selected).toBe(refOf(5));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(refOf(3));
  });
});
