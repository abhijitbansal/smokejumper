import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import {
  COMMANDS_FOLDER,
  COMMANDS_MARKER_FILE,
  bundledCommands,
  commandStatus,
  installCommands,
  type CommandBundle,
  type CommandResult,
} from '../src/skills/commands';

// The .claude/commands folder is the user's own: these rows pin what install may touch there (design 2026-12-21-v0.4, section 5; plan review 66).

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const bundle = (files: Record<string, string>): CommandBundle => new Map(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]));

const V1 = bundle({ 'smokejumper-qa.md': 'qa one\n', 'smokejumper-crawl.md': 'crawl one\n' });
// 0.4.1 changes one sentence of qa.md
const V2 = bundle({ 'smokejumper-qa.md': 'qa two\n', 'smokejumper-crawl.md': 'crawl one\n' });

interface Project {
  root: string;
  dir: string;
}

async function project(): Promise<Project> {
  const root = join(await makeTempDir('sj-cmds-'), 'my app é');
  await mkdir(root);
  return { root, dir: join(root, COMMANDS_FOLDER) };
}

const run = (p: Project, files: CommandBundle, extra: { force?: boolean; dryRun?: boolean; version?: string } = {}): Promise<CommandResult[]> =>
  installCommands(files, { root: p.root, force: false, dryRun: false, version: '0.4.0', ...extra });

const outcomes = (results: CommandResult[]): Array<[string, string, string | undefined]> => results.map((r) => [r.file, r.outcome, r.reason]);
const read = (p: Project, file: string): Promise<string> => readFile(join(p.dir, file), 'utf8');
const marker = async (p: Project): Promise<unknown> => JSON.parse(await read(p, COMMANDS_MARKER_FILE));

describe('installCommands, a first install', () => {
  it('writes each command and one marker with the hash of each, and nothing else', async () => {
    const p = await project();
    const results = await run(p, V1);
    expect(outcomes(results)).toEqual([
      ['smokejumper-crawl.md', 'installed', undefined],
      ['smokejumper-qa.md', 'installed', undefined],
    ]);
    expect(await read(p, 'smokejumper-qa.md')).toBe('qa one\n');
    expect(await read(p, 'smokejumper-crawl.md')).toBe('crawl one\n');
    expect(await readdir(p.dir)).toEqual(['.smokejumper.json', 'smokejumper-crawl.md', 'smokejumper-qa.md']);
    expect(await read(p, COMMANDS_MARKER_FILE)).toBe(
      `${JSON.stringify({ version: '0.4.0', commands: { 'smokejumper-crawl.md': sha('crawl one\n'), 'smokejumper-qa.md': sha('qa one\n') } }, null, 2)}\n`,
    );
  });

  it('writes nothing for a dry run, not even the folder', async () => {
    const p = await project();
    const results = await run(p, V1, { dryRun: true });
    expect(outcomes(results).map(([, outcome]) => outcome)).toEqual(['installed', 'installed']);
    expect(await readdir(p.root)).toEqual([]);
  });

  it('writes nothing when the package holds no command', async () => {
    const p = await project();
    expect(await run(p, new Map())).toEqual([]);
    expect(await readdir(p.root)).toEqual([]);
  });
});

describe('installCommands, a second install', () => {
  it('says unchanged for every file and leaves the marker as it was', async () => {
    const p = await project();
    await run(p, V1);
    const before = await read(p, COMMANDS_MARKER_FILE);
    const results = await run(p, V1, { version: '0.4.9' });
    expect(outcomes(results).map(([, outcome]) => outcome)).toEqual(['unchanged', 'unchanged']);
    expect(await read(p, COMMANDS_MARKER_FILE)).toBe(before);
  });

  it('reads a copy with CRLF line endings as unchanged, as the skill does', async () => {
    const p = await project();
    await run(p, V1);
    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'qa one\r\n');
    expect(outcomes(await run(p, V1)).map(([, outcome]) => outcome)).toEqual(['unchanged', 'unchanged']);
    expect(await read(p, 'smokejumper-qa.md')).toBe('qa one\r\n');
  });

  it('updates an unedited older copy and the hash with it (0.4.1 changes one sentence)', async () => {
    const p = await project();
    await run(p, V1);
    const results = await run(p, V2, { version: '0.4.1' });
    expect(outcomes(results)).toEqual([
      ['smokejumper-crawl.md', 'unchanged', undefined],
      ['smokejumper-qa.md', 'updated', undefined],
    ]);
    expect(await read(p, 'smokejumper-qa.md')).toBe('qa two\n');
    expect(await marker(p)).toEqual({ version: '0.4.1', commands: { 'smokejumper-crawl.md': sha('crawl one\n'), 'smokejumper-qa.md': sha('qa two\n') } });
  });
});

