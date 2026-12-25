import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { COPY, renderHtml, renderMarkdown } from '@smokejumper/report';
import { readRunPages } from '../src/analyze/read-run';
import { buildCompareExtras, scanFor } from '../src/compare/extras';
import { historyOf } from '../src/compare/history';
import { recordOf } from '../src/compare/record';
import { historyLines } from '../src/compare/text';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, writeRun } from './analyze-fixture';
import { GROUP, id, overflow, reportOn } from './compare-world';

/**
 * Finding F18: one run, one number. The header of the page counts problems (the findings of one group key, on any route); the
 * table "Earlier runs" and the `history` command count the same, with the level of the same group.
 */

/** the same problem (one group key) on three routes, as three findings: `n` is the problem, `route` the place */
const onRoutes = (n: number, routes: readonly string[], over: Partial<Finding> = {}): Finding[] =>
  routes.map((route, i) => overflow(n, { route, id: `f${String(n * 10 + i).padStart(11, '0')}`, fingerprint: `${n}${i}`.padEnd(64, 'a'), ...over }));

const failing = (): Finding[] => onRoutes(1, ['/a', '/b', '/c']);
const soon = (): Finding[] => onRoutes(2, ['/a', '/b'], { gating: false, severity: 'medium' });

async function world(then: Finding[], now: Finding[]) {
  const runsDir = join(await makeTempDir('sj-history-counts-'), 'runs');
  const days = [{ day: 3, findings: then }, { day: 9, findings: now }];
  const dirs = new Map<number, string>();
  for (const d of days) dirs.set(d.day, await writeRun(runsDir, `${GROUP}/${id(d.day)}`, reportOn(d), { 'requests/a@375.json': [entry()] }));
  const report = reportOn(days[1] as (typeof days)[number]);
  const place = { runsDir, id: id(9), name: GROUP };
  const scan = await scanFor(place, report);
  const stats = (await readRunPages(dirs.get(9) as string, report)).pages;
  const extras = await buildCompareExtras({ report, place, stats, scan, chosen: null });
  return { report, extras, scan };
}

const numbers = (html: string, pattern: RegExp): number[] => {
  const match = pattern.exec(html);
  if (match === null) throw new Error(`the page has nothing for ${String(pattern)}`);
  return match.slice(1).map(Number);
};

describe('finding F18: the page, the table of earlier runs and history count problems, not findings', () => {
  it('the row "This run" of the table equals the Must fix and Should fix of the header, when one problem is on several routes', async () => {
    const w = await world(failing(), [...failing(), ...soon()]);
    const html = renderHtml(w.report, { compare: w.extras });
    const [must] = numbers(html, /data-stat="must">(\d+) Must fix</);
    const [should] = numbers(html, /data-stat="should">(\d+) Should fix</);
    expect([must, should]).toEqual([1, 1]);
    expect(numbers(html, /<tr data-current="1">.*?<td class="n">(\d+)<\/td><td class="n">(\d+)<\/td>/s)).toEqual([must, should]);
  });

  it('the earlier run of the table counts its problems too: one problem on three routes is one', async () => {
    const w = await world([...failing(), ...soon()], failing());
    const html = renderHtml(w.report, { compare: w.extras });
    expect(numbers(html, /<tr><th scope="row">(?:(?!<tr).)*?<\/th><td>[^<]*<\/td><td class="n">(\d+)<\/td><td class="n">(\d+)<\/td>/s)).toEqual([1, 1]);
  });

  it('history gives the same numbers as the page: the table of the terminal and the points of --json', async () => {
    const w = await world(failing(), [...failing(), ...soon()]);
    const { points } = historyOf(recordOf(w.report), w.scan.runs.map((r) => r.rec));
    expect(points.map((p) => [p.must, p.should])).toEqual([[1, 0], [1, 1]]);
    const lines = historyLines(points).join('\n');
    expect(lines).toMatch(/\(latest\)\s+\S+\s+FAIL\s+1\s+1\s/);
  });

  it('a problem that is only suppressed counts in neither, as on the page; a problem of a low severity that does not gate is not Should fix', async () => {
    const suppressed = onRoutes(3, ['/a', '/b'], { status: 'suppressed' });
    const low = onRoutes(4, ['/a', '/b'], { gating: false, severity: 'low' });
    const w = await world([], [...failing(), ...suppressed, ...low]);
    const html = renderHtml(w.report, { compare: w.extras });
    const [must] = numbers(html, /data-stat="must">(\d+) Must fix</);
    const [should] = numbers(html, /data-stat="should">(\d+) Should fix</);
    expect([must, should]).toEqual([1, 0]);
    expect(numbers(html, /<tr data-current="1">.*?<td class="n">(\d+)<\/td><td class="n">(\d+)<\/td>/s)).toEqual([must, should]);
  });

  it('a problem with one finding that fails the run and one that does not is Must fix once and not Should fix', async () => {
    const mixed = [...onRoutes(5, ['/a'], { gating: true }), ...onRoutes(5, ['/b'], { gating: false, severity: 'medium', id: 'f00000000099', fingerprint: 'x'.padEnd(64, 'a') })];
    const w = await world([], mixed);
    expect(recordOf(w.report)).toMatchObject({ must: 1, should: 0 });
  });
});

