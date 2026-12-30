import { lutimes, mkdir, readdir, readFile, rename, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { addRun, answer, answered, attach, crawl, finding, FIRST, hasAnswer, onlyEntry, pack, pages, read, reviewOf, SECOND, STORE, storedFiles, THIRD } from './review-reuse-shared';
import { project, review, TINY_PNG } from './review-shared';
import { keepReading, type Reading } from '../src/commands/review-store';
import { makeTempDir } from '../../../test/helpers/tmp';

// The folder of stored picture answers: what may go in, what may come out, and what is deleted (plan 0.8, part 9).

const DAY_MS = 86_400_000;
const ago = (days: number): Date => new Date(Date.now() - days * DAY_MS);
const isThere = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

describe('what an ingest keeps', () => {
  it('is the answer as it was written, with its run and the time, beside the runs', async () => {
    const p = await answered();
    const { json, key } = await onlyEntry(p.runsDir);
    expect(json).toMatchObject({ version: 1, key });
    expect(json.readings).toEqual([{ run: FIRST, readAt: expect.any(String), files: expect.arrayContaining(['screenshots/pricing@375.png', 'snapshots/about@1440.yml']), shown: expect.stringMatching(/^[0-9a-f]{64}$/), answer: answer('model-a') }]);
  });

  it('is nothing with --check', async () => {
    const p = await project(crawl(FIRST), FIRST);
    await pack(p.cwd, p.dir);
    expect(await attach(p.cwd, p.dir, answer('model-a'), ['--check'])).toMatchObject({ code: 0 });
    expect(await storedFiles(p.runsDir)).toEqual([]);
  });

  it('is nothing when the answer is refused', async () => {
    const p = await project(crawl(FIRST), FIRST);
    await pack(p.cwd, p.dir);
    expect(await attach(p.cwd, p.dir, answer('model-a', { findings: [finding({ loss: undefined })] }))).toMatchObject({ code: 2 });
    expect(await storedFiles(p.runsDir)).toEqual([]);
  });

  it('is masked, and holds no folder of this machine and no address', async () => {
    const p = await project(crawl(FIRST), FIRST);
    await pack(p.cwd, p.dir);
    const said = finding({ url: 'http://localhost:3100/pricing', detail: 'The link shows /reset?token=abcdef1234567890 to all.', evidence: join(p.dir, 'screenshots', 'pricing@375.png') });
    expect(await attach(p.cwd, p.dir, answer('model-a', { findings: [said] }))).toMatchObject({ code: 0 });
    const { file, json } = await onlyEntry(p.runsDir);
    const text = await readFile(file, 'utf8');
    expect(text).not.toContain('abcdef1234567890');
    expect(text).not.toContain(p.cwd);
    expect(text).not.toContain('localhost');
    expect(json.readings[0]?.answer.findings[0].evidence).toBe('screenshots/pricing@375.png');
  });

  it('is not an answer that also says something of the run, and the ingest says so', async () => {
    const p = await project(crawl(FIRST), FIRST);
    await pack(p.cwd, p.dir);
    const done = await attach(p.cwd, p.dir, answer('model-a', { appVersion: '1.2.3' }));
    expect(done).toMatchObject({ code: 0 });
    expect(done.stderr).toContain('the answer visual-answer-1.json is attached, and not kept for a later run:');
    expect(await storedFiles(p.runsDir)).toEqual([]);
  });

  it('is not a file of another folder that has the name of an answer', async () => {
    const p = await project(crawl(FIRST), FIRST);
    await pack(p.cwd, p.dir);
    const elsewhere = join(p.cwd, 'visual-answer-1.json');
    await writeFile(elsewhere, JSON.stringify(answer('model-a')));
    expect(await review(p.cwd, [p.dir, '--ingest', elsewhere])).toMatchObject({ code: 0 });
    expect(await storedFiles(p.runsDir)).toEqual([]);
  });

  it('is not an answer that came from the store, which would never grow old', async () => {
    const p = await answered();
    const before = (await onlyEntry(p.runsDir)).json;
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    expect(await review(p.cwd, [dir, '--ingest', join(dir, 'review', 'visual-answer-1.json')])).toMatchObject({ code: 0 });
    expect((await onlyEntry(p.runsDir)).json).toEqual(before);
  });

  it('does not stop the ingest when it cannot be written', async () => {
    const p = await project(crawl(FIRST), FIRST);
    await pack(p.cwd, p.dir);
    await writeFile(join(p.runsDir, STORE), 'a file of the user');
    const done = await attach(p.cwd, p.dir, answer('model-a'));
    expect(done).toMatchObject({ code: 0 });
    expect(done.stderr).toContain('is not a folder; smokejumper cannot write its files there');
    expect(await reviewOf(p.dir)).toBeDefined();
  });
});

describe('a run that was signed in, or does not say', () => {
  const runs: Array<[string, Partial<Report['run']>]> = [
    ['signedIn', { signedIn: true }],
    ['httpAccess', { httpAccess: true }],
    ['crawlAuth', { crawlAuth: 'member' }],
    ['a skipped sign-out', { safety: { skippedPaths: ['/logout'], more: 0 } }],
    ['no word on it', { signedIn: undefined }],
  ];
  it.each(runs)('keeps no answer: %s', async (_name, run) => {
    const p = await project(crawl(FIRST, {}, run), FIRST);
    await pack(p.cwd, p.dir);
    // a pack.json that names a key all the same is not believed
    const file = join(p.dir, 'review', 'pack.json');
    const json = JSON.parse(await readFile(file, 'utf8')) as { visualJobs: object[] };
    expect(json.visualJobs[0]).not.toHaveProperty('key');
    await writeFile(file, JSON.stringify({ ...json, visualJobs: [{ ...json.visualJobs[0], key: 'a'.repeat(64), files: ['screenshots/pricing@375.png'] }] }));
    expect(await attach(p.cwd, p.dir, answer('model-a'))).toMatchObject({ code: 0 });
    expect(await storedFiles(p.runsDir)).toEqual([]);
  });

  it.each(runs)('uses no answer: %s', async (_name, run) => {
    const p = await answered();
    const dir = await addRun(p.runsDir, crawl(SECOND, {}, run));
    await pack(p.cwd, dir);
    expect(await hasAnswer(dir)).toBe(false);
  });
});

it('a run folder outside the runs directory neither fills nor uses the store', async () => {
  const p = await answered();
  const outside = await addRun(await makeTempDir('sj-elsewhere-'), crawl(SECOND));
  await pack(p.cwd, outside);
  expect(await hasAnswer(outside)).toBe(false);
  await symlink(outside, join(p.runsDir, SECOND));
  await pack(p.cwd, join(p.runsDir, SECOND));
  expect(await hasAnswer(outside)).toBe(false);
});

describe('an entry that is not what an ingest wrote is ignored with a warning', () => {
  type Entry = Awaited<ReturnType<typeof onlyEntry>>;
  const broken: Array<[string, (entry: Entry) => unknown, string]> = [
    ['no JSON', () => '{"readings": [', 'it is not valid JSON'],
    ['an unknown key', ({ json }) => ({ ...json, more: 1 }), 'it is not in the shape the ingest writes'],
    ['another version', ({ json }) => ({ ...json, version: 2 }), 'it is not in the shape the ingest writes'],
    ['the key of another job', ({ json }) => ({ ...json, key: 'b'.repeat(64) }), 'it is of another job'],
    ['a file outside the run', ({ json }) => ({ ...json, readings: [{ ...json.readings[0], files: ['../../secret.png'] }] }), 'it is not in the shape the ingest writes'],
    ['a finding with no loss', ({ json }) => ({ ...json, readings: [{ ...json.readings[0], answer: answer('model-a', { findings: [finding({ loss: undefined })] }) }] }), 'findings[0].loss'],
    ['a finding of a page the job does not show', ({ json }) => ({ ...json, readings: [{ ...json.readings[0], answer: answer('model-a', { findings: [finding({ route: '/admin' })] }) }] }), '"/admin" is not a route of this run'],
    ['an address', ({ json }) => ({ ...json, readings: [{ ...json.readings[0], answer: answer('model-a', { findings: [finding({ url: 'http://elsewhere.test/' })] }) }] }), 'findings[0].url'],
  ];
  it.each(broken)('%s', async (_name, change, why) => {
    const p = await answered();
    const entry = await onlyEntry(p.runsDir);
    await entry.put(change(entry));
    const dir = await addRun(p.runsDir, crawl(SECOND));
    const { stderr } = await pack(p.cwd, dir);
    expect(stderr).toContain(`warning: the stored answer ${entry.key}.json is not used: `);
    expect(stderr).toContain(why);
    expect(await hasAnswer(dir)).toBe(false);
    expect(await read(dir, 'visual-1.md')).toContain('answer all ten questions');
  });

  it('and the next reading takes its place', async () => {
    const p = await answered();
    await (await onlyEntry(p.runsDir)).put('nothing');
    // with the run of the broken entry gone nothing is known, so the job is the same one
    await rm(p.dir, { recursive: true });
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    expect(await attach(p.cwd, dir, answer('model-b'))).toMatchObject({ code: 0 });
    expect((await onlyEntry(p.runsDir)).json.readings.map((r) => r.answer.reviewer.model)).toEqual(['model-b']);
  });
});

describe('links', () => {
  it('an entry that is a link is not read', async () => {
    const p = await answered();
    const { file, key } = await onlyEntry(p.runsDir);
    const moved = join(p.cwd, 'moved.json');
    await rename(file, moved);
    await symlink(moved, file);
    const dir = await addRun(p.runsDir, crawl(SECOND));
    expect((await pack(p.cwd, dir)).stderr).toContain(`the stored answer ${key}.json is not used: it is a symbolic link`);
    expect(await hasAnswer(dir)).toBe(false);
  });

  it('a store that is a link is not read, not written and not cleaned', async () => {
    const p = await answered();
    const target = await makeTempDir('sj-target-');
    const old = join(target, `${'c'.repeat(64)}.json`);
    await rename((await onlyEntry(p.runsDir)).file, join(target, 'kept.json'));
    await writeFile(old, '{}');
    await utimes(old, ago(400), ago(400));
    await rename(join(p.runsDir, STORE), join(p.cwd, 'aside'));
    await symlink(target, join(p.runsDir, STORE));
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    const done = await attach(p.cwd, dir, answer('model-a'));
    expect(done).toMatchObject({ code: 0 });
    expect(done.stderr).toContain('is a symbolic link; smokejumper does not write through links');
    expect((await readdir(target)).sort()).toEqual([`${'c'.repeat(64)}.json`, 'kept.json']);
  });
});

describe('the limits of the store', () => {
  /** Another file in the store, `days` old. */
  async function put(runsDir: string, name: string, days: number, bytes = 10): Promise<string> {
    await mkdir(join(runsDir, STORE), { recursive: true });
    const file = join(runsDir, STORE, name);
    await writeFile(file, '');
    await truncate(file, bytes);
    await utimes(file, ago(days), ago(days));
    return file;
  }
  const named = (letter: string): string => `${letter.repeat(64)}.json`;
  async function ingested(prepare: (runsDir: string) => Promise<string[]>) {
    const p = await project(crawl(FIRST), FIRST);
    const files = await prepare(p.runsDir);
    await pack(p.cwd, p.dir);
    expect(await attach(p.cwd, p.dir, answer('model-a'))).toMatchObject({ code: 0 });
    return Promise.all(files.map(isThere));
  }

  it('an entry older than 90 days is deleted, a younger one stays', async () => {
    expect(await ingested(async (dir) => [await put(dir, named('a'), 91), await put(dir, named('b'), 89)])).toEqual([false, true]);
  });

  it('a pack deletes an entry older than 90 days too: a project that never attaches again keeps no text of a page for longer', async () => {
    const p = await project(crawl(FIRST), FIRST);
    const files = [await put(p.runsDir, named('a'), 91), await put(p.runsDir, named('b'), 89), await put(p.runsDir, 'notes.json', 400)];
    await pack(p.cwd, p.dir);
    expect(await Promise.all(files.map(isThere))).toEqual([false, true, true]);
  });

  it('past 20 MB the oldest entries are deleted', async () => {
    const mb = 1024 * 1024;
    expect(await ingested(async (dir) => [await put(dir, named('a'), 3, 9 * mb), await put(dir, named('b'), 2, 9 * mb), await put(dir, named('c'), 1, 9 * mb)])).toEqual([false, true, true]);
  });

  it('a file the tool did not write is never deleted, and one of a write that was cut off is', async () => {
    const left = `.${named('a')}.01234567-89ab-cdef-0123-456789abcdef.tmp`;
    expect(await ingested(async (dir) => [await put(dir, 'notes.json', 400), await put(dir, `${named('a')}.bak`, 400), await put(dir, left, 400)])).toEqual([true, true, false]);
  });

  it('a link with the name of an entry stays, and so does what it points at', async () => {
    const target = join(await makeTempDir('sj-target-'), 'mine.json');
    await writeFile(target, '{}');
    await utimes(target, ago(400), ago(400));
    expect(await ingested(async (dir) => {
      await mkdir(join(dir, STORE));
      await symlink(target, join(dir, STORE, named('a')));
      await lutimes(join(dir, STORE, named('a')), ago(400), ago(400));
      return [join(dir, STORE, named('a')), target];
    })).toEqual([true, true]);
  });

  it.each([[89, true], [91, false]])('an answer read %i days ago: used is %s', async (days, used) => {
    const p = await answered();
    const entry = await onlyEntry(p.runsDir);
    await entry.put({ ...entry.json, readings: [{ ...entry.json.readings[0], readAt: ago(days).toISOString() }] });
    const dir = await addRun(p.runsDir, crawl(SECOND));
    await pack(p.cwd, dir);
    expect(await hasAnswer(dir)).toBe(used);
  });
});

// a run folder is input: its `pack.json` may name the key of a job that shows something else
it('an answer whose pack names the key of another job is not used for that job', async () => {
  const p = await project(crawl(FIRST), FIRST);
  await pack(p.cwd, p.dir);
  const keyOf = async (dir: string) => (JSON.parse(await read(dir, 'pack.json')) as { visualJobs: Array<{ key: string }> }).visualJobs[0]?.key as string;
  const foreign = await addRun(p.runsDir, crawl(SECOND));
  await writeFile(join(foreign, 'screenshots', 'pricing@1440.png'), Buffer.concat([TINY_PNG, Buffer.from([0])]));
  await pack(p.cwd, foreign);
  const own = await keyOf(foreign);
  const other = await keyOf(p.dir);
  expect(own).not.toBe(other);
  await writeFile(join(foreign, 'review', 'pack.json'), (await read(foreign, 'pack.json')).replaceAll(own, other));
  expect(await attach(p.cwd, foreign, answer('model-a'))).toMatchObject({ code: 0 });
  const dir = await addRun(p.runsDir, crawl(THIRD));
  const { stderr } = await pack(p.cwd, dir);
  expect(await hasAnswer(dir)).toBe(false);
  expect(stderr).toContain(`the stored answer ${other}.json is not used: it was given to other pictures`);
});

it('an answer under the key of another job does not push out the one that belongs there', async () => {
  const p = await answered();
  const { json, key } = await onlyEntry(p.runsDir);
  const other = { ...json.readings[0], shown: 'f'.repeat(64) } as Reading;
  expect(await keepReading(p.runsDir, key, other, Date.now())).toBeUndefined();
  const dir = await addRun(p.runsDir, crawl(SECOND));
  await pack(p.cwd, dir);
  expect(JSON.parse(await read(dir, 'visual-answer-1.json'))).toEqual(answer('model-a'));
});

it('an entry of 0.8.0, which does not say what its pictures were, is used', async () => {
  const p = await answered();
  const entry = await onlyEntry(p.runsDir);
  const { shown: _shown, ...old } = entry.json.readings[0];
  await entry.put({ ...entry.json, readings: [old] });
  const dir = await addRun(p.runsDir, crawl(SECOND));
  await pack(p.cwd, dir);
  expect(await hasAnswer(dir)).toBe(true);
});

// the key is a hash of every word of a picture job: a changed word makes every stored answer unknown, those of a benchmark too (D665)
it('the key of a job is the one that 0.8.0 gave it', async () => {
  const p = await project(crawl(FIRST), FIRST);
  await pack(p.cwd, p.dir);
  expect((JSON.parse(await read(p.dir, 'pack.json')) as { visualJobs: unknown[] }).visualJobs).toMatchObject([{ key: 'c85afac5e1729809907aa56842a1f0d4d5e9b7cdb77c4345f252ea14f6fb8000' }]);
});

it('one answer that cannot be kept leaves the others and the cleaning alone', async () => {
  const p = await project(crawl(FIRST, { pages: pages(['/a', '/b', '/c']) }), FIRST);
  await pack(p.cwd, p.dir);
  await rm(join(p.dir, 'screenshots', 'a@375.png'));
  const files = [1, 2].map((n) => join(p.dir, 'review', `visual-answer-${n}.json`));
  for (const file of files) await writeFile(file, JSON.stringify({ reviewer: { model: 'model-a' }, findings: [] }));
  const old = join(p.runsDir, STORE, `${'a'.repeat(64)}.json`);
  await mkdir(join(p.runsDir, STORE), { recursive: true });
  await writeFile(old, '{}');
  await utimes(old, ago(91), ago(91));
  const done = await review(p.cwd, [p.dir, ...files.flatMap((file) => ['--ingest', file])]);
  expect(done).toMatchObject({ code: 0 });
  expect(done.stderr).toContain('warning: the answer visual-answer-1.json could not be kept for a later run: ENOENT');
  const kept = JSON.parse(await readFile(join(p.runsDir, STORE, (await storedFiles(p.runsDir))[0] as string), 'utf8')) as { readings: Array<{ files: string[] }> };
  expect(await storedFiles(p.runsDir)).toHaveLength(1);
  expect(kept.readings[0]?.files).toContain('screenshots/c@375.png');
});

it('the answer a reader wrote and did not attach is named before a stored one takes its place', async () => {
  const p = await answered();
  const file = join(p.dir, 'review', 'visual-answer-1.json');
  await writeFile(file, JSON.stringify(answer('model-z')));
  expect((await pack(p.cwd, p.dir)).stderr).toContain(`warning: removed 1 file of an earlier visual pass: ${file}`);
  expect((await pack(p.cwd, p.dir)).stderr).not.toContain('removed');
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(answer('model-a'));
});

it('the store lies in the runs directory, and no command takes it for a run', async () => {
  const p = await answered();
  expect((await readdir(p.runsDir)).sort()).toEqual([STORE, FIRST, 'latest.txt']);
  const { runCli } = await import('../src/program');
  const { fakeIo } = await import('./fake-io');
  const f = fakeIo(p.cwd);
  expect(await runCli(['runs', '--json'], f.io)).toBe(0);
  expect(f.stdout()).toContain(FIRST);
  expect(f.stdout()).not.toContain(STORE);
});
