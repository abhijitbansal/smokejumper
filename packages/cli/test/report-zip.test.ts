// `report --zip` (D416): one file of a whole run, for tools people have. The zip is read back with a reader of our own.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, readdir, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { zipRefusal } from '../src/commands/report-zip';
import { cli, COPY, filesIn, inRun, namesIn, project as baseProject, put, REPORT_JSON, ZIP } from './report-zip-helpers';
import { tempProject, configYaml } from './helpers';
import { heldFiles } from './share-copy-helpers';

/** What a run folder holds that goes into a zip as it is: a clean file of the tool comes out byte for byte. */
const AS_IS: Readonly<Record<string, Buffer | string>> = {
  'report.json': REPORT_JSON,
  'summary.md': '# summary\n',
  'junit.xml': '<testsuites/>\n',
  'spec-proposals.json': '[]\n',
  'screenshots/index@375.png': randomBytes(2000),
  'requests/index@375.json': `${JSON.stringify([{ url: 'http://localhost:3100/' }], null, 2)}\n`,
  'snapshots/index@375.yml': '- heading "Ünïcode"\n',
  'lighthouse/index.json': '{}\n',
  'analysis/pack.md': '# analysis\n',
  'review/answer.json': '{}\n',
  'drafts/new.md': '# a draft\n',
};
/** The two pages: they are drawn again from `report.json`, so what the folder holds of them is not what the zip holds. */
const PAGES: Readonly<Record<string, string>> = { 'report.html': '<!doctype html><title>the page</title>', [COPY]: '<!doctype html><title>the copy</title>' };
const SENT = { ...AS_IS, ...PAGES };

/** What it holds that stays at home. */
const KEPT: Readonly<Record<string, string>> = {
  'llm.jsonl': 'MODEL-PROMPT-SECRET\n',
  // names the run it was compared with
  'compare.json': 'OTHER-RUN-SECRET\n',
  'traces/index@375.zip': 'TRACE-SECRET-cookie=1',
  'plan/pack.md': 'PLAN-SECRET\n',
  '.auth/user.json': 'AUTH-SECRET\n',
  'notes.txt': 'NOTES-SECRET\n',
  'screenshots/notes.txt': 'SHOT-NOTES-SECRET\n',
};

const project = (files: Readonly<Record<string, Buffer | string>> = { ...SENT, ...KEPT }) => baseProject(files);

