import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ReportSchema } from '@smokejumper/core';
import { buildReportExtras } from '../src/commands/report-extras';
import { choiceText, CHOICE_FILE } from '../src/compare/choice';
import { runCli } from '../src/program';
import { entry, pageOf } from './analyze-fixture';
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

const WITH_LOGS: Day[] = DAYS.map((d) => ({ ...d, pages: [pageOf('/a', 375)], logs: { 'requests/a@375.json': [entry()] } }));

async function analyzePrint(cwd: string) {
  const f = fakeIo(cwd);
  const code = await runCli(['analyze', '--print'], f.io);
  return { code, stderr: f.stderr() };
}

describe('analyze --print draws report.html again with the choice of compare', () => {
  it('a choice whose run is gone gives exactly one plain warning line and the default pick', async () => {
    const days = await writeDays(WITH_LOGS);
    await writeFile(join(days.dirs.get(9) as string, CHOICE_FILE), choiceText(refOf(3)));
    await rm(days.dirs.get(3) as string, { recursive: true });
    const r = await analyzePrint(days.cwd);
    expect(r.code).toBe(0);
    const warnings = r.stderr.split('\n').filter((line) => line.includes(refOf(3)));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^warning: /);
    expect(await readFile(join(days.dirs.get(9) as string, 'report.html'), 'utf8')).toContain(refOf(5));
  });

  it('control: a choice whose run is there gives no warning', async () => {
    const days = await writeDays(WITH_LOGS);
    await writeFile(join(days.dirs.get(9) as string, CHOICE_FILE), choiceText(refOf(3)));
    const r = await analyzePrint(days.cwd);
    expect(r.code).toBe(0);
    expect(r.stderr.split('\n').filter((line) => line.includes(refOf(3)) && line.startsWith('warning:'))).toEqual([]);
  });
});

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
