import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import path, { join, resolve } from 'node:path';
import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { parseRunRef, resolveRunRef, scanRuns } from '../src/commands/run-ref';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

const FILE = 'report.json';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** A run directory under `base` that holds the files a command reads. */
async function makeRun(base: string, rel: string, files: string[] = ['report.json', 'report.html']): Promise<void> {
  await mkdir(join(base, rel), { recursive: true });
  for (const file of files) await writeFile(join(base, rel, file), file === 'report.json' ? '{}' : '<html></html>');
}

/** The runs folder of the spec's example: unnamed runs, a group with a latest.txt, a group without one, a stray folder. */
async function runsFixture(): Promise<{ cwd: string; runsDir: string }> {
  const cwd = await makeTempDir('sj-runref-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  for (const rel of ['20261211-080000-0001', '20261212-090000-0002', 'pr-42/20261213-100000-a1b1', 'pr-42/20261213-101500-a1b2', 'nightly/20261210-070000-0003']) {
    await makeRun(runsDir, rel);
  }
  await mkdir(join(runsDir, 'notes'), { recursive: true });
  await writeFile(join(runsDir, 'notes', 'readme.txt'), 'not a run');
  await writeFile(join(runsDir, 'latest.txt'), 'pr-42/20261213-101500-a1b2\n');
  await writeFile(join(runsDir, 'pr-42', 'latest.txt'), '20261213-101500-a1b2\n');
  return { cwd, runsDir };
}

const FIVE_RECENT = [
  'pr-42/20261213-101500-a1b2',
  'pr-42/20261213-100000-a1b1',
  '20261212-090000-0002',
  '20261211-080000-0001',
  'nightly/20261210-070000-0003',
];

describe('parseRunRef', () => {
  it.each([
    [undefined, { kind: 'latest' }],
    ['latest', { kind: 'latest' }],
    ['20261213-101500-a1b2', { kind: 'id', id: '20261213-101500-a1b2' }],
    ['20261219-221500-dev-mbp-a1b2', { kind: 'id', id: '20261219-221500-dev-mbp-a1b2' }],
    ['pr-42/20261219-221500-dev-mbp-a1b2', { kind: 'group-run', name: 'pr-42', id: '20261219-221500-dev-mbp-a1b2' }],
    ['pr-42', { kind: 'group', name: 'pr-42' }],
    ['pr-42/20261213-101500-a1b2', { kind: 'group-run', name: 'pr-42', id: '20261213-101500-a1b2' }],
    ['./pr-42/20261213-101500-a1b2', { kind: 'dir', path: './pr-42/20261213-101500-a1b2' }],
    ['pr-42/', { kind: 'dir', path: 'pr-42/' }],
    ['pr-42/../20261211-080000-0001', { kind: 'dir', path: 'pr-42/../20261211-080000-0001' }],
    ['latest/20261213-101500-a1b2', { kind: 'dir', path: 'latest/20261213-101500-a1b2' }],
    ['..', { kind: 'dir', path: '..' }],
    ['/abs/run', { kind: 'dir', path: '/abs/run' }],
    ['', { kind: 'unknown' }],
    ['Nope', { kind: 'unknown' }],
    ['run é', { kind: 'unknown' }],
    ['latest.txt', { kind: 'unknown' }],
  ])('%j is %j', (ref, expected) => {
    expect(parseRunRef(ref)).toEqual(expected);
  });

  prop.prop([fc.oneof(fc.string(), fc.stringMatching(/^[a-z0-9.\/_-]{1,40}$/))])(
    'a looked-up reference never names a path outside the runs directory',
    (s) => {
      const ref = parseRunRef(s);
      if (ref.kind !== 'id' && ref.kind !== 'group' && ref.kind !== 'group-run') return;
      expect(path.posix.relative('/runs', path.posix.join('/runs', s))).toBe(s);
      expect(s).not.toContain('\\');
      expect(/[\u0000-\u001f]/.test(s)).toBe(false);
    },
  );
});

