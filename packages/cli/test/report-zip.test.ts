// `report --zip` (D416): one file of a whole run, for tools people have. The zip is read back with a reader of our own.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { renderJson } from '@smokejumper/report';
import { report } from '../../report/test/helpers';
import { zipRefusal } from '../src/commands/report-zip';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';
import { readZip } from './zip-reader';

const RUN_ID = '20261219-221500-pat-tester-a1b2';
const ZIP = `smokejumper-${RUN_ID}.zip`;
const COPY = `smokejumper-${RUN_ID}.html`;
const TREE = `.smokejumper/runs/${RUN_ID}`;

/** What a run folder holds that goes into a zip. */
const SENT: Readonly<Record<string, Buffer | string>> = {
  'report.html': '<!doctype html><title>the page</title>',
  [COPY]: '<!doctype html><title>the copy</title>',
  'report.json': renderJson(report([], { run: { ...report([]).run, id: RUN_ID } })),
  'summary.md': '# summary\n',
  'junit.xml': '<testsuites/>\n',
  'compare.json': '{}\n',
  'spec-proposals.json': '[]\n',
  'screenshots/index@375.png': randomBytes(2000),
  'requests/index@375.json': '[{"url":"http://localhost:3100/"}]'.repeat(50),
  'snapshots/index@375.yml': '- heading "Ünïcode"\n',
  'lighthouse/index.json': '{}',
  'analysis/pack.md': '# analysis\n',
  'review/answer.json': '{}',
  'drafts/new.md': '# a draft\n',
};

/** What it holds that stays at home. */
const KEPT: Readonly<Record<string, string>> = {
  'llm.jsonl': 'MODEL-PROMPT-SECRET\n',
  'traces/index@375.zip': 'TRACE-SECRET-cookie=1',
  'plan/pack.md': 'PLAN-SECRET\n',
  '.auth/user.json': 'AUTH-SECRET\n',
  'notes.txt': 'NOTES-SECRET\n',
  'screenshots/notes.txt': 'SHOT-NOTES-SECRET\n',
};

async function put(root: string, rel: string, content: Buffer | string): Promise<void> {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), content);
}

async function project(files: Readonly<Record<string, Buffer | string>> = { ...SENT, ...KEPT }) {
  const cwd = await tempProject();
  const dir = join(cwd, TREE);
  for (const [rel, content] of Object.entries(files)) await put(dir, rel, content);
  await writeFile(join(cwd, '.smokejumper/runs/latest.txt'), `${RUN_ID}\n`);
  return { cwd, dir, zip: join(cwd, ZIP) };
}

