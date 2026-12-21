import { chmodSync, existsSync, lstatSync, mkdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { checkLogDir, DEFAULT_LOG_KEEP, isLogFileName, logDirFor, normaliseKeep, PRUNE_MIN_AGE_MS, prepareLogDir, pruneLogs } from '../src/log/dir';
import { LOG_HEAD } from '../src/log/events';

const POSIX = process.platform !== 'win32';
const UID = process.getuid?.();
/** a fixed "now" so no test reads a clock */
const NOW = Date.parse('2026-12-19T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const LOG_BODY = `${LOG_HEAD}"t":"2026-12-19T10:00:00.000Z","event":"start"}\n`;
/** run ids in name order: ID[0] is the oldest */
const ID = ['20261219-080000-aaaa', '20261219-081000-bbbb', '20261219-082000-cccc', '20261219-083000-dddd', '20261219-084000-eeee'] as const;

function writeLog(dir: string, id: string, ageMs: number, body: string = LOG_BODY): string {
  const file = join(dir, `${id}.jsonl`);
  writeFileSync(file, body);
  const when = new Date(NOW - ageMs);
  utimesSync(file, when, when);
  return file;
}

describe('logDirFor', () => {
  it.each([
    [{ SMOKEJUMPER_LOG_DIR: '/x/logs', HOME: '/home/u' }, 'linux', { dir: '/x/logs' }],
    [{ HOME: '/home/u' }, 'linux', { dir: join('/home/u', '.smokejumper', 'logs') }],
    [{ SMOKEJUMPER_LOG_DIR: '', HOME: '/home/u' }, 'linux', { dir: join('/home/u', '.smokejumper', 'logs') }],
    [{ USERPROFILE: 'C:\\Users\\u', HOME: '/ignored' }, 'win32', { dir: join('C:\\Users\\u', '.smokejumper', 'logs') }],
    [{ HOME: '/home/u', USERPROFILE: 'C:\\ignored' }, 'darwin', { dir: join('/home/u', '.smokejumper', 'logs') }],
    [{}, 'linux', { dir: null }],
    [{ HOME: '' }, 'linux', { dir: null }],
    [{ HOME: 'relative/home' }, 'linux', { dir: null }],
    [{ SMOKEJUMPER_LOG_DIR: 'logs', HOME: '/home/u' }, 'linux', { dir: null, why: 'SMOKEJUMPER_LOG_DIR must be an absolute path' }],
  ] as const)('logDirFor(%j, %s)', (env, platform, expected) => {
    expect(logDirFor(env, platform)).toEqual(expected);
  });

  it('exports the default keep and the minimum age of a prunable file', () => {
    expect(DEFAULT_LOG_KEEP).toBe(200);
    expect(PRUNE_MIN_AGE_MS).toBe(HOUR);
  });
});

describe('prepareLogDir and checkLogDir', () => {
  it.skipIf(!POSIX)('makes the folder and its parent with mode 0700', async () => {
    const root = await makeTempDir('sj-logdir-');
    const dir = join(root, '.smokejumper', 'logs');
    expect(prepareLogDir(dir, process.platform, UID)).toEqual({ ok: true });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(root, '.smokejumper')).mode & 0o777).toBe(0o700);
  });

  it('accepts a folder that is already there and keeps it', async () => {
    const root = await makeTempDir('sj-logdir-');
    const dir = join(root, 'logs');
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, 'keep.txt'), 'x');
    expect(prepareLogDir(dir, process.platform, UID)).toEqual({ ok: true });
    expect(checkLogDir(dir, process.platform, UID)).toEqual({ ok: true });
    expect(existsSync(join(dir, 'keep.txt'))).toBe(true);
  });

  it.skipIf(!POSIX)('refuses a link to a folder, with the link named', async () => {
    const root = await makeTempDir('sj-logdir-');
    const real = join(root, 'real');
    const link = join(root, 'link');
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, link);
    expect(checkLogDir(link, process.platform, UID)).toEqual({ ok: false, why: `${link} is a link` });
    expect(prepareLogDir(link, process.platform, UID)).toEqual({ ok: false, why: `${link} is a link` });
  });

  it('refuses a regular file', async () => {
    const root = await makeTempDir('sj-logdir-');
    const file = join(root, 'logs');
    writeFileSync(file, 'x');
    expect(checkLogDir(file, process.platform, UID)).toEqual({ ok: false, why: `${file} is not a folder` });
    expect(prepareLogDir(file, process.platform, UID)).toEqual({ ok: false, why: `${file} is not a folder` });
  });

  it.skipIf(!POSIX)('refuses a folder with mode 0777, and one that only the group can write (0770)', async () => {
    const root = await makeTempDir('sj-logdir-');
    for (const mode of [0o777, 0o770, 0o707]) {
      const dir = join(root, `m${mode.toString(8)}`);
      mkdirSync(dir);
      chmodSync(dir, mode);
      expect(checkLogDir(dir, process.platform, UID)).toEqual({ ok: false, why: `${dir} can be written by other users` });
    }
    const readable = join(root, 'm755');
    mkdirSync(readable);
    chmodSync(readable, 0o755);
    expect(checkLogDir(readable, process.platform, UID)).toEqual({ ok: true });
  });

  it.skipIf(!POSIX)('refuses a folder of another user', async () => {
    const root = await makeTempDir('sj-logdir-');
    const dir = join(root, 'logs');
    mkdirSync(dir, { mode: 0o700 });
    expect(checkLogDir(dir, process.platform, (UID as number) + 1)).toEqual({ ok: false, why: `${dir} belongs to another user` });
  });

  it('checkLogDir makes nothing: a folder that is not there is refused with ENOENT and still is not there', async () => {
    const root = await makeTempDir('sj-logdir-');
    const dir = join(root, 'a', 'logs');
    expect(checkLogDir(dir, process.platform, UID)).toEqual({ ok: false, why: 'ENOENT' });
    expect(existsSync(join(root, 'a'))).toBe(false);
  });

  it.skipIf(!POSIX || process.getuid?.() === 0)('reports the error code of a folder that cannot be made, never a message', async () => {
    const root = await makeTempDir('sj-logdir-');
    const parent = join(root, 'ro');
    mkdirSync(parent);
    chmodSync(parent, 0o500);
    expect(prepareLogDir(join(parent, 'logs'), process.platform, UID)).toEqual({ ok: false, why: 'EACCES' });
  });
});

