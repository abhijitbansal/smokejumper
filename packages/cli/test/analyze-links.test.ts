import { execFileSync } from 'node:child_process';
import { link, lstat, mkdir, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry, pageOf, reportOf, twoRuns, writeRun } from './analyze-fixture';
import { OLDER_REF, TWENTY_MB, RUN_FILES, FILES, analyze, statsOf } from './analyze-shared';

describe('analyze never writes through a symbolic link in the run folder (D270)', () => {
  const OUTSIDE_BYTES = 'not smokejumper\n';

  /** A folder next to the project, outside the run, with one file in it. */
  async function outsideFolder(): Promise<{ folder: string; file: string }> {
    const folder = await makeTempDir('sj-analyze-outside-');
    const file = join(folder, 'precious.txt');
    await writeFile(file, OUTSIDE_BYTES);
    return { folder, file };
  }

  it.each([[[]], [['--print']]])('analysis/ that is a link to a folder: exit 2 and the folder is not written (analyze %j)', async (args: string[]) => {
    const { cwd, newer } = await twoRuns();
    const { folder } = await outsideFolder();
    await symlink(folder, join(newer, 'analysis'));
    const r = await analyze(cwd, args);
    expect(r).toMatchObject({ code: 2, stdout: '', stderr: `error: ${join(newer, 'analysis')} is a symbolic link; smokejumper does not write through links in a run folder\n` });
    expect(await readdir(folder)).toEqual(['precious.txt']);
    expect(await readFile(join(folder, 'precious.txt'), 'utf8')).toBe(OUTSIDE_BYTES);
  });

  it('analysis that is a plain file: exit 2 and the file is unchanged', async () => {
    const { cwd, newer } = await twoRuns();
    await writeFile(join(newer, 'analysis'), 'a file');
    const r = await analyze(cwd, []);
    expect(r).toMatchObject({ code: 2, stderr: `error: ${join(newer, 'analysis')} is not a folder; smokejumper cannot write its files there\n` });
    expect(await readFile(join(newer, 'analysis'), 'utf8')).toBe('a file');
  });

  it('analysis/stats.json that is a link to a file: the file is not written and the run gets a regular stats.json', async () => {
    const { cwd, newer } = await twoRuns();
    const { file } = await outsideFolder();
    await mkdir(join(newer, 'analysis'));
    await symlink(file, join(newer, 'analysis', 'stats.json'));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    expect((await lstat(join(newer, 'analysis', 'stats.json'))).isFile()).toBe(true);
    expect((await statsOf(newer)).pages.map((p) => p.route)).toEqual(['/a', '/b']);
    // positive control: the other files are written, and no temporary file stays
    expect((await readdir(join(newer, 'analysis'))).sort()).toEqual(['anomalies.schema.json', 'pack.json', 'pack.md', 'stats.json']);
  });

  it('analysis/pack.md that is a link to a file: the file is not written', async () => {
    const { cwd, newer } = await twoRuns();
    const { file } = await outsideFolder();
    await mkdir(join(newer, 'analysis'));
    await symlink(file, join(newer, 'analysis', 'pack.md'));
    expect((await analyze(cwd, [])).code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    expect((await lstat(join(newer, 'analysis', 'pack.md'))).isFile()).toBe(true);
    expect(await readFile(join(newer, 'analysis', 'pack.md'), 'utf8')).toContain('smokejumper analyze');
  });

  it('a normal run writes the four files and nothing else', async () => {
    const { cwd, newer } = await twoRuns();
    expect((await analyze(cwd, [])).code).toBe(0);
    expect((await readdir(join(newer, 'analysis'))).sort()).toEqual(['anomalies.schema.json', 'pack.json', 'pack.md', 'stats.json']);
    expect((await readdir(newer)).sort()).toEqual([...RUN_FILES, 'analysis'].sort());
  });

  it('--print with analysis/stats.json a link to a file: the file is not written and the run gets a regular stats.json', async () => {
    const { cwd, newer } = await twoRuns();
    const { file } = await outsideFolder();
    await mkdir(join(newer, 'analysis'));
    await symlink(file, join(newer, 'analysis', 'stats.json'));
    expect((await analyze(cwd, ['--print'])).code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    expect((await lstat(join(newer, 'analysis', 'stats.json'))).isFile()).toBe(true);
    expect((await statsOf(newer)).pages.map((p) => p.route)).toEqual(['/a', '/b']);
  });

  it('analysis/pack.md that is a folder: exit 2 with a message, and stats.json is not written', async () => {
    const { cwd, newer } = await twoRuns();
    await mkdir(join(newer, 'analysis', 'pack.md'), { recursive: true });
    const r = await analyze(cwd, []);
    expect(r).toMatchObject({ code: 2, stdout: '', stderr: `error: ${join(newer, 'analysis', 'pack.md')} is a folder; smokejumper cannot replace it with a file\n` });
    expect(await readdir(join(newer, 'analysis'))).toEqual(['pack.md']);
  });

  describe('the answer file the pack tells the agent to write is never a way out of the run (D272)', () => {
    const planted = (dir: string): string => join(dir, 'analysis', 'answer.json');
    const removedWarning = (dir: string): string =>
      `warning: ${planted(dir)} was a symbolic link, a pipe or a hard link, not a plain file of this run; it was removed, so an answer written there stays in the run folder\n`;

    it('analysis/answer.json that is a link to a file: it is removed, the file is untouched and a warning says so', async () => {
      const { cwd, newer } = await twoRuns();
      const { file } = await outsideFolder();
      await mkdir(join(newer, 'analysis'));
      await symlink(file, planted(newer));
      const r = await analyze(cwd, []);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(removedWarning(newer));
      expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
      expect((await readdir(join(newer, 'analysis'))).sort()).toEqual(FILES);
      // what the agent now writes at the path the pack names is a new file of the run
      await writeFile(planted(newer), '{}');
      expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    });

    it('analysis/answer.json that is a dangling link: it is removed too', async () => {
      const { cwd, newer } = await twoRuns();
      const { folder } = await outsideFolder();
      await mkdir(join(newer, 'analysis'));
      await symlink(join(folder, 'not-there-yet'), planted(newer));
      expect((await analyze(cwd, [])).stderr).toContain(removedWarning(newer));
      await writeFile(planted(newer), '{}');
      expect(await readdir(folder)).toEqual(['precious.txt']);
    });

    it('analysis/answer.json that is a pipe: it is removed', async () => {
      const { cwd, newer } = await twoRuns();
      await mkdir(join(newer, 'analysis'));
      execFileSync('mkfifo', [planted(newer)]);
      const r = await analyze(cwd, []);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain(removedWarning(newer));
      expect((await readdir(join(newer, 'analysis'))).sort()).toEqual(FILES);
    });

    it('analysis/answer.json that is a hard link to a file outside the run: it is removed and the file keeps its bytes', async () => {
      const { cwd, newer } = await twoRuns();
      const { file } = await outsideFolder();
      await mkdir(join(newer, 'analysis'));
      await link(file, planted(newer));
      expect((await analyze(cwd, [])).stderr).toContain(removedWarning(newer));
      await writeFile(planted(newer), '{}');
      expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    });

    it('analysis/answer.json that is a plain file of the run stays, with no warning (positive control)', async () => {
      const { cwd, newer } = await twoRuns();
      await mkdir(join(newer, 'analysis'));
      await writeFile(planted(newer), '{"mine":true}');
      const r = await analyze(cwd, []);
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('warning:');
      expect(await readFile(planted(newer), 'utf8')).toBe('{"mine":true}');
    });

    it('analysis/answer.json that is a folder: exit 2, and nothing is written', async () => {
      const { cwd, newer } = await twoRuns();
      await mkdir(planted(newer), { recursive: true });
      const r = await analyze(cwd, []);
      expect(r).toMatchObject({ code: 2, stdout: '', stderr: `error: ${planted(newer)} is a folder; smokejumper cannot replace it with a file\n` });
      expect(await readdir(join(newer, 'analysis'))).toEqual(['answer.json']);
    });

    it('--print does not touch it', async () => {
      const { cwd, newer } = await twoRuns();
      const { file } = await outsideFolder();
      await mkdir(join(newer, 'analysis'));
      await symlink(file, planted(newer));
      expect((await analyze(cwd, ['--print'])).code).toBe(0);
      expect((await lstat(planted(newer))).isSymbolicLink()).toBe(true);
    });
  });

  describe('--ingest reads no run file through a link', () => {
    const ANSWER = { reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, anomalies: [] };

    /** The newer run of `twoRuns`, analyzed once so it has a pack, and an empty answer next to it. */
    async function ingestable() {
      const p = await twoRuns();
      expect((await analyze(p.cwd, [])).code).toBe(0);
      const answer = join(p.newer, 'analysis', 'answer.json');
      await writeFile(answer, JSON.stringify(ANSWER));
      const run = (): Promise<{ code: number; stdout: string; stderr: string }> => analyze(p.cwd, [p.newer, '--ingest', answer]);
      return { ...p, run };
    }

    /** Moves `name` of the run to an outside folder and leaves a link to it; returns the outside file and its bytes. */
    async function linkOut(dir: string, name: string): Promise<{ file: string; bytes: string }> {
      const { folder } = await outsideFolder();
      const file = join(folder, name.replace(/\//g, '_'));
      const bytes = await readFile(join(dir, name), 'utf8');
      await writeFile(file, bytes);
      await rm(join(dir, name));
      await symlink(file, join(dir, name));
      return { file, bytes };
    }

    it('a run that is not linked takes the answer (positive control)', async () => {
      const { newer, run } = await ingestable();
      expect((await run()).code).toBe(0);
      expect(JSON.parse(await readFile(join(newer, 'report.json'), 'utf8')).analysis.anomalies).toEqual([]);
    });

    it.each(['summary.md', 'report.json', 'analysis/pack.json'])('%s a link to a file: exit 2, nothing is written and the link stays', async (name) => {
      const { newer, run } = await ingestable();
      const outside = await linkOut(newer, name);
      const before = await readFile(join(newer, 'report.json'), 'utf8');
      const r = await run();
      expect(r).toMatchObject({ code: 2, stdout: '' });
      expect(r.stderr).toBe(`error: cannot read ${join(newer, name)}: it is a symbolic link; smokejumper does not read through links in a run folder\n`);
      expect(await readFile(outside.file, 'utf8')).toBe(outside.bytes);
      expect((await lstat(join(newer, name))).isSymbolicLink()).toBe(true);
      expect(await readFile(join(newer, 'report.json'), 'utf8')).toBe(before);
    });

    it('analysis that is a link to a folder holding a pack: the pack is not read', async () => {
      const { cwd, newer } = await ingestable();
      const { folder } = await outsideFolder();
      await rm(join(newer, 'analysis', 'answer.json'));
      const answer = join(folder, 'answer.json');
      await writeFile(answer, JSON.stringify(ANSWER));
      await writeFile(join(folder, 'pack.json'), await readFile(join(newer, 'analysis', 'pack.json'), 'utf8'));
      await rm(join(newer, 'analysis'), { recursive: true });
      await symlink(folder, join(newer, 'analysis'));
      const r = await analyze(cwd, [newer, '--ingest', answer]);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`cannot read ${join(newer, 'analysis', 'pack.json')}: it is not inside the run folder`);
    });

    it('summary.md that is a folder: exit 2 and it stays', async () => {
      const { newer, run } = await ingestable();
      await rm(join(newer, 'summary.md'));
      await mkdir(join(newer, 'summary.md'));
      const r = await run();
      expect(r).toMatchObject({ code: 2, stderr: `error: cannot read ${join(newer, 'summary.md')}: it is not a regular file\n` });
    });

    it.skipIf(process.platform === 'win32')('summary.md that is a named pipe: exit 2 at once, it is never opened', async () => {
      const { newer, run } = await ingestable();
      await rm(join(newer, 'summary.md'));
      execFileSync('mkfifo', [join(newer, 'summary.md')]);
      const r = await run();
      expect(r).toMatchObject({ code: 2, stderr: `error: cannot read ${join(newer, 'summary.md')}: it is not a regular file\n` });
    }, 20_000);

    it('summary.md over 20 MB: exit 2, it is not read', async () => {
      const { newer, run } = await ingestable();
      await truncate(join(newer, 'summary.md'), TWENTY_MB + 1);
      const r = await run();
      expect(r).toMatchObject({ code: 2, stderr: `error: cannot read ${join(newer, 'summary.md')}: it is larger than 20 MB\n` });
      expect((await lstat(join(newer, 'summary.md'))).size).toBe(TWENTY_MB + 1);
    });

    it('summary.md of exactly 20 MB is read (the other side of the limit)', async () => {
      const { newer, run } = await ingestable();
      await truncate(join(newer, 'summary.md'), TWENTY_MB);
      expect((await run()).code).toBe(0);
    });

    it('report.html a link to a file: the file is not written and the run gets a regular report.html', async () => {
      const { newer, run } = await ingestable();
      const outside = await linkOut(newer, 'report.html');
      expect((await run()).code).toBe(0);
      expect(await readFile(outside.file, 'utf8')).toBe(outside.bytes);
      expect((await lstat(join(newer, 'report.html'))).isFile()).toBe(true);
      expect(await readFile(join(newer, 'report.html'), 'utf8')).not.toBe(outside.bytes);
    });
  });

  it('the default compare run skips a sibling whose report.json is a link and takes the older valid run', async () => {
    const { cwd, runsDir, newer } = await twoRuns();
    const middle = '20261213-101000-a1b9';
    const { file } = await outsideFolder();
    await writeFile(file, await readFile(join(newer, 'report.json'), 'utf8'));
    const dir = await writeRun(runsDir, `pr-42/${middle}`, reportOf(middle, [pageOf('/a', 1440)]), {});
    await rm(join(dir, 'report.json'));
    await symlink(file, join(dir, 'report.json'));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`warning: pr-42/${middle}: report.json could not be read\ncompared with ${OLDER_REF} (the previous run of group pr-42)\n`);
    expect((await statsOf(newer)).compare).toMatchObject({ how: 'group', run: { ref: OLDER_REF } });
  });

  it('a screenshot that is a link to a file that does not exist (yet) is not named in the pack', async () => {
    const target = '/nonexistent-smokejumper-target/secret.png';
    const cwd = await makeTempDir('sj-analyze-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = '20261213-100000-a1b1';
    const dir = await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440, { screenshot: 'screenshots/a@1440.png' })]), { 'requests/a@1440.json': [entry()] });
    await mkdir(join(dir, 'screenshots'));
    await symlink(target, join(dir, 'screenshots', 'a@1440.png'));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: /a at 1440: screenshots/a@1440.png: resolves outside the run folder and is left out of the pack\n');
    expect(await readFile(join(dir, 'analysis', 'pack.md'), 'utf8')).not.toContain('a@1440.png');
  });

  it('a screenshot that is a link to a file outside the run is not named in the pack', async () => {
    const cwd = await makeTempDir('sj-analyze-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = '20261213-100000-a1b1';
    const { folder } = await outsideFolder();
    const secret = join(folder, 'precious.txt');
    const dir = await writeRun(runsDir, id, reportOf(id, [pageOf('/a', 1440, { screenshot: 'screenshots/a@1440.png', screenshotFull: 'screenshots/a-full@1440.png' })]), {
      'requests/a@1440.json': [entry()],
      'screenshots/a-full@1440.png': 'png bytes',
    });
    await symlink(secret, join(dir, 'screenshots', 'a@1440.png'));
    const r = await analyze(cwd, []);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('warning: /a at 1440: screenshots/a@1440.png: resolves outside the run folder and is left out of the pack\n');
    const pack = await readFile(join(dir, 'analysis', 'pack.json'), 'utf8');
    const md = await readFile(join(dir, 'analysis', 'pack.md'), 'utf8');
    for (const text of [pack, md]) {
      expect(text).not.toContain('a@1440.png');
      // positive control: the screenshot that is a file of the run is named
      expect(text).toContain('a-full@1440.png');
    }
  });
});