async function cli(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['report', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const namesIn = async (zip: string): Promise<string[]> => readZip(await readFile(zip)).map((file) => file.name);
const inRun = (rel: string): string => `smokejumper-${RUN_ID}/${rel}`;

describe('report --zip', () => {
  it('writes the run into one zip in the current folder, under one folder named after the run, byte for byte', async () => {
    const { cwd, zip } = await project();

    const result = await cli(cwd, ['--zip']);

    expect(result.code).toBe(0);
    const files = readZip(await readFile(zip));
    expect(files.map((f) => f.name)).toEqual([...Object.keys(SENT), 'README.txt'].map(inRun).sort());
    for (const [rel, content] of Object.entries(SENT)) {
      expect(files.find((f) => f.name === inRun(rel))?.data.equals(Buffer.from(content)), rel).toBe(true);
    }
  });

  it('says the absolute path, the size, and what is not in it', async () => {
    const { cwd, zip } = await project();

    const result = await cli(cwd, ['--zip']);

    const size = (await stat(zip)).size;
    expect(result.stdout).toContain(`zip: ${zip}\n`);
    expect(result.stdout).toContain(`size: ${(size / 1000).toFixed(0)} KB, ${Object.keys(SENT).length + 1} files\n`);
    expect(result.stdout).toContain('not in it: .auth/, llm.jsonl, notes.txt, plan/, screenshots/notes.txt, traces/\n');
    expect(result.stderr).toBe('');
  });

  it('marks names as UTF-8, keeps the date of each file, gives plain file rights and stores a picture as it is', async () => {
    const { cwd, dir, zip } = await project();
    const changed = new Date(2025, 2, 4, 5, 6, 8);
    await utimes(join(dir, 'summary.md'), changed, changed);

    await cli(cwd, ['--zip']);

    const files = readZip(await readFile(zip));
    expect(files.every((f) => (f.flags & 0x0800) !== 0 && f.unixMode === 0o100644)).toBe(true);
    expect(files.find((f) => f.name === inRun('summary.md'))?.date).toEqual(changed);
    expect(files.find((f) => f.name === inRun('screenshots/index@375.png'))?.method).toBe(0);
    expect(files.find((f) => f.name === inRun('requests/index@375.json'))?.method).toBe(8);
  });

  it('passes unzip -t, when unzip is installed', async (context) => {
    const { cwd, zip } = await project();
    await cli(cwd, ['--zip']);
    const tested = await promisify(execFile)('unzip', ['-t', zip]).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (tested === null) return context.skip();
    expect(tested.stdout).toContain('No errors detected');
  });

  it.each(['drafts/new.md', 'review/answer.json', 'analysis/answer.json'])('masks a secret in %s, which a model or an agent wrote and nothing masked', async (rel) => {
    const { cwd, zip } = await project({ 'report.html': 'page', [rel]: '{"note":"/cb?token=sk9x-planted"}' });

    await cli(cwd, ['--zip']);

    expect(readZip(await readFile(zip)).find((f) => f.name === inRun(rel))?.data.toString('utf8')).toBe('{"note":"/cb?token=REDACTED"}');
  });

  it('never follows a symbolic link, to a file or to a folder', async () => {
    const { cwd, dir, zip } = await project({ 'report.html': 'page' });
    const outside = await tempProject();
    await put(outside, 'secret.json', 'OUTSIDE-SECRET');
    await symlink(join(outside, 'secret.json'), join(dir, 'summary.md'));
    await symlink(outside, join(dir, 'requests'));

    const result = await cli(cwd, [dir, '--zip']);

    expect(result.code).toBe(0);
    expect(await namesIn(zip)).toEqual([inRun('README.txt'), inRun('report.html')]);
    expect(result.stdout).toContain('not in it: requests, summary.md\n');
  });

  it('takes in a file over the limit of a file that is read whole', async () => {
    const big = Buffer.alloc(21 * 1024 * 1024, 'a');
    const { cwd, zip } = await project({ 'report.html': 'page', 'requests/big.json': big });

    await cli(cwd, ['--zip']);

    expect(readZip(await readFile(zip)).find((f) => f.name === inRun('requests/big.json'))?.data.length).toBe(big.length);
  });

  it('leaves out, by name, a file it has to mask that is over the limit of a file that is read whole', async () => {
    const { cwd, zip } = await project({ 'report.html': 'page', 'review/answer.json': Buffer.alloc(21 * 1024 * 1024, 'a') });

    const result = await cli(cwd, ['--zip']);

    expect(result.code).toBe(0);
    expect(await namesIn(zip)).toEqual([inRun('README.txt'), inRun('report.html')]);
    expect(result.stdout).toContain('not in it: review/answer.json\n');
  });

  it('adds the traces with --with-traces, and warns what they hold before it writes', async () => {
    const { cwd, zip } = await project();

    const result = await cli(cwd, ['--zip', '--with-traces']);

    expect(await namesIn(zip)).toContain(inRun('traces/index@375.zip'));
    expect(result.stderr).toBe(
      'warning: a browser trace holds the sign-in of the test session (cookies and authorization headers). Whoever gets this zip can use that session. Send it only to someone who may use that account.\n',
    );
    expect(result.stdout).not.toContain('traces/');
  });

  it('puts a README.txt of five lines in, that says what to open first and what the zip holds', async () => {
    const { cwd, zip } = await project();

    await cli(cwd, ['--zip']);

    const text = readZip(await readFile(zip)).find((f) => f.name === inRun('README.txt'))?.data.toString('utf8');
    expect(text).toBe(
      [
        'Open report.html first: it is the whole report, with the pictures in screenshots/.',
        `To send one file and not the zip, send ${COPY}: the pictures and logs are inside it.`,
        'report.json is the same result for a program, summary.md the short text.',
        'The pictures and logs show the screens of the app and what its pages said.',
        'Browser traces and model logs are not in this zip.',
        '',
      ].join('\r\n'),
    );
  });

  it('refuses to write over a file, and writes over it with --force', async () => {
    const { cwd, zip } = await project();
    await writeFile(zip, 'mine');

    const refused = await cli(cwd, ['--zip']);

    expect(refused.code).toBe(2);
    expect(refused.stderr).toBe(`error: ${zip} is there already; add --force to write over it, or name another file: --zip <file>\n`);
    expect(await readFile(zip, 'utf8')).toBe('mine');
    expect((await cli(cwd, ['--zip', '--force'])).code).toBe(0);
    expect(await namesIn(zip)).toContain(inRun('report.html'));
    expect((await readdir(cwd)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('writes to the file that --zip names, from the current folder', async () => {
    const { cwd } = await project();

    const result = await cli(cwd, ['latest', '--zip', 'out.zip']);

    expect(result.code).toBe(0);
    expect(await namesIn(join(cwd, 'out.zip'))).toContain(inRun('report.html'));
  });

  it('prints { file, bytes, files, leftOut } with --json', async () => {
    const { cwd, zip } = await project();

    const result = await cli(cwd, ['--zip', '--json']);

    expect(JSON.parse(result.stdout)).toEqual({
      file: zip,
      bytes: (await stat(zip)).size,
      files: Object.keys(SENT).length + 1,
      leftOut: ['.auth/', 'llm.jsonl', 'notes.txt', 'plan/', 'screenshots/notes.txt', 'traces/'],
    });
  });

  it.each([
    ['a run given after --zip', ['--zip', 'latest'], 'error: --zip takes a file that ends in .zip, got "latest"; to name the run, write it first: smokejumper report latest --zip\n'],
    ['--force without --zip', ['--force'], 'error: --force works only with --zip\n'],
    ['--with-traces without --zip', ['--with-traces'], 'error: --with-traces works only with --zip\n'],
    ['--json without --zip', ['--json'], 'error: --json works only with --zip\n'],
    ['--print with --zip', ['--zip', '--print'], 'error: --print and --zip cannot go together: --zip prints the path of the zip\n'],
  ])('refuses %s', async (_what, args, message) => {
    const { cwd } = await project();

    const result = await cli(cwd, args);

    expect(result.code).toBe(2);
    expect(result.stderr).toBe(message);
    expect((await readdir(cwd)).filter((name) => name.endsWith('.zip'))).toEqual([]);
  });

  it('refuses a run with more files or more bytes than a zip without zip64 can hold', () => {
    const limits = { maxFiles: 2, maxBytes: 100 };

    expect(zipRefusal([{ size: 50 }, { size: 50 }], limits)).toBeNull();
    expect(zipRefusal([{ size: 1 }, { size: 1 }, { size: 1 }], limits)).toBe('the run holds 3 files, and a zip here takes at most 2');
    expect(zipRefusal([{ size: 101 }], limits)).toBe('the run holds 101 bytes, and a zip here takes at most 100 bytes');
  });
});