describe('scanRuns', () => {
  it('lists real runs newest first and skips stray folders', async () => {
    const { runsDir } = await runsFixture();
    expect((await scanRuns(runsDir)).map((r) => r.ref)).toEqual(FIVE_RECENT);
  });

  it('lists a run with its id, name, reference and lexical directory', async () => {
    const { runsDir } = await runsFixture();
    const runs = await scanRuns(runsDir);
    expect(runs[0]).toEqual({ id: '20261213-101500-a1b2', name: 'pr-42', ref: 'pr-42/20261213-101500-a1b2', dir: join(runsDir, 'pr-42', '20261213-101500-a1b2') });
    expect(runs[2]).toEqual({ id: '20261212-090000-0002', name: null, ref: '20261212-090000-0002', dir: join(runsDir, '20261212-090000-0002') });
  });

  it('puts an unnamed run before a named one of the same id, then orders names ascending', async () => {
    const { runsDir } = await runsFixture();
    for (const rel of ['20261213-100000-a1b1', 'nightly/20261213-100000-a1b1', 'a-group/20261213-100000-a1b1']) await makeRun(runsDir, rel);
    const refs = (await scanRuns(runsDir)).map((r) => r.ref).filter((r) => r.endsWith('20261213-100000-a1b1'));
    expect(refs).toEqual(['20261213-100000-a1b1', 'a-group/20261213-100000-a1b1', 'nightly/20261213-100000-a1b1', 'pr-42/20261213-100000-a1b1']);
  });

  it('with a file, lists only the runs whose directory holds it', async () => {
    const { runsDir } = await runsFixture();
    await rm(join(runsDir, '20261211-080000-0001', 'report.html'));
    expect((await scanRuns(runsDir, 'report.html')).map((r) => r.ref)).toEqual(['pr-42/20261213-101500-a1b2', 'pr-42/20261213-100000-a1b1', '20261212-090000-0002', 'nightly/20261210-070000-0003']);
    expect((await scanRuns(runsDir, 'report.json')).map((r) => r.ref)).toEqual(FIVE_RECENT);
  });

  it('gives no runs for a folder that is not there', async () => {
    const cwd = await makeTempDir('sj-runref-');
    expect(await scanRuns(join(cwd, 'missing'))).toEqual([]);
  });

  it('lists a run whose id carries a computer name, in a group and without one, ordered by time (D339)', async () => {
    const cwd = await makeTempDir('sj-runref-');
    const runsDir = join(cwd, 'runs');
    for (const rel of ['20261219-221500-ffff', '20261219-221501-dev-mbp-0000', 'pr-42/20261219-221502-dev-mbp-0001']) await makeRun(runsDir, rel);
    expect((await scanRuns(runsDir)).map((r) => r.ref)).toEqual(['pr-42/20261219-221502-dev-mbp-0001', '20261219-221501-dev-mbp-0000', '20261219-221500-ffff']);
  });

  it('a group folder of 0.2 named 20261219-221500-nightly-a1b2 reads as a run, and its runs are still read by their full path', async () => {
    const cwd = await makeTempDir('sj-runref-');
    const runsDir = join(cwd, 'runs');
    const group = '20261219-221500-nightly-a1b2';
    await makeRun(runsDir, `${group}/20261213-101500-a1b2`);
    // listed as a run of its own (it holds no report, so it only shows when no file is asked for) and not as a group
    expect((await scanRuns(runsDir)).map((r) => r.ref)).toEqual([group]);
    expect((await scanRuns(runsDir, FILE)).map((r) => r.ref)).toEqual([]);
    // the run inside it is reached by its full path
    const byPath = await resolveRunRef({ runsDir, cwd, ref: join(runsDir, group, '20261213-101500-a1b2'), file: FILE });
    expect(byPath).toMatchObject({ ok: true, dir: join(runsDir, group, '20261213-101500-a1b2') });
  });
});

describe('resolveRunRef finds a run inside runsDir', () => {
  it.each([
    [undefined, 'pr-42/20261213-101500-a1b2'],
    ['latest', 'pr-42/20261213-101500-a1b2'],
    ['20261211-080000-0001', '20261211-080000-0001'],
    ['20261213-100000-a1b1', 'pr-42/20261213-100000-a1b1'], // a bare id that only a group holds
    ['pr-42', 'pr-42/20261213-101500-a1b2'],
    ['pr-42/20261213-100000-a1b1', 'pr-42/20261213-100000-a1b1'],
    ['nightly', 'nightly/20261210-070000-0003'], // no group latest.txt: the newest
  ])('%j is %s', async (ref, expectedRef) => {
    const { cwd, runsDir } = await runsFixture();
    const [name, id] = expectedRef.includes('/') ? expectedRef.split('/') : [null, expectedRef];
    expect(await resolveRunRef({ runsDir, cwd, ref, file: 'report.json' })).toEqual({ ok: true, runsDir, dir: join(runsDir, expectedRef), id, name, ref: expectedRef });
  });
});

