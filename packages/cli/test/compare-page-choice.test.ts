import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPARE_RUNS_MAX, renderHtml } from '@smokejumper/report';
import { readRunPages } from '../src/analyze/read-run';
import { buildCompareExtras, scanFor } from '../src/compare/extras';
import type { EarlierRun } from '../src/compare/scan';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, writeRun } from './analyze-fixture';
import { GROUP, id, overflow, refOf, reportOn, type Day } from './compare-world';

async function world(days: Day[], now: Day) {
  const runsDir = join(await makeTempDir('sj-choice-'), 'runs');
  const dirs = new Map<number, string>();
  for (const d of [...days, now]) dirs.set(d.day, await writeRun(runsDir, `${GROUP}/${id(d.day)}`, reportOn(d), d.logs ?? { 'requests/a@375.json': [entry()] }));
  const report = reportOn(now);
  const place = { runsDir, id: id(now.day), name: GROUP };
  const scan = await scanFor(place, report);
  const stats = (await readRunPages(dirs.get(now.day) as string, report)).pages;
  return { report, place, scan, stats };
}

/** What the page says about the comparison it opens on: the option that is selected, the options, and the sections in the page. */
function pageOf(html: string) {
  const picker = /<select id="cmp-run">(.*?)<\/select>/s.exec(html)?.[1] ?? '';
  const options = [...picker.matchAll(/<option value="([^"]*)"( selected)?>/g)].map((m) => ({ ref: m[1] as string, selected: m[2] !== undefined }));
  const sections = [...html.matchAll(/<section class="cmp-run" data-compare-run="([^"]*)"/g)].map((m) => m[1] as string);
  return { options, sections, selected: options.filter((o) => o.selected).map((o) => o.ref) };
}

describe('finding H1: a run chosen from outside the 10 newest opens the Compare tab', () => {
  const days = Array.from({ length: 13 }, (_, i) => ({ day: i + 1, findings: i === 0 ? [overflow(1)] : [] }));

  it('the page lists the chosen run first, selected, and still lists 10 runs', async () => {
    const w = await world(days, { day: 20 });
    const oldest = w.scan.runs.find((r) => r.rec.ref === refOf(1)) as EarlierRun;
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: oldest });
    const page = pageOf(renderHtml(w.report, { compare: extras }));
    expect(page.options).toHaveLength(COMPARE_RUNS_MAX);
    expect(page.selected).toEqual([refOf(1)]);
    expect(page.options[0]?.ref).toBe(refOf(1));
    expect(page.sections[0]).toBe(refOf(1));
    expect(page.sections).toHaveLength(COMPARE_RUNS_MAX);
    // the nine newest runs follow it; the 10th default entry is the one that gives way
    expect(page.options.slice(1).map((o) => o.ref)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5].map(refOf));
  });

  it('the comparison that opens is the chosen one: its problem, fixed since then, is on the page and the tab count is of it', async () => {
    const w = await world(days, { day: 20 });
    const oldest = w.scan.runs.find((r) => r.rec.ref === refOf(1)) as EarlierRun;
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: oldest });
    expect(extras.selected).toBe(refOf(1));
    expect(extras.runs[0]).toMatchObject({ ref: refOf(1), how: 'chosen' });
    expect(extras.runs[0]?.fixed.total).toBe(1);
    expect(renderHtml(w.report, { compare: extras })).toContain(`data-compare-run="${refOf(1)}"`);
  });

  it('a chosen run that is in the list opens on it and the list is as it was (control)', async () => {
    const w = await world(days, { day: 20 });
    const inList = w.scan.runs.find((r) => r.rec.ref === refOf(8)) as EarlierRun;
    const extras = await buildCompareExtras({ report: w.report, place: w.place, stats: w.stats, scan: w.scan, chosen: inList });
    const page = pageOf(renderHtml(w.report, { compare: extras }));
    expect(page.selected).toEqual([refOf(8)]);
    expect(page.options.map((o) => o.ref)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4].map(refOf));
  });
});
