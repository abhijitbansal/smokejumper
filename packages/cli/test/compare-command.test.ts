import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ComparedRun } from '@smokejumper/report';
import { runCli } from '../src/program';
import { CHOICE_FILE } from '../src/compare/choice';
import { fakeIo } from './fake-io';
import { GROUP, id, overflow, refOf, writeDays, type Day } from './compare-world';
import { tab } from '../../report/test/helpers';
import { heldReport, redactedReport } from './share-copy-helpers';

async function compare(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['compare', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

/** day 3: problems 1 and 2; day 5: problem 2; day 9: problems 2 and 3 */
const DAYS: Day[] = [
  { day: 3, findings: [overflow(1), overflow(2)] },
  { day: 5, findings: [overflow(2)] },
  { day: 9, findings: [overflow(2), overflow(3)] },
];

const PLACEHOLDER = '<html></html>';

describe('smokejumper compare: the latest run with the run the report would pick', () => {
  it('prints what is new, fixed and still there, draws report.html again and ends with the report: line', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    const r = await compare(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines[0]).toBe(`compare: ${refOf(9)} (now) with ${refOf(5)} (then), the previous run of the group`);
    expect(lines).toContain('new: 1 finding');
    expect(lines).toContain('fixed: none');
    expect(lines).toContain('still there: 1 finding');
    expect(lines.at(-1)).toBe(`report: ${join(dirs.get(9) as string, 'report.html')}`);
    expect(await readFile(join(dirs.get(9) as string, 'report.html'), 'utf8')).not.toBe(PLACEHOLDER);
  });

  it('finding M6: the terminal and the JSON give the same two numbers, still there and ignored now, and the terminal gives them on two lines', async () => {
    const ignored = overflow(2, { status: 'suppressed', gating: false, suppression: { pattern: 'clipped', reason: 'known' } });
    const { cwd } = await writeDays([
      { day: 3, findings: [overflow(1), overflow(2)] },
      { day: 9, findings: [overflow(1), ignored] },
    ]);
    const text = await compare(cwd, []);
    const json = JSON.parse((await compare(cwd, ['--json'])).stdout) as { comparison: ComparedRun };
    expect([json.comparison.still, json.comparison.nowIgnored]).toEqual([1, 1]);
    expect(text.stdout.split('\n')).toEqual(expect.arrayContaining(['still there: 1 finding', 'ignored now: 1 finding']));
  });

  it('writes the choice to compare.json in the newer run and touches no other run', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    await compare(cwd, []);
    expect(JSON.parse(await readFile(join(dirs.get(9) as string, CHOICE_FILE), 'utf8'))).toEqual({ schemaVersion: 1, with: refOf(5) });
    expect(await readdir(dirs.get(5) as string)).not.toContain(CHOICE_FILE);
    expect(await readdir(dirs.get(3) as string)).not.toContain(CHOICE_FILE);
  });

  it('draws the shareable copy of the run again from the report, when the folder has one', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    const copy = join(dirs.get(9) as string, `smokejumper-${id(9)}.html`);
    await writeFile(copy, 'old copy');
    await compare(cwd, []);
    const sent = await readFile(copy, 'utf8');
    expect(sent).toContain('This is the file to send');
    // drawn from the report of this run, with the comparison that report.html now shows
    expect(heldReport(sent)).toEqual(redactedReport(await readFile(join(dirs.get(9) as string, 'report.json'), 'utf8')));
    expect(tab(sent, 'compare').replaceAll(/<[^>]*>|\(not in this copy\)/g, '')).toContain(id(5));
  });

  it('never gates and never opens a browser: a failing newer run still exits 0', async () => {
    const { cwd } = await writeDays(DAYS);
    const r = await compare(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('new: 1 finding');
  });
});

