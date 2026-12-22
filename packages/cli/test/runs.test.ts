import { execFileSync } from 'node:child_process';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { resolveRunRef } from '../src/commands/run-ref';
import { listRuns } from '../src/commands/runs';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

const BASE_URL = 'http://localhost:3000';

interface ReportFields {
  command?: unknown;
  mode?: unknown;
  runName?: string;
  startedAt?: unknown;
  baseURL?: unknown;
  exitCode?: unknown;
  pages?: unknown;
  findings?: unknown;
}

/** A run directory under `runsDir` with a report.json holding only the fields `runs` reads. */
async function writeReport(runsDir: string, rel: string, fields: ReportFields): Promise<void> {
  const run: Record<string, unknown> = { id: rel, mode: fields.mode ?? 'run', startedAt: fields.startedAt ?? '2026-12-13T10:15:00.000Z', baseURL: fields.baseURL ?? BASE_URL };
  if (fields.command !== undefined) run.command = fields.command;
  if (fields.runName !== undefined) run.runName = fields.runName;
  // `undefined` means the default; `null` is written as it is, a value of the wrong type
  const summary = { exitCode: fields.exitCode === undefined ? 0 : fields.exitCode, pages: fields.pages === undefined ? 1 : fields.pages, findings: fields.findings === undefined ? 0 : fields.findings };
  await mkdir(join(runsDir, rel), { recursive: true });
  await writeFile(join(runsDir, rel, 'report.json'), JSON.stringify({ schemaVersion: 1, run, summary }));
}

async function writeFiles(runsDir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(runsDir, rel, '..'), { recursive: true });
    await writeFile(join(runsDir, rel), text);
  }
}