describe('installCommands, an edited file', () => {
  it('is skipped and kept, with its old hash in the marker, and only --force replaces it', async () => {
    const p = await project();
    await run(p, V1);
    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'mine\n');
    const skipped = await run(p, V2, { version: '0.4.1' });
    expect(outcomes(skipped)).toEqual([
      ['smokejumper-crawl.md', 'unchanged', undefined],
      ['smokejumper-qa.md', 'skipped', 'edited'],
    ]);
    expect(await read(p, 'smokejumper-qa.md')).toBe('mine\n');
    expect(((await marker(p)) as { commands: Record<string, string> }).commands['smokejumper-qa.md']).toBe(sha('qa one\n'));

    const forced = await run(p, V2, { version: '0.4.1', force: true });
    expect(outcomes(forced)).toEqual([
      ['smokejumper-crawl.md', 'unchanged', undefined],
      ['smokejumper-qa.md', 'updated', undefined],
    ]);
    expect(await read(p, 'smokejumper-qa.md')).toBe('qa two\n');
    expect(((await marker(p)) as { commands: Record<string, string> }).commands['smokejumper-qa.md']).toBe(sha('qa two\n'));
  });

  it('stays skipped on the next run, since the marker still holds the hash it wrote', async () => {
    const p = await project();
    await run(p, V1);
    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'mine\n');
    await run(p, V2);
    expect(outcomes(await run(p, V2))[1]).toEqual(['smokejumper-qa.md', 'skipped', 'edited']);
  });
});

describe('installCommands, a file with no hash', () => {
  it('that differs is a file of the user: skipped as not ours, never overwritten, until --force', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'written by hand\n');
    const results = await run(p, V1);
    expect(outcomes(results)).toEqual([
      ['smokejumper-crawl.md', 'installed', undefined],
      ['smokejumper-qa.md', 'skipped', 'not-ours'],
    ]);
    expect(await read(p, 'smokejumper-qa.md')).toBe('written by hand\n');
    expect(Object.keys(((await marker(p)) as { commands: object }).commands)).toEqual(['smokejumper-crawl.md']);

    expect(outcomes(await run(p, V1, { force: true }))[1]).toEqual(['smokejumper-qa.md', 'updated', undefined]);
    expect(await read(p, 'smokejumper-qa.md')).toBe('qa one\n');
  });

  it('that equals the bundled file is unchanged, and gets its hash recorded', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'qa one\n');
    const results = await run(p, V1);
    expect(outcomes(results)[1]).toEqual(['smokejumper-qa.md', 'unchanged', undefined]);
    expect(((await marker(p)) as { commands: Record<string, string> }).commands['smokejumper-qa.md']).toBe(sha('qa one\n'));
  });

  it('is also what a marker that is not valid JSON leaves', async () => {
    const p = await project();
    await run(p, V1);
    await writeFile(join(p.dir, COMMANDS_MARKER_FILE), 'not json');
    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'older\n');
    expect(outcomes(await run(p, V2))[1]).toEqual(['smokejumper-qa.md', 'skipped', 'not-ours']);
  });
});