describe('smokejumper compare [run] --with <run>', () => {
  it('compares any past run, here the oldest, and says it was chosen', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    const r = await compare(cwd, ['--with', refOf(3)]);
    expect(r.code).toBe(0);
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines[0]).toBe(`compare: ${refOf(9)} (now) with ${refOf(3)} (then), the run you chose`);
    expect(lines).toContain('new: 1 finding');
    expect(lines).toContain('fixed: 1 finding');
    expect(lines).toContain('still there: 1 finding');
    expect(JSON.parse(await readFile(join(dirs.get(9) as string, CHOICE_FILE), 'utf8'))).toMatchObject({ with: refOf(3) });
  });

  it('the older of the two is always "then", whichever flag names it', async () => {
    const { cwd } = await writeDays(DAYS);
    const forward = await compare(cwd, [refOf(9), '--with', refOf(3)]);
    const swapped = await compare(cwd, [refOf(3), '--with', refOf(9)]);
    expect(swapped.stdout).toBe(forward.stdout);
    expect(forward.stdout.split('\n')[0]).toContain(`${refOf(9)} (now) with ${refOf(3)} (then)`);
  });

  it('a middle run as the first argument is compared with the run before it by default', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    const r = await compare(cwd, [refOf(5)]);
    expect(r.stdout.split('\n')[0]).toBe(`compare: ${refOf(5)} (now) with ${refOf(3)} (then), the previous run of the group`);
    expect(await readdir(dirs.get(5) as string)).toContain(CHOICE_FILE);
  });

  it('a run folder outside the runs directory is drawn once, and compare.json is not written for it, with a warning', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    const outside = join(cwd, 'downloaded', id(2));
    await mkdir(join(cwd, 'downloaded'), { recursive: true });
    const { cp } = await import('node:fs/promises');
    await cp(dirs.get(3) as string, outside, { recursive: true });
    const r = await compare(cwd, ['--with', outside]);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toContain('(then), the run you chose');
    expect(await readdir(dirs.get(9) as string)).not.toContain(CHOICE_FILE);
    expect(r.stderr).toMatch(/^warning: .*downloaded.* is outside the runs directory/);
  });

  it('finding L11: the warning says that an older compare.json of the run still applies to a later review or analyze', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    const outside = join(cwd, 'downloaded', id(2));
    await mkdir(join(cwd, 'downloaded'), { recursive: true });
    const { cp } = await import('node:fs/promises');
    await cp(dirs.get(3) as string, outside, { recursive: true });
    const r = await compare(cwd, ['--with', outside]);
    expect(r.stderr).toContain(`so the choice was not kept in ${CHOICE_FILE}; a ${CHOICE_FILE} that is already there, if any, still applies to a later review or analyze, and without one they draw the page with the run they would pick`);
  });

  it('the newer run is a folder outside the runs directory: drawn there, compared with a run of the directory, and the choice is not kept', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    const outside = join(cwd, 'downloaded', id(9));
    await mkdir(join(cwd, 'downloaded'), { recursive: true });
    const { cp } = await import('node:fs/promises');
    await cp(dirs.get(9) as string, outside, { recursive: true });
    const r = await compare(cwd, [outside, '--with', refOf(3)]);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toContain(`(then), the run you chose`);
    expect(await readdir(outside)).not.toContain(CHOICE_FILE);
    expect(r.stderr).toMatch(/^warning: .* is outside the runs directory/);
  });

  it('the newer run is a folder outside the runs directory and no run is named: no earlier run, exit 2', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    const outside = join(cwd, 'downloaded', id(9));
    await mkdir(join(cwd, 'downloaded'), { recursive: true });
    const { cp } = await import('node:fs/promises');
    await cp(dirs.get(9) as string, outside, { recursive: true });
    const r = await compare(cwd, [outside]);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: no earlier run to compare with; name one with --with <run>\n');
    expect(await readdir(outside)).not.toContain(CHOICE_FILE);
  });
});