describe('resolveRunRef refuses what it cannot find', () => {
  it('an unknown group lists the 5 most recent runs', async () => {
    const { cwd, runsDir } = await runsFixture();
    expect(await resolveRunRef({ runsDir, cwd, ref: 'nope', file: FILE })).toEqual({
      ok: false,
      message: `unknown run "nope" in ${runsDir}. Most recent runs: ${FIVE_RECENT.join(', ')}`,
    });
  });

  it('a bare id that no folder holds is unknown', async () => {
    const { cwd, runsDir } = await runsFixture();
    const r = await resolveRunRef({ runsDir, cwd, ref: '20990101-000000-dead', file: FILE });
    expect(r).toEqual({ ok: false, message: `unknown run "20990101-000000-dead" in ${runsDir}. Most recent runs: ${FIVE_RECENT.join(', ')}` });
  });

  it('an unknown run of a known group is unknown', async () => {
    const { cwd, runsDir } = await runsFixture();
    const r = await resolveRunRef({ runsDir, cwd, ref: 'pr-42/20990101-000000-dead', file: FILE });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/^unknown run "pr-42\/20990101-000000-dead" in /);
  });

  it.each([
    ['Nope', 'unknown run "Nope"'],
    ['a\nb', 'unknown run "a b"'],
  ])('a word that is no reference form (%j) is unknown, with control characters made plain', async (ref, start) => {
    const { cwd, runsDir } = await runsFixture();
    const r = await resolveRunRef({ runsDir, cwd, ref, file: FILE });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message.startsWith(start)).toBe(true);
    expect(!r.ok && r.message.includes('\n')).toBe(false);
  });

  it('a run without the file a command needs says which file is missing', async () => {
    const { cwd, runsDir } = await runsFixture();
    await rm(join(runsDir, '20261211-080000-0001', 'report.html'));
    expect(await resolveRunRef({ runsDir, cwd, ref: '20261211-080000-0001', file: 'report.html' })).toEqual({
      ok: false,
      message:
        'run "20261211-080000-0001" has no report.html. Most recent runs: pr-42/20261213-101500-a1b2, pr-42/20261213-100000-a1b1, 20261212-090000-0002, nightly/20261210-070000-0003',
    });
    const control = await resolveRunRef({ runsDir, cwd, ref: '20261211-080000-0001', file: 'report.json' });
    expect(control).toMatchObject({ ok: true, dir: join(runsDir, '20261211-080000-0001') });
  });

  it.each(['pr-42', 'latest', undefined])('a group whose latest run has no report says so and lists the runs that have one (%s)', async (ref) => {
    const { cwd, runsDir } = await runsFixture();
    await mkdir(join(runsDir, 'pr-42', '20261213-110000-a1b3', 'plan'), { recursive: true });
    await writeFile(join(runsDir, 'pr-42', '20261213-110000-a1b3', 'plan', 'pack.json'), '{}');
    await writeFile(join(runsDir, 'pr-42', 'latest.txt'), '20261213-110000-a1b3\n');
    await writeFile(join(runsDir, 'latest.txt'), 'pr-42/20261213-110000-a1b3\n');
    expect(await resolveRunRef({ runsDir, cwd, ref, file: FILE })).toEqual({
      ok: false,
      message: `run "pr-42/20261213-110000-a1b3" has no report.json. Most recent runs: ${FIVE_RECENT.join(', ')}`,
    });
  });

  it('no runs at all says so', async () => {
    const cwd = await makeTempDir('sj-runref-');
    const runsDir = join(cwd, '.smokejumper', 'runs');
    expect(await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE })).toEqual({
      ok: false,
      message: `no runs found in ${runsDir}. Run smokejumper crawl or run first.`,
    });
  });

  it('the same id in two groups is an error that names both', async () => {
    const { cwd, runsDir } = await runsFixture();
    await makeRun(runsDir, 'nightly/20261213-100000-a1b1');
    expect(await resolveRunRef({ runsDir, cwd, ref: '20261213-100000-a1b1', file: FILE })).toEqual({
      ok: false,
      message: 'run id "20261213-100000-a1b1" is in more than one group: nightly/20261213-100000-a1b1, pr-42/20261213-100000-a1b1. Name one of them',
    });
  });

  it('a top-level run wins over a group that holds the same id', async () => {
    const { cwd, runsDir } = await runsFixture();
    await makeRun(runsDir, '20261213-100000-a1b1');
    const r = await resolveRunRef({ runsDir, cwd, ref: '20261213-100000-a1b1', file: FILE });
    expect(r).toMatchObject({ ok: true, dir: join(runsDir, '20261213-100000-a1b1'), name: null });
  });
});

