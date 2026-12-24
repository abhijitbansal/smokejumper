/** What Save and Undo of `report --live` write: the same file, with the same limits and refusals, as `smokejumper ignore`. */
import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LiveServer } from '../src/live/server';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { ID_PAGE, ID_SECRET, ignoreText, liveReport, liveRun, SAVE_A, send, startLive, tokenOf, writeAsk, writeIgnore, type LiveRun } from './live-shared';
import { makeTempDir } from '../../../test/helpers/tmp';
import { finding } from '../../report/test/helpers';
import { ID_A, ID_B } from '../../report/test/members-shared';

const open: LiveServer[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((server) => server.close()));
});

async function live(run?: LiveRun) {
  const it_ = run ?? (await liveRun());
  const server = await startLive(it_);
  open.push(server);
  const token = await tokenOf(server);
  const write = async (body: unknown) => {
    const r = await send(server, writeAsk(server, token, body));
    return { status: r.status, body: JSON.parse(r.body) as Reply };
  };
  const state = async () => {
    const r = await send(server, { path: `/${server.key}/api/ignores`, headers: { 'x-smokejumper-token': token } });
    return { status: r.status, body: JSON.parse(r.body) as Reply };
  };
  return { run: it_, server, write, state };
}

interface Reply {
  file?: string;
  saved?: number;
  removed?: number;
  note?: string;
  ignored?: Array<{ finding: string; entry: string; scope: string; reason: string }>;
  error?: string;
}

interface Stored {
  version: 1;
  entries: Array<Record<string, unknown>>;
}
const stored = async (run: LiveRun): Promise<Stored> => JSON.parse((await ignoreText(run)) as string) as Stored;
const save = (ignore: Array<[string, boolean]>, reason = 'vendor script') => ({ action: 'save', reason, ignore: ignore.map(([id, everywhere]) => ({ id, everywhere })) });