describe('smokejumper compare: what is an error (exit 2)', () => {
  const cases: Array<[string, (days: Awaited<ReturnType<typeof writeDays>>) => string[], RegExp]> = [
    ['a run compared with itself', () => [refOf(9), '--with', refOf(9)], /error: .*the same run/],
    ['a run that is not there (--with)', () => ['--with', `${GROUP}/20261201-100000-a1b9`], /error: --with: unknown run "pr-42\/20261201-100000-a1b9" in .*Most recent runs: /],
    ['a run that is not there (the argument)', () => [`${GROUP}/20261201-100000-a1b9`], /error: unknown run "pr-42\/20261201-100000-a1b9" in /],
    ['a name that is none', () => ['--with', 'not a run!'], /error: --with: unknown run/],
  ];

  it.each(cases)('%s', async (_name, args, message) => {
    const days = await writeDays(DAYS);
    const r = await compare(days.cwd, args(days));
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(message);
    expect(await readdir(days.dirs.get(9) as string)).not.toContain(CHOICE_FILE);
  });

  it('a run whose report.json cannot be read (control: the others are fine)', async () => {
    const days = await writeDays(DAYS);
    await writeFile(join(days.dirs.get(3) as string, 'report.json'), 'not json');
    const r = await compare(days.cwd, ['--with', refOf(3)]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/error: .*report\.json is not valid JSON/);
    expect(r.stdout).toBe('');
    expect(await readdir(days.dirs.get(9) as string)).not.toContain(CHOICE_FILE);
    expect((await compare(days.cwd, ['--with', refOf(5)])).code).toBe(0);
  });

  it('no earlier run and none named: it says so and names the flag', async () => {
    const days = await writeDays([{ day: 9 }]);
    const r = await compare(days.cwd, []);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: no earlier run to compare with; name one with --with <run>\n');
    expect(r.stdout).toBe('');
  });

  it('there are no runs at all', async () => {
    const days = await writeDays([]);
    const r = await compare(days.cwd, []);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/^error: no runs found in /);
  });

  it('an unknown flag lists the accepted ones', async () => {
    const days = await writeDays(DAYS);
    const r = await compare(days.cwd, ['--nope']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--with');
  });
});

describe('smokejumper compare --json', () => {
  it('prints only the comparison as JSON on stdout, and the report: line on stderr', async () => {
    const { cwd, dirs } = await writeDays(DAYS);
    const r = await compare(cwd, ['--json', '--with', refOf(3)]);
    expect(r.code).toBe(0);
    const value = JSON.parse(r.stdout) as { now: string; then: string; persisted: boolean; comparison: ComparedRun };
    expect([value.now, value.then, value.persisted]).toEqual([refOf(9), refOf(3), true]);
    expect(value.comparison).toMatchObject({ ref: refOf(3), how: 'chosen', still: 1 });
    expect(value.comparison.fresh.rows.map((row) => row.groupKey)).toEqual([`g3`.padEnd(64, 'b')]);
    expect(r.stderr).toBe(`report: ${join(dirs.get(9) as string, 'report.html')}\n`);
  });

  it('a message from an earlier report is redacted in the JSON', async () => {
    const days = await writeDays([{ day: 3, findings: [overflow(1, { message: 'failed https://user:hunter2@host.test/x?token=abc123def456ghi' })] }, { day: 9 }]);
    const r = await compare(days.cwd, ['--json']);
    expect(r.stdout).toContain('failed');
    expect(r.stdout).not.toContain('hunter2');
    expect(r.stdout).not.toContain('abc123def456ghi');
  });
});

describe('smokejumper compare: text from a report is printed as plain lines', () => {
  it('a newline and an escape in an earlier message cannot start a line or style the terminal', async () => {
    const hostile = 'bad\n::error::pwned\u001b[31m';
    const days = await writeDays([{ day: 3, findings: [overflow(1, { message: hostile })] }, { day: 9 }]);
    const r = await compare(days.cwd, []);
    expect(r.stdout).not.toContain('\u001b');
    expect(r.stdout.split('\n').some((line) => line.startsWith('::error::'))).toBe(false);
    expect(r.stdout).toContain('::error::pwned');
  });
});