describe('report --zip and the other runs of the folder', () => {
  const OTHER_RUN = '20261201-090000-pat-tester-ffff';
  const own = JSON.parse(REPORT_JSON) as Record<string, unknown>;
  const scanned = (stats: Record<string, unknown>): string => JSON.stringify({ ...own, analysisStats: { computedAt: '2026-12-19T22:16:00.000Z', passes: 3, flags: 0, ...stats } });

  it.each([
    ['the run it was compared with', { comparedWith: OTHER_RUN }],
    ['a run that could not be read', { compareNote: `the earlier run ${OTHER_RUN} could not be read` }],
  ])('names no other run: not in compare.json, the report, the pages or the statistics of %s', async (_name, stats) => {
    const { cwd, zip } = await project({ 'report.json': scanned(stats), 'compare.json': `{"schemaVersion":1,"with":"${OTHER_RUN}"}\n`, [COPY]: 'a copy' });

    const result = await cli(cwd, ['--zip']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('not in it: compare.json');
    const files = await filesIn(zip);
    expect(files.map((f) => f.name)).toContain(inRun('report.json'));
    expect(files.filter((f) => f.data.includes(OTHER_RUN)).map((f) => f.name)).toEqual([]);
    const copy = files.find((f) => f.name === inRun(COPY))?.data.toString('utf8') ?? '';
    expect(heldFiles(copy).get('report.json')?.toString('utf8')).not.toContain(OTHER_RUN);
  });
});

describe('report --zip and the places of the texts', () => {
  it('leaves them at home and does not speak of them, and still names any other file of that folder', async () => {
    const { cwd, zip } = await project({ ...SENT, 'snapshots/index@375.places.json': '{"texts":[]}', 'snapshots/other.json': '{}' });
    const result = await cli(cwd, ['--zip']);
    expect(result.stdout).toContain('not in it: snapshots/other.json\n');
    expect((await filesIn(zip)).map((f) => f.name).filter((name) => name.includes('snapshots/'))).toEqual([inRun('snapshots/index@375.yml')]);
  });
});

describe('report --zip', () => {
  it('writes the run into one zip in the current folder, under one folder named after the run, a clean file byte for byte', async () => {
    const { cwd, zip } = await project();

    const result = await cli(cwd, ['--zip']);

    expect(result.code).toBe(0);
    const files = await filesIn(zip);
    expect(files.map((f) => f.name)).toEqual([...Object.keys(SENT), 'README.txt'].map(inRun).sort());
    for (const [rel, content] of Object.entries(AS_IS)) {
      expect(files.find((f) => f.name === inRun(rel))?.data.equals(Buffer.from(content)), rel).toBe(true);
    }
  });

  it('says the absolute path, the size, what is not in it, and that it shows the screens of the app', async () => {
    const { cwd, zip } = await project();

    const result = await cli(cwd, ['--zip']);

    const size = (await stat(zip)).size;
    expect(result.stdout).toContain(`zip: ${zip}\n`);
    expect(result.stdout).toContain(`size: ${(size / 1000).toFixed(0)} KB, ${Object.keys(SENT).length + 1} files\n`);
    expect(result.stdout).toContain('not in it: .auth/, compare.json, llm.jsonl, notes.txt, plan/, screenshots/notes.txt, traces/\n');
    expect(result.stderr).toBe('note: this zip shows the screens of your app. Look at it before you send it.\n');
  });

  it('marks names as UTF-8, keeps the date of each file, gives plain file rights and stores a picture as it is', async () => {
    const { cwd, dir, zip } = await project();
    const changed = new Date(2025, 2, 4, 5, 6, 8);
    await utimes(join(dir, 'summary.md'), changed, changed);

    await cli(cwd, ['--zip']);

    const files = await filesIn(zip);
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
    const { cwd, zip } = await project({ [rel]: rel.endsWith('.json') ? '{"note":"/cb?token=sk9x-planted"}' : 'a note: /cb?token=sk9x-planted\n' });

    await cli(cwd, ['--zip']);

    const text = (await filesIn(zip)).find((f) => f.name === inRun(rel))?.data.toString('utf8');
    expect(text).toBe(rel.endsWith('.json') ? '{"note":"/cb?token=REDACTED"}' : 'a note: /cb?token=REDACTED\n');
  });

  it('draws its pages without the Compare of other runs of the same folder, which are not the receiver\'s to see (U14)', async () => {
    const { cwd, zip } = await project();

    await cli(cwd, ['--zip']);

    const page = (await filesIn(zip)).find((f) => f.name === inRun('report.html'))?.data.toString('utf8') ?? '';
    expect(page).toContain('This page was drawn without a comparison, so it shows no earlier run.');
    expect(page).not.toContain('No earlier run of this group or address was found.');
  });

  it('never follows a symbolic link, to a file or to a folder', async () => {
    const { cwd, dir, zip } = await project({ 'report.html': 'page' });
    const outside = await tempProject();
    await put(outside, 'secret.json', 'OUTSIDE-SECRET');
    await symlink(join(outside, 'secret.json'), join(dir, 'summary.md'));
    await symlink(outside, join(dir, 'requests'));

    const result = await cli(cwd, [dir, '--zip']);

    expect(result.code).toBe(0);
    expect(await namesIn(zip)).toEqual([inRun('README.txt'), inRun('report.html'), inRun('report.json')]);
    expect(result.stdout).toContain('not in it: requests, summary.md\n');
  });

  it('says nothing about traces with --with-traces when the run has none', async () => {
    const { cwd } = await project({ 'report.json': REPORT_JSON });

    const result = await cli(cwd, ['--zip', '--with-traces']);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('note: this zip shows the screens of your app. Look at it before you send it.\n');
  });

  it.each([
    ['a run of this project', true],
    ['a run folder from another place', false],
  ])('takes the specs and perf settings of this folder only for %s', async (_name, ofThisProject) => {
    const route = '/shop/route-1';
    const purpose = 'PURPOSE-OF-THIS-FOLDER';
    const page = { route, url: `http://localhost:3100${route}`, viewport: 375, kind: 'page', status: 200, durationMs: 900, metrics: {} };
    const json = JSON.stringify({ ...(JSON.parse(REPORT_JSON) as object), pages: [page] });
    const { cwd, dir } = await project({ 'report.json': json, [COPY]: 'the copy' });
    await put(cwd, 'smokejumper.config.yaml', configYaml({ baseURL: 'http://localhost:3100', perf: { gateBudgets: true } }));
    await put(cwd, 'smokejumper/specs/shop.md', `---\nroute: ${route}\npurpose: ${purpose}\nstatus: approved\n---\n`);
    let run = dir;
    if (!ofThisProject) {
      run = join(await tempProject(), 'downloaded');
      await put(run, 'report.json', json);
      await put(run, 'report.html', 'a page');
      await put(run, COPY, 'the copy');
    }

    const result = await cli(cwd, [run, '--zip']);

    expect(result.code).toBe(0);
    const made = (await readdir(cwd)).find((name) => name.endsWith('.zip')) as string;
    // every page of the zip: report.html and the copy to send
    const drawn = (await filesIn(join(cwd, made))).filter((f) => f.name.endsWith('.html')).map((f) => f.data.toString('utf8'));
    expect(drawn.length).toBe(2);
    expect(drawn.map((html) => [html.includes(purpose), html.includes('perf.gateBudgets is on')])).toEqual(drawn.map(() => [ofThisProject, ofThisProject]));
  });

  it('adds the traces with --with-traces, and warns what they hold before it writes', async () => {
    const { cwd, zip } = await project();

    const result = await cli(cwd, ['--zip', '--with-traces']);

    expect(await namesIn(zip)).toContain(inRun('traces/index@375.zip'));
    expect(result.stderr).toBe(
      'warning: a browser trace holds the sign-in of the test session (cookies and authorization headers). Whoever gets this zip can use that session. Send it only to someone who may use that account.\n' +
        'note: this zip shows the screens of your app. Look at it before you send it.\n',
    );
    expect(result.stdout).not.toContain('traces/');
  });

  it('puts a README.txt of five lines in, that says what to open first and what the zip holds', async () => {
    const { cwd, zip } = await project();

    await cli(cwd, ['--zip']);

    const text = (await filesIn(zip)).find((f) => f.name === inRun('README.txt'))?.data.toString('utf8');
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

  it('prints { file, bytes, files, leftOut } with --json, and nothing else on stdout', async () => {
    const { cwd, zip } = await project();

    const result = await cli(cwd, ['--zip', '--json']);

    expect(JSON.parse(result.stdout)).toEqual({
      file: zip,
      bytes: (await stat(zip)).size,
      files: Object.keys(SENT).length + 1,
      leftOut: ['.auth/', 'compare.json', 'llm.jsonl', 'notes.txt', 'plan/', 'screenshots/notes.txt', 'traces/'],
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

  it('is named by the run id when the file is not named', async () => {
    const { cwd } = await project();

    await cli(cwd, ['--zip']);

    expect((await readdir(cwd)).filter((name) => name.endsWith('.zip'))).toEqual([ZIP]);
  });
});