describe('analyze --print records what the code counted (D318)', () => {
  const NOW = new Date('2026-12-19T10:00:00.000Z');
  const readReportOf = async (dir: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Record<string, unknown>;
  const fakeNow = () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it('records the number of page passes, the flags and what was flagged in report.json, and changes nothing else in it', async () => {
    const { cwd, newer } = await twoRuns();
    const before = await readReportOf(newer);
    const junit = await readFile(join(newer, 'junit.xml'), 'utf8');
    fakeNow();
    const r = await analyze(cwd, ['--print']);
    expect(r).toMatchObject({ code: 0, stdout: `${join(newer, 'analysis', 'stats.json')}\n` });
    const stats = await statsOf(newer);
    // the run has two page passes (/a and /b at 1440) and one flag (GET /api/extra is new)
    expect(stats.flags).toHaveLength(1);
    const { analysisStats, ...rest } = await readReportOf(newer);
    expect(analysisStats).toEqual({
      computedAt: NOW.toISOString(),
      passes: 2,
      flags: stats.flags.length,
      items: [{ id: 'F1', kind: 'endpoint-new', route: '/a', viewport: 1440, endpoint: 'GET /api/extra', message: 'GET /api/extra is requested now. The earlier run did not request it.' }],
      comparedWith: OLDER_REF,
    });
    expect(rest).toEqual(before);
    expect(await readFile(join(newer, 'junit.xml'), 'utf8')).toBe(junit);
  });

  it('renders report.html again', async () => {
    const { cwd, newer } = await twoRuns();
    expect(await readFile(join(newer, 'report.html'), 'utf8')).toBe('<html></html>');
    await analyze(cwd, ['--print']);
    expect(await readFile(join(newer, 'report.html'), 'utf8')).toContain('<!doctype html>');
  });

  it('the page it renders says what changed since the previous run, and the first run of a group says there is none (D337)', async () => {
    const { cwd, newer, older } = await twoRuns();
    await analyze(cwd, ['--print']);
    const html = await readFile(join(newer, 'report.html'), 'utf8');
    expect(html).toContain('data-part="perf-previous"');
    expect(html).toContain(`Compared with run ${OLDER_REF}, the previous run of this group`);
    await analyze(cwd, [OLDER_REF, '--print']);
    const first = await readFile(join(older, 'report.html'), 'utf8');
    expect(first).toContain('data-part="perf-previous-none"');
    expect(first).not.toContain('data-part="perf-previous"');
  });

  it('on a run with nothing odd records 0 flags', async () => {
    const { cwd, older } = await twoRuns();
    const r = await analyze(cwd, [OLDER_REF, '--print']);
    expect(r.stderr).toContain('no flagged items');
    expect(await readReportOf(older)).toMatchObject({ analysisStats: { passes: 2, flags: 0 } });
  });

  it('twice with the same clock writes the same report.json', async () => {
    const { cwd, newer } = await twoRuns();
    fakeNow();
    await analyze(cwd, ['--print']);
    const first = await readFile(join(newer, 'report.json'));
    await analyze(cwd, ['--print']);
    expect((await readFile(join(newer, 'report.json'))).equals(first)).toBe(true);
  });

  it('without --print the report is not touched', async () => {
    const { cwd, newer } = await twoRuns();
    const before = await readFile(join(newer, 'report.json'));
    await analyze(cwd, []);
    expect((await readFile(join(newer, 'report.json'))).equals(before)).toBe(true);
  });

  it('a later --ingest keeps analysisStats', async () => {
    const { cwd, newer } = await twoRuns();
    await analyze(cwd, []);
    await analyze(cwd, ['--print']);
    const answer = join(newer, 'analysis', 'answer.json');
    const anomaly = {
      route: '/a',
      viewport: 1440,
      kind: 'n-plus-one',
      severity: 'medium',
      confidence: 'high',
      title: 'One request per plan',
      evidence: 'GET /api/extra is called once for each plan card.',
      cause: 'Each card asks for its own plan.',
      suggestion: 'Fetch the plans in one call.',
      cites: ['F1', 'requests/a@1440.json'],
    };
    await writeFile(answer, JSON.stringify({ reviewer: { model: 'm' }, anomalies: [anomaly] }));
    expect((await analyze(cwd, [newer, '--ingest', answer])).code).toBe(0);
    expect(await readReportOf(newer)).toMatchObject({
      analysisStats: { passes: 2, flags: 1, items: [{ id: 'F1', kind: 'endpoint-new' }], comparedWith: OLDER_REF },
      analysis: { anomalies: [{ title: anomaly.title, evidence: `${anomaly.evidence} Why: ${anomaly.cause}` }] },
    });
    // the page drawn again still lists what the scan flagged
    expect(await readFile(join(newer, 'report.html'), 'utf8')).toContain('data-part="scan-item" data-kind="endpoint-new"');
  });
});