describe('installCommands, links and folders', () => {
  it('never writes through a link: it skips it, and --force replaces the link itself, not its target', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    const elsewhere = join(await makeTempDir('sj-cmds-link-'), 'theirs.md');
    await writeFile(elsewhere, 'theirs\n');
    await symlink(elsewhere, join(p.dir, 'smokejumper-qa.md'));

    const skipped = await run(p, V1);
    expect(outcomes(skipped)[1]).toEqual(['smokejumper-qa.md', 'skipped', 'linked']);
    expect(await readFile(elsewhere, 'utf8')).toBe('theirs\n');
    expect((await lstat(join(p.dir, 'smokejumper-qa.md'))).isSymbolicLink()).toBe(true);

    const forced = await run(p, V1, { force: true });
    expect(outcomes(forced)[1]).toEqual(['smokejumper-qa.md', 'updated', undefined]);
    expect(await readFile(elsewhere, 'utf8')).toBe('theirs\n');
    expect((await lstat(join(p.dir, 'smokejumper-qa.md'))).isSymbolicLink()).toBe(false);
    expect(await read(p, 'smokejumper-qa.md')).toBe('qa one\n');
  });

  it('reads a link to a file that already holds the bundled text as unchanged, and records no hash for it', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    const elsewhere = join(await makeTempDir('sj-cmds-link-'), 'same.md');
    await writeFile(elsewhere, 'qa one\n');
    await symlink(elsewhere, join(p.dir, 'smokejumper-qa.md'));
    expect(outcomes(await run(p, V1))[1]).toEqual(['smokejumper-qa.md', 'unchanged', undefined]);
    expect(Object.keys(((await marker(p)) as { commands: object }).commands)).toEqual(['smokejumper-crawl.md']);
  });

  it('never writes through a marker that is a link: it is left, the commands are written, and --force replaces the link itself', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    const elsewhere = join(await makeTempDir('sj-cmds-link-'), 'marker.json');
    await writeFile(elsewhere, '{"theirs":true}\n');
    await symlink(elsewhere, join(p.dir, COMMANDS_MARKER_FILE));
    const results = await run(p, V1);
    expect(outcomes(results).map(([file, outcome]) => `${file} ${outcome}`)).toEqual(['smokejumper-crawl.md installed', 'smokejumper-qa.md installed', '.smokejumper.json skipped']);
    expect(await readFile(elsewhere, 'utf8')).toBe('{"theirs":true}\n');
    expect((await lstat(join(p.dir, COMMANDS_MARKER_FILE))).isSymbolicLink()).toBe(true);
    await run(p, V1, { force: true });
    expect(await readFile(elsewhere, 'utf8')).toBe('{"theirs":true}\n');
    expect((await lstat(join(p.dir, COMMANDS_MARKER_FILE))).isSymbolicLink()).toBe(false);
  });

  it('skips a folder where a command belongs, also with --force', async () => {
    const p = await project();
    await mkdir(join(p.dir, 'smokejumper-qa.md'), { recursive: true });
    expect(outcomes(await run(p, V1, { force: true }))[1]).toEqual(['smokejumper-qa.md', 'skipped', 'not-a-file']);
    expect((await lstat(join(p.dir, 'smokejumper-qa.md'))).isDirectory()).toBe(true);
  });
});

describe('installCommands, a command this version no longer ships', () => {
  const OLD = bundle({ 'smokejumper-qa.md': 'qa one\n', 'smokejumper-review.md': 'review\n' });
  const NEW = bundle({ 'smokejumper-qa.md': 'qa one\n' });

  it('is removed when it is unedited, and its hash leaves the marker', async () => {
    const p = await project();
    await run(p, OLD);
    const results = await run(p, NEW);
    expect(outcomes(results)).toEqual([['smokejumper-qa.md', 'unchanged', undefined], ['smokejumper-review.md', 'removed', undefined]]);
    expect(await readdir(p.dir)).toEqual(['.smokejumper.json', 'smokejumper-qa.md']);
    expect(await marker(p)).toEqual({ version: '0.4.0', commands: { 'smokejumper-qa.md': sha('qa one\n') } });
  });

  it('stays when the user edited it, also with --force, and is no longer ours after that', async () => {
    const p = await project();
    await run(p, OLD);
    await writeFile(join(p.dir, 'smokejumper-review.md'), 'my review\n');
    const results = await run(p, NEW, { force: true });
    expect(outcomes(results)).toEqual([['smokejumper-qa.md', 'unchanged', undefined], ['smokejumper-review.md', 'kept', undefined]]);
    expect(await read(p, 'smokejumper-review.md')).toBe('my review\n');
    expect(Object.keys(((await marker(p)) as { commands: object }).commands)).toEqual(['smokejumper-qa.md']);
    // positive control: the next run does not mention it again
    expect(outcomes(await run(p, NEW))).toEqual([['smokejumper-qa.md', 'unchanged', undefined]]);
  });

  it('is dropped from the marker without a word when the file is already gone', async () => {
    const p = await project();
    await run(p, OLD);
    await unlink(join(p.dir, 'smokejumper-review.md'));
    expect(outcomes(await run(p, NEW))).toEqual([['smokejumper-qa.md', 'unchanged', undefined]]);
    expect(Object.keys(((await marker(p)) as { commands: object }).commands)).toEqual(['smokejumper-qa.md']);
  });

  it('is removed by nothing in a dry run', async () => {
    const p = await project();
    await run(p, OLD);
    const results = await run(p, NEW, { dryRun: true });
    expect(outcomes(results)[1]).toEqual(['smokejumper-review.md', 'removed', undefined]);
    expect(await read(p, 'smokejumper-review.md')).toBe('review\n');
  });
});