describe('resolveRunRef reads latest.txt as input', () => {
  it('latest.txt written by 0.1.0 (a bare id) still resolves', async () => {
    const { cwd, runsDir } = await runsFixture();
    await writeFile(join(runsDir, 'latest.txt'), '20261212-090000-0002\n');
    expect(await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE })).toMatchObject({ ok: true, dir: join(runsDir, '20261212-090000-0002') });
  });

  it('latest.txt with CRLF resolves', async () => {
    const { cwd, runsDir } = await runsFixture();
    await writeFile(join(runsDir, 'latest.txt'), 'pr-42/20261213-101500-a1b2\r\n');
    expect(await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE })).toMatchObject({ ok: true, dir: join(runsDir, 'pr-42', '20261213-101500-a1b2') });
  });

  it('a missing latest.txt falls back to the newest run', async () => {
    const { cwd, runsDir } = await runsFixture();
    await rm(join(runsDir, 'latest.txt'));
    expect(await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE })).toMatchObject({ ok: true, ref: 'pr-42/20261213-101500-a1b2' });
  });

  it('latest.txt that names a missing run is unknown', async () => {
    const { cwd, runsDir } = await runsFixture();
    await writeFile(join(runsDir, 'latest.txt'), '20990101-000000-dead\n');
    expect(await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE })).toEqual({
      ok: false,
      message: `unknown run "20990101-000000-dead" in ${runsDir}. Most recent runs: ${FIVE_RECENT.join(', ')}`,
    });
  });

  it('latest.txt never leads out of runsDir', async () => {
    const { cwd, runsDir } = await runsFixture();
    await makeRun(cwd, 'outside/20261213-101500-a1b2');
    const own = 'pr-42/20261213-101500-a1b2\n';
    for (const content of ['../../outside/20261213-101500-a1b2', join(cwd, 'outside', '20261213-101500-a1b2'), 'pr-42/../20261211-080000-0001', 'pr-42\\20261213-101500-a1b2']) {
      await writeFile(join(runsDir, 'latest.txt'), `${content}\n`);
      const r = await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.message.startsWith(`${join(runsDir, 'latest.txt')} does not name a run (expected <id> or <name>/<id>)`)).toBe(true);
    }
    await writeFile(join(runsDir, 'latest.txt'), own); // positive control: the same call with a good file works
    expect(await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE })).toMatchObject({ ok: true });
  });

  it('a latest.txt that is a link is not read, even when it points at a file that names a real run (S17)', async () => {
    const { cwd, runsDir } = await runsFixture();
    await writeFile(join(cwd, 'pointer.txt'), '20261212-090000-0002\n');
    await rm(join(runsDir, 'latest.txt'));
    await symlink(join(cwd, 'pointer.txt'), join(runsDir, 'latest.txt'));
    const r = await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message.startsWith(`${join(runsDir, 'latest.txt')} does not name a run`)).toBe(true);
  });

  it('a latest.txt over the size limit is not read, even when its first line names a real run (S17)', async () => {
    const { cwd, runsDir } = await runsFixture();
    await writeFile(join(runsDir, 'latest.txt'), `20261212-090000-0002\n${' '.repeat(64 * 1024)}`);
    const r = await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message.startsWith(`${join(runsDir, 'latest.txt')} does not name a run`)).toBe(true);
  });

  it('a group latest.txt never leads out of the group', async () => {
    const { cwd, runsDir } = await runsFixture();
    await writeFile(join(runsDir, 'pr-42', 'latest.txt'), '../20261211-080000-0001\n');
    const r = await resolveRunRef({ runsDir, cwd, ref: 'pr-42', file: FILE });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message.startsWith(`${join(runsDir, 'pr-42', 'latest.txt')} does not name a run`)).toBe(true);
  });
});