describe('Save', () => {
  it('writes what smokejumper ignore writes, and says where', async () => {
    const { run, write } = await live();
    const r = await write(SAVE_A);
    expect([r.status, r.body.saved, r.body.file]).toEqual([200, 1, run.ignoreFile]);

    const byCommand = await liveRun();
    expect(await runCli(['ignore', ID_A, '--reason', 'vendor script'], fakeIo(byCommand.root).io)).toBe(0);
    const timeless = (file: Stored) => file.entries.map(({ addedAt: _addedAt, ...rest }) => rest);
    expect(timeless(await stored(run))).toEqual(timeless(await stored(byCommand)));
    expect((await stored(run)).entries[0]).toMatchObject({ id: ID_A, scope: 'page', reason: 'vendor script', route: '/a' });
  });

  it('answers with the state: the finding, its entry, the scope and the reason', async () => {
    const { write, state } = await live();
    const r = await write(SAVE_A);
    const expected = [{ finding: ID_A, entry: ID_A, scope: 'page', reason: 'vendor script' }];
    expect([r.body.ignored, (await state()).body.ignored]).toEqual([expected, expected]);
  });

  it('covers every page of the problem with everywhere', async () => {
    const { write } = await live();
    const r = await write(save([[ID_B, true]]));
    expect(r.body.ignored).toEqual([
      { finding: ID_A, entry: ID_B, scope: 'everywhere', reason: 'vendor script' },
      { finding: ID_B, entry: ID_B, scope: 'everywhere', reason: 'vendor script' },
    ]);
  });

  it('shows a finding as ignored by an entry saved under the group key of an earlier version', async () => {
    const OLD_KEY = '7'.repeat(64);
    const report = liveReport();
    const [a, ...rest] = report.findings;
    const run = await liveRun({ ...report, findings: [{ ...a!, details: { ...a!.details, oldGroupKey: OLD_KEY } }, ...rest] });
    const entry = { id: ID_A, scope: 'everywhere', key: OLD_KEY, check: a!.source, ...(typeof a!.details?.['ruleId'] === 'string' ? { rule: a!.details['ruleId'] } : {}), route: a!.route, message: a!.message, reason: 'saved before', addedAt: '2026-12-01T00:00:00.000Z' };
    await writeIgnore(run, JSON.stringify({ version: 1, entries: [entry] }));
    const { state } = await live(run);
    expect((await state()).body.ignored).toEqual([{ finding: ID_A, entry: ID_A, scope: 'everywhere', reason: 'saved before' }]);
  });

  it('never changes report.json or report.html', async () => {
    const { run, write } = await live();
    const files = () => Promise.all(['report.json', 'report.html'].map((f) => readFile(join(run.runDir, f), 'utf8')));
    const before = await files();
    await write(SAVE_A);
    expect([await files(), (await readdir(run.runDir)).filter((n) => n.startsWith('.'))]).toEqual([before, []]);
  });

  it('keeps both entries of two writes sent at once', async () => {
    const { run, write } = await live();
    const answers = await Promise.all([write(SAVE_A), write(save([[ID_B, false]], 'the second'))]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect((await stored(run)).entries.map((e) => e.id)).toEqual([ID_A, ID_B]);
  });

  it('keeps an entry that was added to the file by hand since the page was opened', async () => {
    const { run, write } = await live();
    const byHand = { id: '0123456789ab', scope: 'page', key: 'k', check: 'console', message: 'm', reason: 'by hand', addedAt: '2026-12-01T00:00:00.000Z' };
    await writeIgnore(run, JSON.stringify({ version: 1, entries: [byHand] }));
    await write(SAVE_A);
    expect((await stored(run)).entries.map((e) => e.id)).toEqual(['0123456789ab', ID_A]);
  });

  it.each([
    ['is not JSON', '{ not json', 'is not JSON'],
    ['has a key the file cannot have', '{"version":1,"entries":[],"all":true}', 'unknown key "all"'],
    ['has another version', '{"version":2,"entries":[]}', 'is not a valid ignore file'],
  ])('says so and overwrites nothing when the file %s', async (_what, text, said) => {
    const { run, write, state } = await live();
    await writeIgnore(run, text);
    const r = await write(SAVE_A);
    expect([r.status, r.body.error?.includes(run.ignoreFile), r.body.error?.includes(said)]).toEqual([409, true, true]);
    expect((await state()).status).toBe(409);
    expect(await ignoreText(run)).toBe(text);
  });

  it('says so when the ignore path is a folder, and leaves it', async () => {
    const { run, write } = await live();
    await mkdir(run.ignoreFile, { recursive: true });
    const r = await write(SAVE_A);
    expect([r.status, r.body.error?.includes(run.ignoreFile), await readdir(run.ignoreFile)]).toEqual([409, true, []]);
  });

  it('refuses a smokejumper folder that leads outside the project', async () => {
    const { run, write } = await live();
    const elsewhere = await mkdtemp(join(await makeTempDir('sj-live-out-'), 'x-'));
    await symlink(elsewhere, join(run.root, 'smokejumper'));
    const r = await write(SAVE_A);
    expect([r.status, r.body.error?.includes('leads outside the project'), await readdir(elsewhere)]).toEqual([409, true, []]);
  });

  it.each([
    ['an id that is not of this run', save([['eeeeeeeeeee5', false]]), `no finding eeeeeeeeeee5 in run`],
    ['one unknown id among good ones', save([[ID_A, false], ['eeeeeeeeeee5', false]]), 'no finding eeeeeeeeeee5'],
    ['a page that did not load', save([[ID_PAGE, false]]), 'a page that did not load cannot be ignored'],
    ['a secret everywhere', save([[ID_SECRET, true]]), 'it may only be ignored on one page'],
    ['one finding with two scopes', save([[ID_A, false], [ID_A, true]]), 'twice'],
    ['no reason', save([[ID_A, false]], ''), 'say why'],
    ['a reason of spaces', save([[ID_A, false]], '   '), 'say why'],
    ['a reason of two lines', save([[ID_A, false]], 'one\ntwo'), 'one line'],
    ['a reason of 201 characters', save([[ID_A, false]], 'x'.repeat(201)), '200 characters'],
    ['nothing chosen', save([]), 'not a request'],
    ['an action the page does not have', { action: 'delete-all' }, 'not a request'],
    ['a key too many', { ...SAVE_A, path: '../x' }, 'not a request'],
    ['an id that is a path', save([['../../x', false]]), 'not a request'],
    ['a body that is not JSON', '{', 'not JSON'],
    ['a body that is a list', '[]', 'not a request'],
  ])('refuses %s with its own words and writes nothing', async (_what, body, said) => {
    const { run, write } = await live();
    const r = await write(body);
    expect([r.status, r.body.error]).toEqual([400, expect.stringContaining(said)]);
    expect(await ignoreText(run)).toBeNull();
  });

  it('takes a reason of 200 characters and a secret on its own page', async () => {
    const { run, write } = await live();
    const r = await write(save([[ID_SECRET, false]], 'x'.repeat(200)));
    expect(r.status).toBe(200);
    expect((await stored(run)).entries).toMatchObject([{ id: ID_SECRET, scope: 'page', reason: 'x'.repeat(200) }]);
  });

  it('keeps the reason as it was typed, shell characters too: no command is built from it', async () => {
    const { run, write } = await live();
    const typed = `it's "fine" $(rm -rf ~) 100% <b>&`;
    await write(save([[ID_A, false]], typed));
    expect((await stored(run)).entries[0]?.reason).toBe(typed);
  });

  it('refuses past the 2000 entries the file holds, and keeps the file', async () => {
    const { run, write } = await live();
    const entries = Array.from({ length: 2000 }, (_, i) => ({ id: i.toString(16).padStart(12, '0'), scope: 'page', key: `k${i}`, check: 'console', message: 'm', reason: 'r', addedAt: '2026-12-01T00:00:00.000Z' }));
    const text = JSON.stringify({ version: 1, entries });
    await writeIgnore(run, text);
    const r = await write(SAVE_A);
    expect([r.status, r.body.error?.includes('was not written'), await ignoreText(run)]).toEqual([409, true, text]);
  });
});

describe('Undo', () => {
  it('takes back the entry and answers with the state without it', async () => {
    const { run, write } = await live();
    await write(save([[ID_A, false], [ID_SECRET, false]]));
    const r = await write({ action: 'undo', entries: [ID_A] });
    expect([r.status, r.body.removed, r.body.ignored?.map((i) => i.finding)]).toEqual([200, 1, [ID_SECRET]]);
    expect((await stored(run)).entries.map((e) => e.id)).toEqual([ID_SECRET]);
  });

  it.each([
    ['an id with no entry', ID_B],
    ['an entry that covers no finding of this run', '0123456789ab'],
  ])('removes nothing for %s', async (_what, id) => {
    const { run, write } = await live();
    const other = { id: '0123456789ab', scope: 'page', key: 'other', check: 'console', message: 'm', reason: 'by hand', addedAt: '2026-12-01T00:00:00.000Z' };
    await writeIgnore(run, JSON.stringify({ version: 1, entries: [other] }));
    const before = await ignoreText(run);
    const r = await write({ action: 'undo', entries: [id] });
    expect([r.status, r.body.error?.includes(id), await ignoreText(run)]).toEqual([400, true, before]);
  });
});

describe('findings that share one fingerprint, with many entries on it (S14)', () => {
  const FINDINGS = 40;
  const ENTRIES = 30;
  const FINGERPRINT = 'e'.repeat(64);
  const hex = (n: number): string => n.toString(16).padStart(12, '0');
  const entry = (n: number) => ({ id: hex(0x500 + n), scope: 'page', key: FINGERPRINT, check: 'failed-requests', route: '/shop', message: 'm', reason: `reason ${n}`, addedAt: '2026-12-01T00:00:00.000Z' });
  const crowded = (): Promise<LiveRun> =>
    liveRun({ ...liveReport(), findings: Array.from({ length: FINDINGS }, (_, n) => finding({ id: hex(0x100 + n), fingerprint: FINGERPRINT, groupKey: hex(0x100 + n).padEnd(64, '1'), source: 'failed-requests', route: '/shop', selector: '.card' })) });

  it('answers with one item for each finding and scope, not one for each entry', async () => {
    const run = await crowded();
    await writeIgnore(run, JSON.stringify({ version: 1, entries: Array.from({ length: ENTRIES }, (_, n) => entry(n)) }));
    const { state } = await live(run);
    const ignored = (await state()).body.ignored ?? [];

    expect(ignored).toHaveLength(FINDINGS);
    expect(new Set(ignored.map((i) => i.finding)).size).toBe(FINDINGS);
    expect(ignored.every((i) => i.scope === 'page')).toBe(true);
  });

  it('takes back every entry that covers the finding with one undo, and counts them', async () => {
    const run = await crowded();
    await writeIgnore(run, JSON.stringify({ version: 1, entries: [...Array.from({ length: ENTRIES }, (_, n) => entry(n)), { ...entry(0), id: '0123456789ab', key: 'unrelated-key', reason: 'by hand' }] }));
    const { write, state } = await live(run);
    const shown = (await state()).body.ignored?.find((i) => i.finding === hex(0x100));
    const r = await write({ action: 'undo', entries: [shown?.entry] });

    expect([r.status, r.body.removed, r.body.ignored]).toEqual([200, ENTRIES, []]);
    expect((await stored(run)).entries.map((e) => e.id)).toEqual(['0123456789ab']);
    // U13: the page is told that more entries went than the one it named
    expect(r.body.note).toBe(`${ENTRIES - 1} more entries were removed: they cover the same finding as the one you chose.`);
  });

  it('adds no note when the one entry that was named is the one removed', async () => {
    const { write } = await live();
    await write(save([[ID_A, false]]));
    const r = await write({ action: 'undo', entries: [ID_A] });

    expect([r.body.removed, r.body.note]).toEqual([1, undefined]);
  });

  it('takes back the entry of the 0.4.0 key with the entry of the new key, so that one undo is enough', async () => {
    const NEW_KEY = '1'.repeat(64);
    const OLD_KEY = '2'.repeat(64);
    const run = await liveRun({ ...liveReport(), findings: [finding({ id: hex(0x100), fingerprint: FINGERPRINT, groupKey: NEW_KEY, source: 'a11y', route: '/shop', details: { oldGroupKey: OLD_KEY } })] });
    const wide = (n: number, key: string) => ({ ...entry(n), scope: 'everywhere', key, check: 'a11y' });
    await writeIgnore(run, JSON.stringify({ version: 1, entries: [wide(1, OLD_KEY), wide(2, NEW_KEY), wide(3, 'unrelated-key')] }));
    const { write, state } = await live(run);
    const shown = (await state()).body.ignored;
    const r = await write({ action: 'undo', entries: [shown?.[0]?.entry] });

    expect([shown?.length, r.status, r.body.removed, r.body.ignored]).toEqual([1, 200, 2, []]);
    expect((await stored(run)).entries.map((e) => e.key)).toEqual(['unrelated-key']);
  });

  it('shows a page entry and an everywhere entry for one finding as two items', async () => {
    const run = await crowded();
    const wide = { ...entry(0), id: hex(0x900), scope: 'everywhere', key: hex(0x100).padEnd(64, '1') };
    await writeIgnore(run, JSON.stringify({ version: 1, entries: [entry(1), entry(2), wide] }));
    const { state } = await live(run);

    const first = ((await state()).body.ignored ?? []).filter((i) => i.finding === hex(0x100)).map((i) => i.scope).sort();
    expect(first).toEqual(['everywhere', 'page']);
  });
});

describe('the state of a page that is opened', () => {
  it('shows the entries the file has already, matched as a run matches them, whatever id they were made from', async () => {
    const { run, state } = await live();
    const older = { id: '0123456789ab', scope: 'page', key: ID_A.padEnd(64, '0'), check: 'failed-requests', route: '/a', message: 'm', reason: 'from an older run', addedAt: '2026-12-01T00:00:00.000Z' };
    await writeIgnore(run, JSON.stringify({ version: 1, entries: [older] }));
    expect((await state()).body.ignored).toEqual([{ finding: ID_A, entry: '0123456789ab', scope: 'page', reason: 'from an older run' }]);
  });

  it('does not say ignored for an entry that a run would refuse', async () => {
    const { run, state } = await live();
    const entry = (id: string, key: string) => ({ id, scope: 'everywhere', key, check: 'x', message: 'm', reason: 'r', addedAt: '2026-12-01T00:00:00.000Z' });
    await writeIgnore(run, JSON.stringify({ version: 1, entries: [entry(ID_SECRET, '9'.repeat(64))] }));
    expect((await state()).body.ignored).toEqual([]);
  });

  it.each([
    ['says another check', { check: 'console' }],
    ['names a rule the finding has not', { rule: 'broken-image' }],
    ['says another route', { route: '/b' }],
    ['is for one page and names no route', { route: undefined }],
  ])('does not say ignored for an entry that %s, as a run would not apply it', async (_name, other) => {
    const { run, state } = await live();
    const entry = { id: ID_A, scope: 'page', key: ID_A.padEnd(64, '0'), check: 'failed-requests', route: '/a', message: 'm', reason: 'r', addedAt: '2026-12-01T00:00:00.000Z' };
    await writeIgnore(run, JSON.stringify({ version: 1, entries: [{ ...entry, ...other }] }));
    expect((await state()).body.ignored).toEqual([]);
  });

  it('is empty with no file', async () => {
    const { state } = await live();
    expect((await state()).body).toMatchObject({ ignored: [] });
  });

  it('makes no smokejumper folder', async () => {
    const { run, state } = await live();
    await state();
    await mkdir(join(run.root, 'smokejumper'));
    await writeFile(join(run.root, 'smokejumper', 'marker'), '');
    expect(await readdir(join(run.root, 'smokejumper'))).toEqual(['marker']);
  });
});