/**
 * One card holds two group keys of one rule, each found on two pages: 4 findings, 2 group keys and 1 card at each level, so a
 * view that counts anything but cards shows another number.
 */
const cardOf = (rule: string, tag: string, first: number, over: Partial<Finding> = {}): Finding[] =>
  [first, first + 1].flatMap((n) => onRoutes(n, ['/a', '/b'], { source: 'a11y', selector: `#e${n}`, details: { ruleId: rule, html: `<${tag} class="x">` }, ...over }));

describe('one run, one number: the header, the table of earlier runs, the Routes tab, summary.md and the comment count cards', () => {
  const findings = [...cardOf('link-name', 'a', 10), ...cardOf('image-alt', 'img', 20, { gating: false, severity: 'medium' })];
  let w: Awaited<ReturnType<typeof world>>;
  beforeAll(async () => {
    w = await world([], findings);
  });
  const page = (): string => renderHtml(w.report, { compare: w.extras });

  it('the header says one Must fix and one Should fix', () => {
    expect(page()).toContain('data-stat="must">1 Must fix<');
    expect(page()).toContain('data-stat="should">1 Should fix<');
  });

  it('the row "This run" of the table of earlier runs, the history points and the record say the same', () => {
    expect(numbers(page(), /<tr data-current="1">.*?<td class="n">(\d+)<\/td><td class="n">(\d+)<\/td>/s)).toEqual([1, 1]);
    expect(historyOf(recordOf(w.report), []).points.map((p) => [p.must, p.should])).toEqual([[1, 1]]);
  });

  it('each row of the Routes tab counts the cards that have a finding on the route', () => {
    const rows = [...page().matchAll(/<article data-route-row.*?<\/article>/gs)].map((m) => m[0]);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const route = /data-route-row="([^"]*)"/.exec(row)?.[1] ?? '';
      const counts = [...row.matchAll(/<a href="#findings\?route=([^"&]*)&(?:amp;)?level=(\w+)">([^<]*)<\/a>/g)].map((m) => [decodeURIComponent(m[1] ?? ''), m[2], m[3]]);
      expect(counts).toEqual([[route, 'must', '1 must fix'], [route, 'should', '1 should fix']]);
    }
  });

  it('summary.md and the pull request comment open with the problems, the findings in brackets, and have one row for each card', () => {
    // the frame of the fixture states 5 gating findings whatever its list holds: set it to the 4 that gate here
    const md = renderMarkdown({ ...w.report, summary: { ...w.report.summary, gating: 4 } });
    expect(md).toContain('**1 problem must be fixed (4 findings).**');
    expect(md.split('\n').filter((line) => /^\| (Must fix|Should fix) /.test(line))).toHaveLength(2);
  });
});