describe('resolveRunRef and symbolic links', () => {
  it('a symbolic link out of runsDir is not listed and is refused when named', async () => {
    const { cwd, runsDir } = await runsFixture();
    await makeRun(cwd, 'outside/evil/20261213-120000-eeee');
    await symlink(join(cwd, 'outside', 'evil'), join(runsDir, 'evil'), 'dir');
    await symlink(join(cwd, 'outside', 'evil', '20261213-120000-eeee'), join(runsDir, '20261213-120000-eeee'), 'dir');
    expect((await scanRuns(runsDir)).map((r) => r.ref)).toEqual(FIVE_RECENT);
    for (const ref of ['evil', 'evil/20261213-120000-eeee', '20261213-120000-eeee']) {
      expect(await resolveRunRef({ runsDir, cwd, ref, file: FILE })).toEqual({
        ok: false,
        message: `run "${ref}" leads outside the runs directory ${runsDir} (a symbolic link); it was not read`,
      });
    }
    expect(await resolveRunRef({ runsDir, cwd, ref: 'pr-42', file: FILE })).toMatchObject({ ok: true }); // positive control
  });

  it('a symbolic link that a latest.txt names is refused too', async () => {
    const { cwd, runsDir } = await runsFixture();
    await makeRun(cwd, 'outside/20261213-120000-eeee');
    await symlink(join(cwd, 'outside', '20261213-120000-eeee'), join(runsDir, '20261213-120000-eeee'), 'dir');
    await writeFile(join(runsDir, 'latest.txt'), '20261213-120000-eeee\n');
    expect(await resolveRunRef({ runsDir, cwd, ref: undefined, file: FILE })).toEqual({
      ok: false,
      message: `run "20261213-120000-eeee" leads outside the runs directory ${runsDir} (a symbolic link); it was not read`,
    });
  });

  it('a group that is a symbolic link is refused before its latest.txt is read', async () => {
    const { cwd, runsDir } = await runsFixture();
    await makeRun(cwd, 'outside/evil/20261213-120000-eeee');
    await writeFile(join(cwd, 'outside', 'evil', 'latest.txt'), '20261213-120000-eeee\n');
    await symlink(join(cwd, 'outside', 'evil'), join(runsDir, 'evil'), 'dir');
    const r = await resolveRunRef({ runsDir, cwd, ref: 'evil', file: FILE });
    expect(r).toEqual({ ok: false, message: `run "evil" leads outside the runs directory ${runsDir} (a symbolic link); it was not read` });
  });

  it('a runsDir that is itself reached through a symbolic link works', async () => {
    const { cwd, runsDir } = await runsFixture();
    const link = join(cwd, 'runs-link');
    await symlink(runsDir, link, 'dir');
    const r = await resolveRunRef({ runsDir: link, cwd, ref: 'pr-42', file: FILE });
    expect(r).toMatchObject({ ok: true, dir: join(link, 'pr-42', '20261213-101500-a1b2') });
  });
});