describe('installCommands, files that are not ours', () => {
  it('never reads, lists or removes a file of the user: a command of their own, or one that only looks like ours', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    await writeFile(join(p.dir, 'deploy.md'), 'mine\n');
    await writeFile(join(p.dir, 'smokejumper-mine.md'), 'mine too\n');
    await mkdir(join(p.dir, 'sub'));
    const results = await run(p, V1);
    expect(results.map((r) => r.file)).toEqual(['smokejumper-crawl.md', 'smokejumper-qa.md']);
    await run(p, new Map());
    expect(await read(p, 'deploy.md')).toBe('mine\n');
    expect(await read(p, 'smokejumper-mine.md')).toBe('mine too\n');
  });

  it('removes nothing that a marker names outside the pattern smokejumper-<name>.md, even when the hash matches', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    await writeFile(join(p.dir, 'deploy.md'), 'mine\n');
    await writeFile(join(p.root, 'victim.md'), 'victim\n');
    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'qa one\n');
    const names = ['deploy.md', '../victim.md', '../../victim.md', 'smokejumper-x/../../victim.md', 'smokejumper-.md', 'smokejumper-Qa.md', '.smokejumper.json'];
    const hostile = { version: '0.4.0', commands: { ...Object.fromEntries(names.map((n) => [n, sha('mine\n')])), '../victim.md': sha('victim\n'), 'smokejumper-qa.md': sha('qa one\n') } };
    await writeFile(join(p.dir, COMMANDS_MARKER_FILE), JSON.stringify(hostile));
    const results = await run(p, bundle({ 'smokejumper-crawl.md': 'crawl one\n' }));
    // positive control: the one valid name is retired, so the marker was read; every other name is left alone
    expect(outcomes(results)).toEqual([['smokejumper-crawl.md', 'installed', undefined], ['smokejumper-qa.md', 'removed', undefined]]);
    expect(await read(p, 'deploy.md')).toBe('mine\n');
    expect(await readFile(join(p.root, 'victim.md'), 'utf8')).toBe('victim\n');
  });

  it('treats a marker entry that is not a sha256 as no hash', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'older\n');
    await writeFile(join(p.dir, COMMANDS_MARKER_FILE), JSON.stringify({ version: '0.4.0', commands: { 'smokejumper-qa.md': 'abc', 'smokejumper-crawl.md': 7 } }));
    expect(outcomes(await run(p, V1))).toEqual([['smokejumper-crawl.md', 'installed', undefined], ['smokejumper-qa.md', 'skipped', 'not-ours']]);
  });
});

describe('commandStatus', () => {
  it('says missing, current, outdated, modified and obsolete, and never lists a file of the user', async () => {
    const p = await project();
    const states = async (files: CommandBundle) => (await commandStatus(files, { root: p.root })).map((s) => [s.file, s.state]);
    expect(await states(V1)).toEqual([['smokejumper-crawl.md', 'missing'], ['smokejumper-qa.md', 'missing']]);

    await run(p, V1);
    expect(await states(V1)).toEqual([['smokejumper-crawl.md', 'current'], ['smokejumper-qa.md', 'current']]);
    expect(await states(V2)).toEqual([['smokejumper-crawl.md', 'current'], ['smokejumper-qa.md', 'outdated']]);

    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'mine\n');
    await writeFile(join(p.dir, 'deploy.md'), 'mine\n');
    expect(await states(V2)).toEqual([['smokejumper-crawl.md', 'current'], ['smokejumper-qa.md', 'modified']]);

    const OLD = bundle({ 'smokejumper-qa.md': 'qa one\n', 'smokejumper-crawl.md': 'crawl one\n', 'smokejumper-review.md': 'review\n' });
    await run(p, OLD, { force: true });
    expect(await states(V1)).toEqual([['smokejumper-crawl.md', 'current'], ['smokejumper-qa.md', 'current'], ['smokejumper-review.md', 'obsolete']]);
  });

  it('says modified for a file with no hash that differs, and for a link to other text', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    await writeFile(join(p.dir, 'smokejumper-qa.md'), 'by hand\n');
    const elsewhere = join(await makeTempDir('sj-cmds-link-'), 'theirs.md');
    await writeFile(elsewhere, 'theirs\n');
    await symlink(elsewhere, join(p.dir, 'smokejumper-crawl.md'));
    expect((await commandStatus(V1, { root: p.root })).map((s) => [s.file, s.state])).toEqual([['smokejumper-crawl.md', 'modified'], ['smokejumper-qa.md', 'modified']]);
  });
});