/** The runs folder of the spec's example: a named baseline, a plan pack, a 0.1.0 crawl, a corrupt report, a run in progress and a stray folder. */
async function listFixture(): Promise<{ cwd: string; runsDir: string }> {
  const cwd = await makeTempDir('sj-runs-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  await writeReport(runsDir, 'pr-42/20261213-101500-a1b2', { command: 'baseline', runName: 'pr-42', exitCode: 1, pages: 12, findings: 3 });
  await writeFiles(runsDir, {
    '20261212-090000-0002/plan/pack.json': JSON.stringify({ schemaVersion: 1, baseURL: BASE_URL, routes: [{}, {}] }),
    '20261210-070000-0003/report.json': '{ nope',
    '20261209-060000-0004/llm.jsonl': '',
    'notes/readme.txt': 'not a run',
  });
  await writeReport(runsDir, '20261211-080000-0001', { mode: 'crawl', startedAt: '2026-12-11T08:00:00.000Z', exitCode: 0, pages: 4, findings: 0 });
  return { cwd, runsDir };
}

const HEADER = 'ID                    NAME   COMMAND   VERDICT  EXIT  PAGES  FINDINGS  STARTED';
const ROW_BASELINE = '20261213-101500-a1b2  pr-42  baseline  FAIL     1     12     3         2026-12-13T10:15:00.000Z';

/** What `runs --json` prints for `listFixture()`: the runs directory and every field of each run, newest first. */
function listedRuns(runsDir: string): { runsDir: string; runs: Array<Record<string, unknown>> } {
  return {
    runsDir,
    runs: [
      {
        id: '20261213-101500-a1b2',
        name: 'pr-42',
        ref: 'pr-42/20261213-101500-a1b2',
        dir: join(runsDir, 'pr-42/20261213-101500-a1b2'),
        command: 'baseline',
        verdict: 'FAIL',
        exitCode: 1,
        pages: 12,
        findings: 3,
        startedAt: '2026-12-13T10:15:00.000Z',
        baseURL: BASE_URL,
      },
      {
        id: '20261212-090000-0002',
        name: null,
        ref: '20261212-090000-0002',
        dir: join(runsDir, '20261212-090000-0002'),
        command: 'plan',
        verdict: null,
        exitCode: null,
        pages: 2,
        findings: null,
        startedAt: '2026-12-12T09:00:00.000Z',
        baseURL: BASE_URL,
      },
      {
        id: '20261211-080000-0001',
        name: null,
        ref: '20261211-080000-0001',
        dir: join(runsDir, '20261211-080000-0001'),
        command: 'crawl',
        verdict: 'PASS',
        exitCode: 0,
        pages: 4,
        findings: 0,
        startedAt: '2026-12-11T08:00:00.000Z',
        baseURL: BASE_URL,
      },
    ],
  };
}

describe('smokejumper runs', () => {
  it('lists runs newest first as a table, with a warning for the report it cannot read', async () => {
    const { cwd } = await listFixture();
    const f = fakeIo(cwd);
    expect(await runCli(['runs'], f.io)).toBe(0);
    expect(f.stdout()).toBe(
      [
        HEADER,
        ROW_BASELINE,
        '20261212-090000-0002  -      plan      -        -     2      -         2026-12-12T09:00:00.000Z',
        '20261211-080000-0001  -      crawl     PASS     0     4      0         2026-12-11T08:00:00.000Z',
        '',
      ].join('\n'),
    );
    expect(f.stderr()).toBe('warning: 20261210-070000-0003: report.json could not be read\n');
  });

  it('--json prints the runs directory and every field of each run', async () => {
    const { cwd, runsDir } = await listFixture();
    const f = fakeIo(cwd);
    expect(await runCli(['runs', '--json'], f.io)).toBe(0);
    expect(f.stdout().endsWith('}\n')).toBe(true);
    expect(JSON.parse(f.stdout())).toEqual(listedRuns(runsDir));
    expect(f.stderr()).toBe('warning: 20261210-070000-0003: report.json could not be read\n');
  });

  it('--json writes what a terminal acts on as escapes, and the value parses back', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const baseURL = `${BASE_URL}/\u009b2K\u202e`;
    await writeReport(join(cwd, '.smokejumper', 'runs'), '20261213-101500-a1b2', { baseURL });
    const f = fakeIo(cwd);

    expect(await runCli(['runs', '--json'], f.io)).toBe(0);

    expect(f.stdout()).not.toMatch(/[\u009b\u202e]/);
    expect((JSON.parse(f.stdout()) as { runs: Array<{ baseURL: string }> }).runs[0]!.baseURL).toBe(baseURL);
  });

  it.each([[2], [3]])('exit %i reads INCOMPLETE', async (exitCode) => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    await writeReport(runsDir, '20261213-101500-a1b2', { exitCode });
    const { runs } = await listRuns(runsDir);
    expect(runs[0]).toMatchObject({ verdict: 'INCOMPLETE', exitCode });
  });

  it('takes the name from the folder, not from run.runName', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    await writeReport(runsDir, 'pr-42/20261213-101500-a1b2', { runName: 'something-else' });
    await writeReport(runsDir, '20261212-090000-0002', { runName: 'pr-99' });
    const { runs } = await listRuns(runsDir);
    expect(runs.map((r) => [r.ref, r.name])).toEqual([
      ['pr-42/20261213-101500-a1b2', 'pr-42'],
      ['20261212-090000-0002', null],
    ]);
  });

  it('--limit keeps the newest runs and does not open the older reports', async () => {
    const { cwd } = await listFixture();
    const f = fakeIo(cwd);
    expect(await runCli(['runs', '--limit', '1'], f.io)).toBe(0);
    expect(f.stdout()).toBe([HEADER, ROW_BASELINE, ''].join('\n'));
    expect(f.stderr()).toBe('');
  });

  it('--limit counts only the runs it lists: a run it skips does not use up the limit', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    await writeFiles(runsDir, { '20261213-101500-a1b2/report.json': '[]', '20261212-090000-0001/llm.jsonl': '' });
    await writeReport(runsDir, '20261211-080000-0002', {});
    const { runs, warnings } = await listRuns(runsDir, { limit: 1 });
    expect(runs.map((r) => r.ref)).toEqual(['20261211-080000-0002']);
    expect(warnings).toEqual(['20261213-101500-a1b2: report.json could not be read']);
  });

  it('lists every run when no limit is given', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    for (let i = 0; i < 25; i++) await writeReport(runsDir, `20261201-0800${String(i).padStart(2, '0')}-0001`, {});
    const { runs } = await listRuns(runsDir);
    expect(runs).toHaveLength(25);
    expect((await listRuns(runsDir, { limit: 3 })).runs).toHaveLength(3);
  });

  it('shows at most 20 runs by default and --limit raises it', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    for (let i = 0; i < 22; i++) await writeReport(runsDir, `20261201-0800${String(i).padStart(2, '0')}-0001`, {});
    const lines = async (args: string[]): Promise<number> => {
      const f = fakeIo(cwd);
      expect(await runCli(args, f.io)).toBe(0);
      return f.stdout().trimEnd().split('\n').length - 1; // the header is not a run
    };
    expect(await lines(['runs'])).toBe(20);
    expect(await lines(['runs', '--limit', '22'])).toBe(22);
  });

  it.each(['0', '1001', 'abc', '1.5', ''])('--limit takes a whole number from 1 to 1000, not %j', async (value) => {
    const { cwd } = await listFixture();
    const f = fakeIo(cwd);
    expect(await runCli(['runs', '--limit', value], f.io)).toBe(2);
    expect(f.stderr()).toBe(`error: --limit must be a whole number from 1 to 1000 (got "${value}")\n`);
    expect(f.stdout()).toBe('');
  });

  it.each(['1', '1000'])('--limit %s is accepted', async (value) => {
    const { cwd } = await listFixture();
    const f = fakeIo(cwd);
    expect(await runCli(['runs', '--limit', value], f.io)).toBe(0);
  });

  it('no runs is not an error', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const text = fakeIo(cwd);
    expect(await runCli(['runs'], text.io)).toBe(0);
    expect(text.stdout()).toBe('');
    expect(text.stderr()).toBe(`no runs found in ${runsDir}\n`);
    const json = fakeIo(cwd);
    expect(await runCli(['runs', '--json'], json.io)).toBe(0);
    expect(JSON.parse(json.stdout())).toEqual({ runsDir, runs: [] });
    expect(json.stdout()).toBe(`${JSON.stringify({ runsDir, runs: [] }, null, 2)}\n`);
    expect(json.stderr()).toBe('');
  });

  it('reads the config\'s runsDir', async () => {
    const cwd = await makeTempDir('sj-runs-');
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3000', framework: 'generic', runsDir: 'qa-runs' }));
    await writeReport(join(cwd, 'qa-runs'), '20261213-101500-a1b2', { command: 'run', pages: 7 });
    const f = fakeIo(cwd);
    expect(await runCli(['runs'], f.io)).toBe(0);
    expect(f.stdout()).toBe(
      [
        'ID                    NAME  COMMAND  VERDICT  EXIT  PAGES  FINDINGS  STARTED',
        '20261213-101500-a1b2  -     run      PASS     0     7      0         2026-12-13T10:15:00.000Z',
        '',
      ].join('\n'),
    );
  });

  it('a value of a report cannot start a line of its own', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    await writeReport(runsDir, '20261213-101500-a1b2', { startedAt: 'x\nFAKE ROW' });
    const f = fakeIo(cwd);
    expect(await runCli(['runs'], f.io)).toBe(0);
    const lines = f.stdout().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('20261213-101500-a1b2  -     run      PASS     0     1      0         x FAKE ROW');
  });

  it.each([
    ['summary.pages is a string', { pages: '12' }],
    ['summary.exitCode is 7', { exitCode: 7 }],
    ['summary.findings is missing', { findings: null }],
    ['run.startedAt is a number', { startedAt: 5 }],
    ['run.command is not a command', { command: 'deploy' }],
  ])('a report where %s is skipped with a warning', async (_label, fields) => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    await writeReport(runsDir, '20261213-101500-a1b2', fields);
    await writeReport(runsDir, '20261212-090000-0001', {});
    const { runs, warnings } = await listRuns(runsDir);
    expect(runs.map((r) => r.ref)).toEqual(['20261212-090000-0001']);
    expect(warnings).toEqual(['20261213-101500-a1b2: report.json could not be read']);
  });

  describe('a run file that is not a regular file of the run is skipped with a warning and never opened (D270)', () => {
    const OLDER = '20261212-090000-0001';
    const NEWER = '20261213-101500-a1b2';

    it.skipIf(process.platform === 'win32')('a report.json that is a named pipe (a read of it would wait for ever)', async () => {
      const cwd = await makeTempDir('sj-runs-');
      const runsDir = join(cwd, '.smokejumper', 'runs');
      await writeReport(runsDir, OLDER, {});
      await mkdir(join(runsDir, NEWER), { recursive: true });
      execFileSync('mkfifo', [join(runsDir, NEWER, 'report.json')]);
      const { runs, warnings } = await listRuns(runsDir);
      expect(runs.map((r) => r.ref)).toEqual([OLDER]);
      expect(warnings).toEqual([`${NEWER}: report.json could not be read`]);
    }, 20_000);

    it.skipIf(process.platform === 'win32')('a plan/pack.json that is a named pipe', async () => {
      const cwd = await makeTempDir('sj-runs-');
      const runsDir = join(cwd, '.smokejumper', 'runs');
      await writeReport(runsDir, OLDER, {});
      await mkdir(join(runsDir, NEWER, 'plan'), { recursive: true });
      execFileSync('mkfifo', [join(runsDir, NEWER, 'plan', 'pack.json')]);
      const { runs, warnings } = await listRuns(runsDir);
      expect(runs.map((r) => r.ref)).toEqual([OLDER]);
      expect(warnings).toEqual([`${NEWER}: plan/pack.json could not be read`]);
    }, 20_000);

    it('a report.json that is a link to a valid report outside the run', async () => {
      const cwd = await makeTempDir('sj-runs-');
      const runsDir = join(cwd, '.smokejumper', 'runs');
      await writeReport(runsDir, OLDER, {});
      // the report that the link points at would list as a run of its own if it were read
      await writeReport(join(cwd, 'elsewhere'), 'x', {});
      await mkdir(join(runsDir, NEWER), { recursive: true });
      await symlink(join(cwd, 'elsewhere', 'x', 'report.json'), join(runsDir, NEWER, 'report.json'));
      const { runs, warnings } = await listRuns(runsDir);
      expect(runs.map((r) => r.ref)).toEqual([OLDER]);
      expect(warnings).toEqual([`${NEWER}: report.json could not be read`]);
    });
  });

  it('a plan pack that cannot be read is skipped with a warning, and a run with no report or pack without one', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    await writeFiles(runsDir, {
      '20261213-101500-a1b2/plan/pack.json': '{ nope',
      '20261212-090000-0002/plan/pack.json': JSON.stringify({ baseURL: BASE_URL, routes: 'none' }),
      '20261211-080000-0003/plan/drafts.schema.json': '{}',
      'pr-42/20261210-070000-0004/plan/pack.json': JSON.stringify({ schemaVersion: 1, baseURL: BASE_URL, routes: [{}, {}, {}] }),
    });
    const { runs, warnings } = await listRuns(runsDir);
    expect(runs).toMatchObject([{ ref: 'pr-42/20261210-070000-0004', name: 'pr-42', command: 'plan', pages: 3, startedAt: '2026-12-10T07:00:00.000Z' }]);
    expect(warnings).toEqual(['20261213-101500-a1b2: plan/pack.json could not be read', '20261212-090000-0002: plan/pack.json could not be read']);
  });

  it('a report wins over a plan pack in the same run directory', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    await writeReport(runsDir, '20261213-101500-a1b2', { command: 'run' });
    await writeFiles(runsDir, { '20261213-101500-a1b2/plan/pack.json': JSON.stringify({ baseURL: BASE_URL, routes: [] }) });
    const { runs } = await listRuns(runsDir);
    expect(runs).toMatchObject([{ command: 'run', verdict: 'PASS' }]);
  });

  describe('a run id that carries a computer name (D339)', () => {
    const OLD_SHAPE = '20261219-221500-ffff';
    const NEW_SHAPE = '20261219-221501-dev-macbook-pro-0000';

    it('a run with a computer name made one second after a run of the old shape is the newest in listRuns and is what latest resolves to', async () => {
      const cwd = await makeTempDir('sj-runs-');
      const runsDir = join(cwd, '.smokejumper', 'runs');
      await writeReport(runsDir, OLD_SHAPE, {});
      await writeReport(runsDir, NEW_SHAPE, {});
      expect((await listRuns(runsDir, { limit: 10 })).runs.map((r) => r.id)).toEqual([NEW_SHAPE, OLD_SHAPE]);
      expect(await resolveRunRef({ runsDir, cwd: runsDir, ref: 'latest', file: 'report.json' })).toMatchObject({ ok: true, id: NEW_SHAPE });
    });

    it('two runs of the same second, one of each shape, are both listed and neither hides the other (control)', async () => {
      const cwd = await makeTempDir('sj-runs-');
      const runsDir = join(cwd, '.smokejumper', 'runs');
      await writeReport(runsDir, '20261219-221500-0000', {});
      await writeReport(runsDir, '20261219-221500-dev-macbook-pro-0000', {});
      const ids = (await listRuns(runsDir, { limit: 10 })).runs.map((r) => r.id);
      expect([...ids].sort()).toEqual(['20261219-221500-0000', '20261219-221500-dev-macbook-pro-0000']);
    });

    it('the table shows the whole id and reads the time from the id of either shape', async () => {
      const cwd = await makeTempDir('sj-runs-');
      const runsDir = join(cwd, '.smokejumper', 'runs');
      await mkdir(join(runsDir, NEW_SHAPE, 'plan'), { recursive: true });
      await writeFile(join(runsDir, NEW_SHAPE, 'plan', 'pack.json'), JSON.stringify({ schemaVersion: 1, baseURL: BASE_URL, routes: [{}] }));
      const { runs } = await listRuns(runsDir);
      expect(runs).toMatchObject([{ id: NEW_SHAPE, startedAt: '2026-12-19T22:15:01.000Z' }]);
    });
  });

  it('an unknown flag exits 2 and lists the accepted ones', async () => {
    const cwd = await makeTempDir('sj-runs-');
    const f = fakeIo(cwd);
    expect(await runCli(['runs', '--bogus'], f.io)).toBe(2);
    expect(f.stderr()).toContain('accepted options for runs: --json, --limit <n>');
  });
});