describe('resolveRunRef reads a typed directory where it is', () => {
  it('<name>/<id> is looked up in runsDir, not in the working directory', async () => {
    const { cwd, runsDir } = await runsFixture();
    await makeRun(cwd, 'pr-42/20261213-100000-a1b1');
    const looked = await resolveRunRef({ runsDir, cwd, ref: 'pr-42/20261213-100000-a1b1', file: FILE });
    expect(looked).toMatchObject({ ok: true, dir: join(runsDir, 'pr-42/20261213-100000-a1b1') });
    const typed = await resolveRunRef({ runsDir, cwd, ref: './pr-42/20261213-100000-a1b1', file: FILE });
    expect(typed).toEqual({ ok: true, runsDir, dir: join(cwd, 'pr-42/20261213-100000-a1b1'), id: null, name: null, ref: null });
  });

  it('a typed run directory inside runsDir carries its id and name', async () => {
    const { cwd, runsDir } = await runsFixture();
    const grouped = await resolveRunRef({ runsDir, cwd, ref: join(runsDir, 'pr-42/20261213-100000-a1b1'), file: FILE });
    expect(grouped).toMatchObject({ ok: true, id: '20261213-100000-a1b1', name: 'pr-42', ref: 'pr-42/20261213-100000-a1b1' });
    const plain = await resolveRunRef({ runsDir, cwd, ref: './.smokejumper/runs/20261211-080000-0001', file: FILE });
    expect(plain).toMatchObject({ ok: true, id: '20261211-080000-0001', name: null, ref: '20261211-080000-0001' });
  });

  // Q1
  it('a typed directory outside runsDir is used where it is (D233)', async () => {
    const { cwd, runsDir } = await runsFixture();
    await makeRun(cwd, 'artifact');
    const expected = { ok: true, runsDir, dir: join(cwd, 'artifact'), id: null, name: null, ref: null };
    expect(await resolveRunRef({ runsDir, cwd, ref: join(cwd, 'artifact'), file: FILE })).toEqual(expected);
    expect(await resolveRunRef({ runsDir, cwd, ref: './artifact', file: FILE })).toEqual(expected);
  });

  // Q1
  it('a typed directory without the file says which file is missing', async () => {
    const { cwd, runsDir } = await runsFixture();
    await mkdir(join(cwd, 'empty'));
    expect(await resolveRunRef({ runsDir, cwd, ref: join(cwd, 'empty'), file: FILE })).toEqual({ ok: false, message: `no report.json in ${join(cwd, 'empty')}` });
    expect(await resolveRunRef({ runsDir, cwd, ref: '../..', file: 'report.html' })).toEqual({ ok: false, message: `no report.html in ${resolve(cwd, '../..')}` });
  });
});

describe('report and review take the same reference', () => {
  async function run(cwd: string, args: string[]) {
    const f = fakeIo(cwd);
    const code = await runCli(args, f.io);
    return { code, stdout: f.stdout(), stderr: f.stderr() };
  }

  it('report <name> --print prints the report of the newest run of the group', async () => {
    const { cwd, runsDir } = await runsFixture();
    expect(await run(cwd, ['report', 'pr-42', '--print'])).toEqual({ code: 0, stdout: `${join(runsDir, 'pr-42', '20261213-101500-a1b2', 'report.html')}\n`, stderr: '' });
  });

  it('report <name>/<id> --print prints that run', async () => {
    const { cwd, runsDir } = await runsFixture();
    expect(await run(cwd, ['report', 'nightly/20261210-070000-0003', '--print'])).toEqual({
      code: 0,
      stdout: `${join(runsDir, 'nightly', '20261210-070000-0003', 'report.html')}\n`,
      stderr: '',
    });
  });

  it('report with a word that is no reference exits 2 and says the run is unknown', async () => {
    const { cwd } = await runsFixture();
    const r = await run(cwd, ['report', 'Nope', '--print']);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr.startsWith('error: unknown run "Nope" in ')).toBe(true);
  });

  it('review <name> writes the pack of the newest run of the group', async () => {
    const { cwd, runsDir } = await runsFixture();
    const dir = join(runsDir, 'pr-42', '20261213-101500-a1b2');
    const report = { ...richReport(), run: { ...richReport().run, id: '20261213-101500-a1b2' }, findings: [], pages: [{ route: '/pricing', url: 'http://localhost:3100/pricing', viewport: 375, kind: 'page', status: 200, durationMs: 100, metrics: {}, screenshot: 'screenshots/pricing@375.png' }] };
    await mkdir(join(dir, 'screenshots'), { recursive: true });
    await writeFile(join(dir, 'report.json'), JSON.stringify(report));
    await writeFile(join(dir, 'screenshots', 'pricing@375.png'), TINY_PNG);
    expect(await run(cwd, ['review', 'pr-42'])).toEqual({ code: 0, stdout: `${join(dir, 'review', 'pack.md')}\n`, stderr: expect.stringMatching(/^packed 1 route[^\n]*\n(?:estimate[^\n]*\n)*$/) });
  });

  it('review <name> reads the newest run of the group: a report that is not one is named by its path', async () => {
    const { cwd, runsDir } = await runsFixture(); // every report.json of the fixture is `{}`
    const r = await run(cwd, ['review', 'pr-42']);
    expect(r.code).toBe(2);
    expect(r.stderr.startsWith(`error: ${join(runsDir, 'pr-42', '20261213-101500-a1b2', 'report.json')} does not match the report schema`)).toBe(true);
  });
});