describe('bundledCommands', () => {
  it('reads commands/<name>.md as smokejumper-<name>.md, sorted, and ignores anything else', async () => {
    const dir = await makeTempDir('sj-cmds-src-');
    await writeFile(join(dir, 'qa.md'), 'qa\n');
    await writeFile(join(dir, 'ai-review.md'), 'review\n');
    await writeFile(join(dir, 'notes.txt'), 'x\n');
    await writeFile(join(dir, 'Bad Name.md'), 'x\n');
    await mkdir(join(dir, 'folder.md'));
    const found = await bundledCommands(dir);
    expect([...found.keys()]).toEqual(['smokejumper-ai-review.md', 'smokejumper-qa.md']);
    expect(found.get('smokejumper-qa.md')?.toString()).toBe('qa\n');
  });

  it('is empty when the folder is missing', async () => {
    expect((await bundledCommands(join(await makeTempDir('sj-cmds-src-'), 'none'))).size).toBe(0);
  });
});

describe('installCommands, a .smokejumper.json that is not a marker of ours (S13)', () => {
  const FOREIGN = '{"mine":true}\n';

  it('is left as it is, the commands are still written, and the result says so; --force replaces it', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    await writeFile(join(p.dir, COMMANDS_MARKER_FILE), FOREIGN);
    const results = await run(p, V1);
    expect(outcomes(results)).toEqual([
      ['smokejumper-crawl.md', 'installed', undefined],
      ['smokejumper-qa.md', 'installed', undefined],
      [COMMANDS_MARKER_FILE, 'skipped', 'foreign-marker'],
    ]);
    expect(await read(p, COMMANDS_MARKER_FILE)).toBe(FOREIGN);
    expect(await read(p, 'smokejumper-qa.md')).toBe('qa one\n');

    const forced = await run(p, V1, { force: true });
    expect(outcomes(forced).map(([file, outcome]) => `${file} ${outcome}`)).toEqual(['smokejumper-crawl.md unchanged', 'smokejumper-qa.md unchanged']);
    expect(await marker(p)).toEqual({ version: '0.4.0', commands: { 'smokejumper-crawl.md': sha('crawl one\n'), 'smokejumper-qa.md': sha('qa one\n') } });
  });

  it('is also left in a dry run, which says it would be skipped', async () => {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    await writeFile(join(p.dir, COMMANDS_MARKER_FILE), FOREIGN);
    expect(outcomes(await run(p, V1, { dryRun: true })).at(-1)).toEqual([COMMANDS_MARKER_FILE, 'skipped', 'foreign-marker']);
    expect(await read(p, COMMANDS_MARKER_FILE)).toBe(FOREIGN);
  });
});

describe('installCommands, a marker read as the run reader reads a file (S17)', () => {
  /** A marker of ours that vouches for the unedited `smokejumper-old.md`, which the bundle no longer holds. */
  const vouching = JSON.stringify({ version: '0.3.0', commands: { 'smokejumper-old.md': sha('old\n') } });
  const NEW = bundle({ 'smokejumper-qa.md': 'qa one\n' });

  async function withOld(marker: (p: Project) => Promise<void>): Promise<Project> {
    const p = await project();
    await mkdir(p.dir, { recursive: true });
    await writeFile(join(p.dir, 'smokejumper-old.md'), 'old\n');
    await marker(p);
    return p;
  }

  it('control: a marker file of ours that vouches for an unedited command removes it', async () => {
    const p = await withOld((q) => writeFile(join(q.dir, COMMANDS_MARKER_FILE), vouching));
    expect(outcomes(await run(p, NEW))).toContainEqual(['smokejumper-old.md', 'removed', undefined]);
  });

  it('a marker that is a link is not read, even when it points at a marker that would vouch', async () => {
    const elsewhere = join(await makeTempDir('sj-cmds-marker-'), 'marker.json');
    await writeFile(elsewhere, vouching);
    const p = await withOld((q) => symlink(elsewhere, join(q.dir, COMMANDS_MARKER_FILE)));
    await run(p, NEW);
    expect(await read(p, 'smokejumper-old.md')).toBe('old\n');
  });

  it('a marker over the size limit is not read', async () => {
    const p = await withOld((q) => writeFile(join(q.dir, COMMANDS_MARKER_FILE), `${vouching}${' '.repeat(2 * 1024 * 1024)}`));
    await run(p, NEW);
    expect(await read(p, 'smokejumper-old.md')).toBe('old\n');
  });

  it('a marker that is a link to /dev/zero is refused at once and reads nothing', async () => {
    const p = await withOld((q) => symlink('/dev/zero', join(q.dir, COMMANDS_MARKER_FILE)));
    await run(p, NEW);
    expect(await read(p, 'smokejumper-old.md')).toBe('old\n');
  });
});
