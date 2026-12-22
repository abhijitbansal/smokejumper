import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { addIgnoreEntries, readIgnoreFile, removeIgnoreEntries, writeIgnoreFile, type IgnoreEntry } from '../src/index';

/** `smokejumper/ignore.json` (D413): what is written, what is refused, and that a write never leaves the project or half a file. */
const entry = (id: string, over: Partial<IgnoreEntry> = {}): IgnoreEntry => ({
  id, scope: 'page', key: `${id}-key`, check: 'console', route: '/a', message: 'boom', reason: 'known', addedAt: '2026-12-21T09:00:00.000Z', ...over,
});

const A = 'aaaaaaaaaaaa';
const B = 'bbbbbbbbbbbb';

describe('adding and removing entries', () => {
  it('sorts by id, and an id added again takes the new reason', () => {
    const first = addIgnoreEntries(null, [entry(B), entry(A)]);
    const again = addIgnoreEntries(first, [entry(B, { reason: 'other' })]);
    expect(again).toEqual({ version: 1, entries: [entry(A), entry(B, { reason: 'other' })] });
  });

  it('does not change the file it is given', () => {
    const first = addIgnoreEntries(null, [entry(A)]);
    addIgnoreEntries(first, [entry(B)]);
    expect(first.entries).toEqual([entry(A)]);
  });

  it('removes entries and names the ids it has no entry for', () => {
    const file = addIgnoreEntries(null, [entry(A), entry(B)]);
    expect(removeIgnoreEntries(file, [B, 'cccccccccccc'])).toEqual({ file: { version: 1, entries: [entry(A)] }, unknown: ['cccccccccccc'] });
  });
});

describe('the file', () => {
  const read = async (text: string) => {
    const root = await makeTempDir('sj-ignore-');
    await mkdir(join(root, 'smokejumper'), { recursive: true });
    await writeFile(join(root, 'smokejumper', 'ignore.json'), text);
    return { root, done: readIgnoreFile(root) };
  };

  it('is null when there is none', async () => {
    expect(await readIgnoreFile(await makeTempDir('sj-ignore-'))).toBeNull();
  });

  it('is written as two-space JSON with a trailing newline and read back', async () => {
    const root = await makeTempDir('sj-ignore-');
    const file = addIgnoreEntries(null, [entry(A)]);
    const path = await writeIgnoreFile(root, file);
    expect(path).toBe(join(root, 'smokejumper', 'ignore.json'));
    expect(await readFile(path, 'utf8')).toBe(`${JSON.stringify(file, null, 2)}\n`);
    expect(await readIgnoreFile(root)).toEqual(file);
    expect(await readdir(join(root, 'smokejumper'))).toEqual(['ignore.json']);
  });

  it('keeps the entry another command wrote since this one read the file', async () => {
    const root = await makeTempDir('sj-ignore-');
    const mine = addIgnoreEntries(await readIgnoreFile(root), [entry(B)]);
    await writeIgnoreFile(root, addIgnoreEntries(null, [entry(A)]));
    await writeIgnoreFile(root, mine);
    expect((await readIgnoreFile(root))?.entries).toEqual([entry(A), entry(B)]);
  });

  it('takes back its own ids only, and keeps what was added since the read', async () => {
    const root = await makeTempDir('sj-ignore-');
    await writeIgnoreFile(root, addIgnoreEntries(null, [entry(A), entry(B)]));
    const mine = removeIgnoreEntries(await readIgnoreFile(root), [A]).file;
    await writeIgnoreFile(root, addIgnoreEntries(await readIgnoreFile(root), [entry('cccccccccccc')]));
    await writeIgnoreFile(root, mine);
    expect((await readIgnoreFile(root))?.entries).toEqual([entry(B), entry('cccccccccccc')]);
  });

  it('loses no entry when two writes of one process run at once', async () => {
    const root = await makeTempDir('sj-ignore-');
    await Promise.all([A, B, 'cccccccccccc'].map((id) => writeIgnoreFile(root, addIgnoreEntries(null, [entry(id)]))));
    expect((await readIgnoreFile(root))?.entries.map((e) => e.id)).toEqual([A, B, 'cccccccccccc']);
  });

  it.each([
    ['a file', (at: string) => writeFile(at, 'not a folder')],
    ['a link to nothing', (at: string) => symlink(join(at, 'nowhere'), at, 'dir')],
  ])('says it cannot write when smokejumper is %s', async (_name, make) => {
    const root = await makeTempDir('sj-ignore-');
    await make(join(root, 'smokejumper'));
    const done = writeIgnoreFile(root, addIgnoreEntries(null, [entry(A)]));
    await expect(done).rejects.toThrow(`cannot write ${join(root, 'smokejumper', 'ignore.json')}: `);
    await expect(done).rejects.toMatchObject({ name: 'ConfigError' });
  });

  it.each([
    ['text that is not JSON', '{nope', 'is not JSON'],
    ['another version', '{"version":2,"entries":[]}', 'version'],
    ['an unknown key of the file', '{"version":1,"entries":[],"extra":1}', 'unknown key "extra"; accepted: version, entries'],
    ['an unknown key of an entry', JSON.stringify({ version: 1, entries: [{ ...entry(A), until: 'x' }] }), 'unknown key "until" in entries.0; accepted: id, scope, key, check, rule, route, message, reason, addedAt'],
    ['an entry with no reason', JSON.stringify({ version: 1, entries: [{ ...entry(A), reason: '' }] }), 'entries.0.reason'],
    ['an entry of an unknown scope', JSON.stringify({ version: 1, entries: [{ ...entry(A), scope: 'all' }] }), 'entries.0.scope'],
  ])('refuses %s and names the file', async (_name, text, problem) => {
    const { root, done } = await read(text);
    await expect(done).rejects.toThrow(join(root, 'smokejumper', 'ignore.json'));
    await expect(done).rejects.toThrow(problem);
  });

  it('writes nothing through a smokejumper folder that links out of the project', async () => {
    const root = await makeTempDir('sj-ignore-');
    const elsewhere = await makeTempDir('sj-elsewhere-');
    await symlink(elsewhere, join(root, 'smokejumper'), 'dir');
    await expect(writeIgnoreFile(root, addIgnoreEntries(null, [entry(A)]))).rejects.toThrow('leads outside the project');
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it('replaces a linked ignore.json instead of writing through it', async () => {
    const root = await makeTempDir('sj-ignore-');
    const elsewhere = await makeTempDir('sj-elsewhere-');
    await writeFile(join(elsewhere, 'victim.json'), 'mine\n');
    await mkdir(join(root, 'smokejumper'));
    await symlink(join(elsewhere, 'victim.json'), join(root, 'smokejumper', 'ignore.json'));
    await writeIgnoreFile(root, addIgnoreEntries(null, [entry(A)]));
    expect(await readFile(join(elsewhere, 'victim.json'), 'utf8')).toBe('mine\n');
    expect((await readIgnoreFile(root))?.entries).toEqual([entry(A)]);
  });
});