describe('isLogFileName', () => {
  it.each([
    ['20261219-080000-aaaa.jsonl', true],
    ['20261219-221500-dev-macbook-pro-a1b2.jsonl', true],
    ['20261219-221500-Dev-a1b2.jsonl', false],
    ['20261219-080000-aaaa.jsonl.tmp', false],
    ['20261219-080000-aaaa', false],
    ['20261219-080000-AAAA.jsonl', false],
    ['x20261219-080000-aaaa.jsonl', false],
    ['notes.txt', false],
    ['.jsonl', false],
    ['../20261219-080000-aaaa.jsonl', false],
  ])('%s is %s', (name, expected) => {
    expect(isLogFileName(name)).toBe(expected);
  });
});

describe('pruneLogs', () => {
  it('keeps the newest `keep` by name and removes the rest, naming what it removed', async () => {
    const dir = await makeTempDir('sj-prune-');
    for (const id of ID) writeLog(dir, id, 2 * HOUR);
    expect(pruneLogs(dir, 2, NOW)).toEqual([`${ID[0]}.jsonl`, `${ID[1]}.jsonl`, `${ID[2]}.jsonl`]);
    expect(existsSync(join(dir, `${ID[2]}.jsonl`))).toBe(false);
    expect(existsSync(join(dir, `${ID[3]}.jsonl`))).toBe(true);
    expect(existsSync(join(dir, `${ID[4]}.jsonl`))).toBe(true);
  });

  it('orders a log named with a computer name by its time, among logs of the short shape', async () => {
    const dir = await makeTempDir('sj-prune-');
    // the oldest has the long shape: it goes, whatever its shape
    const names = ['20261219-080000-dev-macbook-pro-aaaa', '20261219-081000-bbbb', '20261219-082000-dev-macbook-pro-cccc'];
    for (const id of names) writeLog(dir, id, 2 * HOUR);
    expect(pruneLogs(dir, 2, NOW)).toEqual([`${names[0]}.jsonl`]);
    expect(existsSync(join(dir, `${names[1]}.jsonl`))).toBe(true);
    expect(existsSync(join(dir, `${names[2]}.jsonl`))).toBe(true);
  });

  it('removes nothing when there are no more files than `keep`', async () => {
    const dir = await makeTempDir('sj-prune-');
    for (const id of ID.slice(0, 2)) writeLog(dir, id, 2 * HOUR);
    expect(pruneLogs(dir, 2, NOW)).toEqual([]);
    expect(pruneLogs(dir, 200, NOW)).toEqual([]);
  });

  it('never removes a file written within the last hour',async () => {
    const dir = await makeTempDir('sj-prune-');
    writeLog(dir, ID[0], 10 * 60 * 1000);
    writeLog(dir, ID[1], 10 * 60 * 1000);
    writeLog(dir, ID[2], 2 * HOUR);
    writeLog(dir, ID[3], 2 * HOUR);
    writeLog(dir, ID[4], 2 * HOUR);
    expect(pruneLogs(dir, 2, NOW)).toEqual([`${ID[2]}.jsonl`]);
    expect(existsSync(join(dir, `${ID[0]}.jsonl`))).toBe(true);
    expect(existsSync(join(dir, `${ID[1]}.jsonl`))).toBe(true);
  });

  it('a file exactly an hour old stays, and one a minute older goes', async () => {
    const dir = await makeTempDir('sj-prune-');
    writeLog(dir, ID[0], HOUR);
    writeLog(dir, ID[1], HOUR + 60 * 1000);
    writeLog(dir, ID[2], 2 * HOUR);
    expect(pruneLogs(dir, 1, NOW)).toEqual([`${ID[1]}.jsonl`]);
    expect(existsSync(join(dir, `${ID[0]}.jsonl`))).toBe(true);
  });

  it('never removes a file it did not write: a note, a link, a folder, a file that starts with other bytes', async () => {
    const dir = await makeTempDir('sj-prune-');
    const outside = await makeTempDir('sj-prune-out-');
    const victim = join(outside, 'victim.jsonl');
    writeFileSync(victim, LOG_BODY);
    // every one of these sorts before the real log, so each is beyond `keep` and old enough
    const note = join(dir, 'notes.txt');
    writeFileSync(note, LOG_BODY);
    const link = join(dir, '20261219-070000-aaaa.jsonl');
    if (POSIX) symlinkSync(victim, link);
    const folder = join(dir, '20261219-070100-bbbb.jsonl');
    mkdirSync(folder);
    const foreign = writeLog(dir, '20261219-070200-cccc', 2 * HOUR, '{"log":"another-tool","v":1,"t":"2026-12-19T10:00:00.000Z"}\n');
    const real = writeLog(dir, ID[0], 2 * HOUR);
    const when = new Date(NOW - 2 * HOUR);
    utimesSync(note, when, when);
    utimesSync(folder, when, when);
    writeLog(dir, ID[4], 2 * HOUR);
    expect(pruneLogs(dir, 1, NOW)).toEqual([`${ID[0]}.jsonl`]);
    expect(existsSync(real)).toBe(false);
    expect(existsSync(note)).toBe(true);
    expect(existsSync(folder)).toBe(true);
    expect(existsSync(foreign)).toBe(true);
    expect(existsSync(victim)).toBe(true);
    if (POSIX) expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });

  it('removes an old file that is empty or holds only the start of LOG_HEAD (a run that stopped before its first write), and no other file', async () => {
    const dir = await makeTempDir('sj-prune-');
    const empty = writeLog(dir, ID[0], 2 * HOUR, '');
    const partial = writeLog(dir, ID[1], 2 * HOUR, LOG_HEAD.slice(0, 9));
    // not a prefix of LOG_HEAD: another tool's file stays; a file that has the whole head is a log (the earlier tests remove it)
    const foreign = writeLog(dir, ID[2], 2 * HOUR, '{"log":"another-tool"');
    const youngEmpty = writeLog(dir, ID[3], 10 * 60 * 1000, '');
    writeLog(dir, ID[4], 2 * HOUR);
    expect(pruneLogs(dir, 1, NOW)).toEqual([`${ID[0]}.jsonl`, `${ID[1]}.jsonl`]);
    expect(existsSync(empty)).toBe(false);
    expect(existsSync(partial)).toBe(false);
    expect(existsSync(foreign)).toBe(true);
    expect(existsSync(youngEmpty)).toBe(true); // a file made a moment ago may be about to be written
  });

  it('with keep 0 removes nothing, and a folder that is gone does not throw', async () => {
    const dir = await makeTempDir('sj-prune-');
    for (const id of ID) writeLog(dir, id, 2 * HOUR);
    expect(pruneLogs(dir, 0, NOW)).toEqual([]);
    expect(pruneLogs(dir, -1, NOW)).toEqual([]);
    expect(pruneLogs(dir, Number.NaN, NOW)).toEqual([]);
    expect(pruneLogs(join(dir, 'not-there'), 2, NOW)).toEqual([]);
    expect(existsSync(join(dir, `${ID[0]}.jsonl`))).toBe(true);
  });

  it('with a keep under 1 (0.5) removes nothing, the same as 0; keep 1 removes the rest (control)', async () => {
    const dir = await makeTempDir('sj-prune-');
    for (const id of ID) writeLog(dir, id, 2 * HOUR);
    expect(pruneLogs(dir, 0.5, NOW)).toEqual([]);
    expect(existsSync(join(dir, `${ID[0]}.jsonl`))).toBe(true);
    expect(pruneLogs(dir, 1, NOW)).toHaveLength(ID.length - 1);
  });
});

describe('normaliseKeep', () => {
  it.each([
    [0, 0], [0.5, 0], [1, 1], [3.9, 3], [200, 200],
    [-1, DEFAULT_LOG_KEEP], [Number.NaN, DEFAULT_LOG_KEEP], [Number.POSITIVE_INFINITY, DEFAULT_LOG_KEEP], [undefined, DEFAULT_LOG_KEEP],
  ])('%s is %s', (value, expected) => {
    expect(normaliseKeep(value)).toBe(expected);
  });
});
