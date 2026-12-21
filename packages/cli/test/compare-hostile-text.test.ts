import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ReportSchema, type Report } from '@smokejumper/core';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { writeRun } from './analyze-fixture';
import { fakeIo } from './fake-io';
import { GROUP, id, overflow, reportOn } from './compare-world';
import { richReport } from './report-fixture';

/**
 * Finding S3: an earlier run is a folder somebody else may have made, so every string of its report.json that the commands print
 * goes through `plainLine`. Every string of the report that the schema takes freely is made hostile at once: an escape sequence
 * that sets the title and clears the screen, a bell, a carriage return, an 8-bit CSI, and a line break that starts a forged line.
 */
const POISON = 'x\u001b]0;pwned\u0007\u001b[2J\nFORGED: line\r\u009b31m';

type Path = Array<string | number>;

function leavesOf(value: unknown, path: Path = []): Path[] {
  if (typeof value === 'string') return [path];
  if (Array.isArray(value)) return value.flatMap((item, i) => leavesOf(item, [...path, i]));
  if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => leavesOf(item, [...path, key]));
  return [];
}

function withLeaf(report: Report, path: Path, text: string): Report {
  const copy = structuredClone(report) as unknown as Record<string, unknown>;
  let at: Record<string | number, unknown> = copy;
  for (const step of path.slice(0, -1)) at = at[step] as Record<string | number, unknown>;
  at[path.at(-1) as string | number] = text;
  return copy as unknown as Report;
}

/** `base` with every string that the schema accepts as hostile text replaced by it, except the ones `keep` names; and how many that were. */
function poisoned(base: Report, keep: (path: Path) => boolean): { report: Report; count: number } {
  const paths = leavesOf(base).filter((path) => !keep(path) && ReportSchema.safeParse(withLeaf(base, path, POISON)).success);
  const report = paths.reduce((acc, path) => withLeaf(acc, path, POISON), base);
  expect(ReportSchema.safeParse(report).success).toBe(true);
  return { report, count: paths.length };
}

/** what the group scan reads to find a run: its id and its name (the test sets them) */
const identity = (path: Path): boolean => path[0] === 'run' && (path[1] === 'id' || path[1] === 'runName');
/** and what makes two runs the same page: where it is */
const places = (path: Path): boolean => identity(path) || ['route', 'url', 'urls', 'specId'].includes(String(path.at(-1)));

const asRun = (report: Report, day: number): Report => ({ ...report, run: { ...report.run, id: id(day), runName: GROUP } });

async function project(earlier: Report, later: Report): Promise<string> {
  const cwd = await makeTempDir('sj-hostile-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  await writeRun(runsDir, `${GROUP}/${id(3)}`, earlier, {});
  await writeRun(runsDir, `${GROUP}/${id(9)}`, later, {});
  return cwd;
}

async function say(cwd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const f = fakeIo(cwd);
  const code = await runCli(args, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

/** No byte a terminal acts on, and no line that starts with the forged one. */
function expectPlain(text: string): void {
  expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  expect(text.split('\n').filter((line) => line.startsWith('FORGED'))).toEqual([]);
}

describe('finding S3: every string of an earlier report that history prints is one plain line', () => {
  const base = richReport();
  const { report: hostile, count } = poisoned(base, identity);
  const later = asRun(base, 9);

  it('the test is not empty: many strings of the report are hostile', () => {
    expect(count).toBeGreaterThan(40);
  });

  it.each([
    ['history', ['history']],
    ['history --limit 5 --json', ['history', '--limit', '5', '--json']],
    ['history --route (a route that the hostile run has)', ['history', '--route', POISON]],
  ])('%s: no escape sequence and no forged line on stdout or stderr', async (_name, args) => {
    const r = await say(await project(asRun(hostile, 3), later), args);
    if (args.includes('--json')) expect(JSON.parse(r.stdout)).toBeDefined();
    else expectPlain(r.stdout);
    expectPlain(r.stderr);
  });

  it('the hostile start time of the earlier run is text on the same line as the run, in the table of runs', async () => {
    const r = await say(await project(asRun(hostile, 3), later), ['history']);
    expect(r.code).toBe(0);
    expect(r.stdout.trimEnd().split('\n')).toHaveLength(3);
    expect(r.stdout.split('\n')[1]).toContain('FORGED: line');
  });

  it('the hostile start time in a table of one route is text on the same line as the run', async () => {
    const earlier = asRun(base, 3);
    const r = await say(await project({ ...earlier, run: { ...earlier.run, startedAt: POISON } }, later), ['history', '--route', '/shop/route-1']);
    expect(r.code).toBe(0);
    expectPlain(r.stdout);
    expect(r.stdout.split('\n').find((line) => line.includes('FORGED: line'))).toContain(id(3));
  });
});

describe('finding S3: every string of an earlier report that compare prints is one plain line', () => {
  it('guard: an earlier report with every free string hostile (also the routes, addresses and spec ids), compared with a clean run, prints plain text on stdout and stderr', async () => {
    const hostile = poisoned(richReport(), identity).report;
    const r = await say(await project(asRun(hostile, 3), asRun(richReport(), 9)), ['compare']);
    expect(r.code).toBe(0);
    expectPlain(r.stdout);
    expectPlain(r.stderr);
  });

  /** an earlier run with a problem that this run fixed and a setting that differs, both in hostile text */
  const earlier = (): Report => {
    const run = reportOn({ day: 3, findings: [overflow(1)] });
    run.run = { ...run.run, config: { file: null, settings: [{ key: 'perf.slowApiMs', value: '1000', state: 'default' }], flags: [], env: [] }, looked: { checks: ['overflow'], rulesOff: [] } };
    return poisoned(run, places).report;
  };
  const later = (): Report => {
    const run = reportOn({ day: 9 });
    run.run = { ...run.run, config: { file: null, settings: [{ key: POISON, value: '2000', state: 'changed' }], flags: [], env: [] }, looked: { checks: ['overflow'], rulesOff: [] } };
    return run;
  };

  it('prints the hostile message, setting and notes of the earlier run as lines of their own', async () => {
    const r = await say(await project(earlier(), later()), ['compare']);
    expect(r.code).toBe(0);
    expectPlain(r.stdout);
    expectPlain(r.stderr);
    // the test reaches the strings it is about: the fixed problem and the setting are listed with the hostile text
    expect(r.stdout.split('\n').filter((line) => line.includes('FORGED: line')).length).toBeGreaterThanOrEqual(2);
  });
});
