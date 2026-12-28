import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HistoryPoint } from '@smokejumper/report';
import { leftOutNote } from '../src/commands/history';
import { runCli } from '../src/program';
import { entry, pageOf, writeRun } from './analyze-fixture';
import { fakeIo } from './fake-io';
import { id, KB, overflow, refOf, reportOn, writeDays, type Day } from './compare-world';

async function history(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['history', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const lcp = (ms: number) => ({ lcpMs: ms, cls: 0.02, inpMs: 90, ttfbMs: 30 });
const logOf = (bytes: number) => ({ 'requests/a@375.json': [entry({ transferBytes: bytes })] });

/** three runs of /a at 375: LCP 1000, 1200 and 1500 ms, and 100, 200 and 300 KB; day 5 has a problem */
const DAYS: Day[] = [
  { day: 3, pages: [pageOf('/a', 375, { metrics: lcp(1000) })], logs: logOf(100 * KB) },
  { day: 5, pages: [pageOf('/a', 375, { metrics: lcp(1200) })], logs: logOf(200 * KB), findings: [overflow(1)] },
  { day: 9, pages: [pageOf('/a', 375, { metrics: lcp(1500) })], logs: logOf(300 * KB) },
];

describe('smokejumper history: the runs of the group over time', () => {
  it('a table of the runs, oldest first, the latest marked, with the verdict, Must fix, Should fix, pages, the median LCP and what was checked', async () => {
    const { cwd } = await writeDays(DAYS);
    const r = await history(cwd, []);
    expect(r.code).toBe(0);
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^REF\s+STARTED\s+VERDICT\s+MUST\s+SHOULD\s+PAGES\s+MEDIAN LCP\s+CHECKED$/);
    expect(lines.slice(1).map((line) => line.split(/\s{2,}/)[0])).toEqual([refOf(3), refOf(5), `${refOf(9)} (latest)`]);
    expect(lines[2]).toMatch(/FAIL\s+1\s+0\s+1\s+1200 ms\s+1 route at 1 size$/);
    expect(lines[1]).toMatch(/PASS\s+0\s+0\s+1\s+1000 ms\s+1 route at 1 size$/);
  });

  it('--limit keeps the newest runs, the latest included', async () => {
    const { cwd } = await writeDays(DAYS);
    const r = await history(cwd, ['--limit', '2']);
    expect(r.stdout.trimEnd().split('\n').slice(1).map((line) => line.split(/\s{2,}/)[0])).toEqual([refOf(5), `${refOf(9)} (latest)`]);
    expect(r.stderr).toBe('note: older runs are left out; raise --limit (at most 200)\n');
  });

  it('finding L8: the note says to raise --limit while it can be raised, and not at the largest limit', () => {
    expect(leftOutNote(2)).toBe('note: older runs are left out; raise --limit (at most 200)\n');
    expect(leftOutNote(199)).toBe('note: older runs are left out; raise --limit (at most 200)\n');
    expect(leftOutNote(200)).toBe('note: older runs are left out; 200 is the most that history lists\n');
  });

  it.each(['0', '201', 'abc', '2.5', '-1', ''])('--limit %j is an error that names the range', async (value) => {
    const { cwd } = await writeDays(DAYS);
    const r = await history(cwd, ['--limit', value]);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: --limit must be a whole number from 1 to 200 (got "${value}")\n`);
    expect(r.stdout).toBe('');
  });

  it('accepts 1 and 200 (control)', async () => {
    const { cwd } = await writeDays(DAYS);
    expect((await history(cwd, ['--limit', '1'])).code).toBe(0);
    expect((await history(cwd, ['--limit', '200'])).code).toBe(0);
  });

  it('--json is the points, the pick that chose them and whether the list was cut', async () => {
    const { cwd } = await writeDays(DAYS);
    const r = await history(cwd, ['--json']);
    const value = JSON.parse(r.stdout) as { now: string; how: string; runs: HistoryPoint[]; cut: boolean };
    expect([value.now, value.how, value.cut]).toEqual([refOf(9), 'group', false]);
    expect(value.runs.map((p) => [p.ref, p.current, p.verdict, p.must, p.medianLcpMs])).toEqual([
      [refOf(3), false, 'PASS', 0, 1000],
      [refOf(5), false, 'FAIL', 1, 1200],
      [refOf(9), true, 'PASS', 0, 1500],
    ]);
    expect(r.stderr).toBe('');
  });

  it('a run of another group and another site is not in the list (control: the group is)', async () => {
    const days = await writeDays(DAYS);
    const base = reportOn({ day: 4 });
    const elsewhere = { ...base, run: { ...base.run, runName: 'other', baseURL: 'http://elsewhere.test' } };
    await writeRun(days.runsDir, `other/${id(4)}`, elsewhere, {});
    const refs = (JSON.parse((await history(days.cwd, ['--json'])).stdout) as { runs: HistoryPoint[] }).runs.map((p) => p.ref);
    expect(refs).toEqual([refOf(3), refOf(5), refOf(9)]);
    expect(refs).not.toContain(`other/${id(4)}`);
  });

  it('there are no runs: exit 2 with the message the other commands give', async () => {
    const days = await writeDays([]);
    const r = await history(days.cwd, []);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/^error: no runs found in /);
  });
});

describe('smokejumper history --route', () => {
  it('LCP, CLS, INP and transfer for each screen size, oldest run first, with the transfer of that route read from its request logs', async () => {
    const { cwd } = await writeDays(DAYS);
    const r = await history(cwd, ['--route', '/a']);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines.slice(0, 2)).toEqual(['route /a', '375 px']);
    expect(lines[2]).toMatch(/^\s+REF\s+STARTED\s+LCP\s+CLS\s+INP\s+TRANSFER$/);
    const rows = lines.slice(3).map((line) => line.trim().split(/\s{2,}/));
    expect(rows.map(([ref, , lcpMs, cls, inp, transfer]) => [ref, lcpMs, cls, inp, transfer])).toEqual([
      [refOf(3), '1000 ms', '0.02', '90 ms', '100 KB'],
      [refOf(5), '1200 ms', '0.02', '90 ms', '200 KB'],
      [refOf(9), '1500 ms', '0.02', '90 ms', '300 KB'],
    ]);
  });

  // a page the site refused was loaded and not checked: it has no measure to list (D451)
  const refused = pageOf('/a', 375, { status: 403, incomplete: ['refused'], metrics: { lcpMs: null, cls: null, inpMs: null, ttfbMs: null } });

  it('a run in which the site refused the page has no row for it', async () => {
    const { cwd } = await writeDays([DAYS[0]!, { day: 5, pages: [refused] }, DAYS[2]!]);
    const lines = (await history(cwd, ['--route', '/a'])).stdout.trimEnd().split('\n');
    expect(lines.slice(3).map((line) => line.trim().split(/\s{2,}/)[0])).toEqual([refOf(3), refOf(9)]);
  });

  it('a route the site refused in every run is said to be refused, not to be in no run', async () => {
    const { cwd } = await writeDays([{ day: 3, pages: [refused] }, { day: 9, pages: [refused] }]);
    const r = await history(cwd, ['--route', '/a']);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: route "/a" was checked in none of the 2 runs: the site refused it in 2 of them\n');
  });

  // a page that redirected as its spec expects was not measured (D571)
  const redirected = pageOf('/a', 375, { redirect: { to: '/login', expected: true }, metrics: {}, requestLog: undefined });

  it('a run in which the page redirected as expected has no row for it', async () => {
    const { cwd } = await writeDays([DAYS[0]!, { day: 5, pages: [redirected] }, DAYS[2]!]);
    const lines = (await history(cwd, ['--route', '/a'])).stdout.trimEnd().split('\n');
    expect(lines.slice(3).map((line) => line.trim().split(/\s{2,}/)[0])).toEqual([refOf(3), refOf(9)]);
  });

  it('a route that redirected as expected in every run is said to redirect, not to be in no run', async () => {
    const { cwd } = await writeDays([{ day: 3, pages: [redirected] }, { day: 9, pages: [redirected] }]);
    const r = await history(cwd, ['--route', '/a']);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: route "/a" was measured in none of the 2 runs: it redirected, as its spec expects, in 2 of them\n');
  });

  it('a screen size with no log gets a dash for transfer and still shows its LCP', async () => {
    const { cwd } = await writeDays([{ day: 3, pages: [pageOf('/a', 375, { metrics: lcp(1000), requestLog: undefined })] }, { day: 9, pages: [pageOf('/a', 375, { metrics: lcp(900) })], logs: logOf(300 * KB) }]);
    const lines = (await history(cwd, ['--route', '/a'])).stdout.trimEnd().split('\n');
    expect(lines.at(-2)).toMatch(/1000 ms\s+0.02\s+90 ms\s+-$/);
    expect(lines.at(-1)).toMatch(/900 ms\s+0.02\s+90 ms\s+300 KB$/);
  });

  it('--json has the route and one point per run and screen size', async () => {
    const { cwd } = await writeDays(DAYS);
    const value = JSON.parse((await history(cwd, ['--route', '/a', '--json'])).stdout) as { route: string; points: Array<{ ref: string; viewport: number; transferBytes: number | null }> };
    expect(value.route).toBe('/a');
    expect(value.points.map((p) => [p.ref, p.viewport, p.transferBytes])).toEqual([
      [refOf(3), 375, 100 * KB],
      [refOf(5), 375, 200 * KB],
      [refOf(9), 375, 300 * KB],
    ]);
  });

  it('an unknown route is an error that lists the nearest ones', async () => {
    const { cwd } = await writeDays(DAYS.map((d) => ({ ...d, pages: [...(d.pages ?? []), pageOf('/checkout', 375)] })));
    const r = await history(cwd, ['--route', '/chekout']);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('error: route "/chekout" is in none of the 3 runs. Nearest: /checkout, /a\n');
  });

  it('a hostile route typed on the command line is printed as one plain line', async () => {
    const { cwd } = await writeDays(DAYS);
    const r = await history(cwd, ['--route', '/x\n::error::pwned\u001b[31m']);
    expect(r.code).toBe(2);
    expect(r.stderr.split('\n').some((line) => line.startsWith('::error::'))).toBe(false);
    expect(r.stderr).not.toContain('\u001b');
  });
});
