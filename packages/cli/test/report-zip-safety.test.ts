// `report --zip` takes a run folder as input (D270): what a hostile, old or edited folder holds must not reach the zip, and the
// command must not change the folder or leave half a zip behind.
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderJson } from '@smokejumper/report';
import { finding as reported, report } from '../../report/test/helpers';
import { runReportZip } from '../src/commands/report-zip';
import { fakeIo } from './fake-io';
import { heldFiles } from './share-copy-helpers';
import { tempProject } from './helpers';
import { cli, COPY, filesIn, inRun, namesIn, project, put, REPORT_JSON, RUN_ID, TREE, ZIP } from './report-zip-helpers';

const SECRET = 'PLANTEDSECRET1';
const LEAK = `/cb?access_token=${SECRET}`;

/** Every file of a folder, by path: its bytes and its date, so that a change of either shows. */
async function snapshotOf(dir: string, rel = ''): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
    const path = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) Object.assign(found, await snapshotOf(dir, path));
    else found[path] = `${createHash('sha256').update(await readFile(join(dir, path))).digest('hex')} ${(await lstat(join(dir, path))).mtimeMs}`;
  }
  return found;
}

describe('report --zip, a run folder that is input', () => {
  it('masks a secret in every text file of the zip, which only a write of this version had masked', async () => {
    const leaky = renderJson(report([], { run: { ...report([]).run, id: RUN_ID }, warnings: [`could not open ${LEAK}`] }));
    const planted: Record<string, string> = {
      'report.json': leaky,
      'summary.md': `# summary\nsee ${LEAK}\n`,
      'junit.xml': `<testsuites name="${LEAK}"/>\n`,
      'spec-proposals.json': `["${LEAK}"]\n`,
      'requests/a@375.json': `[{"url":"${LEAK}"}]\n`,
      'snapshots/a@375.yml': `- link "${LEAK}"\n`,
      'lighthouse/a.json': `{"u":"${LEAK}"}\n`,
      'analysis/pack.md': `see ${LEAK}\n`,
      'review/answer.json': `{"u":"${LEAK}"}\n`,
      'drafts/new.md': `see ${LEAK}\n`,
    };
    const { cwd, zip } = await project(planted);

    expect((await cli(cwd, ['--zip'])).code).toBe(0);

    const files = await filesIn(zip);
    for (const rel of Object.keys(planted)) {
      const text = files.find((f) => f.name === inRun(rel))?.data.toString('utf8');
      expect(text, rel).toContain('access_token=REDACTED');
      expect(text, rel).not.toContain(SECRET);
    }
    expect(files.filter((f) => f.data.toString('latin1').includes(SECRET)).map((f) => f.name)).toEqual([]);
  });

  it('names the files of the run without the folder of this machine, in the pack and in a picture job', async () => {
    const { cwd, dir, zip } = await project({});
    await put(dir, 'review/visual-1.md', `- screen: ${dir}/screenshots/home@375.png\n`);
    await put(dir, 'review/pack.json', `${JSON.stringify({ runDir: dir }, null, 2)}\n`);
    expect((await cli(cwd, ['--zip'])).code).toBe(0);
    const text = async (rel: string) => (await filesIn(zip)).find((file) => file.name === inRun(rel))?.data.toString('utf8');
    expect(await text('review/visual-1.md')).toBe('- screen: ./screenshots/home@375.png\n');
    expect(await text('review/pack.json')).toBe(`${JSON.stringify({ runDir: '.' }, null, 2)}\n`);
  });

  it('names no folder of this machine in the report and its pages, where a reader or a warning wrote one', async () => {
    const { cwd, dir, zip } = await project({ [COPY]: 'old copy' });
    const inHome = join(homedir(), 'a & b', 'shop.config.yaml');
    const base = report([]);
    const finding = { route: '/', severity: 'medium', confidence: 'high', category: 'visual', title: 'Cut off', detail: 'd', evidence: `${dir}/screenshots/home@375.png shows it` };
    const own = { ...base, run: { ...base.run, id: RUN_ID }, findings: [reported({ details: { files: { [inHome]: 1 } } })], warnings: [`could not read ${inHome}`], review: { reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z', kind: 'pages', findings: [finding] } };
    await put(dir, 'report.json', JSON.stringify(own));
    expect((await cli(cwd, ['--zip'])).code).toBe(0);
    const texts = (await filesIn(zip)).map((f) => [f.name, f.data.toString('utf8')] as const);
    for (const [name, text] of texts) {
      expect(text, name).not.toContain(dir);
      expect(text, name).not.toContain(homedir());
    }
    const stored = JSON.parse(texts.find(([name]) => name === inRun('report.json'))?.[1] ?? '') as { warnings: string[]; review: { findings: Array<{ evidence: string }> } };
    expect([stored.warnings[0], stored.review.findings[0]?.evidence]).toEqual(['could not read ~/a & b/shop.config.yaml', './screenshots/home@375.png shows it']);
    const copy = texts.find(([name]) => name === inRun(COPY))?.[1] ?? '';
    expect(heldFiles(copy).get('report.json')?.toString('utf8')).not.toContain(homedir());
  });

  it('names no project folder that lies outside the home folder', async () => {
    const { cwd, zip, dir } = await project({});
    const named = await realpath(cwd);
    const base = report([]);
    await put(dir, 'report.json', JSON.stringify({ ...base, run: { ...base.run, id: RUN_ID }, warnings: [`could not read ${join(cwd, 'shop.config.yaml')}`, `no file ${named}/app.ts`] }));
    expect((await cli(cwd, ['--zip'])).code).toBe(0);
    const files = await filesIn(zip);
    const stored = JSON.parse(files.find((f) => f.name === inRun('report.json'))?.data.toString('utf8') ?? '') as { warnings: string[] };
    expect(stored.warnings).toEqual(['could not read [project]/shop.config.yaml', 'no file [project]/app.ts']);
    for (const file of files) expect(file.data.toString('utf8'), file.name).not.toContain(cwd);
  });

  /** A run whose report has these warnings, in the project at `root`. */
  async function runAt(root: string, warnings: string[]): Promise<string> {
    const base = report([]);
    const dir = join(root, TREE);
    await put(dir, 'report.json', JSON.stringify({ ...base, run: { ...base.run, id: RUN_ID }, warnings }));
    await put(dir, 'report.html', 'a page');
    await put(root, '.smokejumper/runs/latest.txt', `${RUN_ID}\n`);
    return dir;
  }

  const warningsIn = async (zip: string): Promise<string[]> => (JSON.parse((await filesIn(zip)).find((f) => f.name === inRun('report.json'))?.data.toString('utf8') ?? '') as { warnings: string[] }).warnings;

  it('names no folder of the repository around the project, as the other packages of a monorepo are', async () => {
    const repo = await tempProject({ '.git/HEAD': 'ref: refs/heads/main\n' });
    const web = join(repo, 'apps/web');
    await runAt(web, [`no file ${repo}/packages/ui/button.tsx`, `no file ${web}/app.ts`]);
    expect((await cli(web, ['--zip'])).code).toBe(0);
    expect(await warningsIn(join(web, ZIP))).toEqual(['no file [project]/packages/ui/button.tsx', 'no file [project]/app.ts']);
  });

  it('names no folder of the project that the run lies in, when the command stands in another', async () => {
    const [here, theirs] = [await tempProject(), await tempProject()];
    const dir = await runAt(theirs, [`no file ${theirs}/app.ts`]);
    expect((await cli(here, [dir, '--zip'])).code).toBe(0);
    expect(await warningsIn(join(here, ZIP))).toEqual(['no file [project]/app.ts']);
  });

  it('names no folder of the repository around the project that the run lies in either', async () => {
    const [here, theirs] = [await tempProject(), await tempProject({ '.git/HEAD': 'ref: refs/heads/main\n' })];
    const dir = await runAt(join(theirs, 'apps/web'), [`no file ${theirs}/packages/ui/button.tsx`]);
    expect((await cli(here, [dir, '--zip'])).code).toBe(0);
    expect(await warningsIn(join(here, ZIP))).toEqual(['no file [project]/packages/ui/button.tsx']);
  });

  it('leaves a project folder that a page of the app begins with, and says so in one line', async () => {
    const { cwd, dir, zip } = await project({});
    const route = `${cwd}/settings`;
    const base = report([reported({ route })]);
    await put(dir, 'report.json', JSON.stringify({ ...base, run: { ...base.run, id: RUN_ID } }));
    const { code, stderr } = await cli(cwd, ['--zip']);
    expect(code).toBe(0);
    const stored = JSON.parse((await filesIn(zip)).find((f) => f.name === inRun('report.json'))?.data.toString('utf8') ?? '') as { findings: Array<{ route: string }> };
    expect(stored.findings[0]?.route).toBe(route);
    expect(stderr.split('\n').filter((line) => line.includes(cwd))).toEqual([`warning: left as it is written, since a page of your app has the same address: ${cwd}`]);
  });

  // the copy holds its logs packed, where no search of the finished file sees into them
  it('names no folder of this machine in the logs and page texts that the copy holds', async () => {
    const { cwd, dir, zip } = await project({ [COPY]: 'old copy' });
    const base = report([]);
    const shown = { route: '/', url: 'http://localhost:3100/', viewport: 375, kind: 'page', status: 200, durationMs: 9, metrics: { lcpMs: 1, cls: 0, inpMs: null, ttfbMs: 5 }, requestLog: 'requests/a@375.json', snapshot: 'snapshots/a@375.yml' };
    await put(dir, 'report.json', JSON.stringify({ ...base, run: { ...base.run, id: RUN_ID }, pages: [shown] }));
    await put(dir, 'requests/a@375.json', JSON.stringify([{ url: `http://localhost:3100/@fs${homedir()}/shop/app.js`, failure: `ENOENT ${homedir()}/shop/app.js` }]));
    await put(dir, 'snapshots/a@375.yml', `- text: Error in ${dir}/app.tsx\n`);
    expect((await cli(cwd, ['--zip'])).code).toBe(0);
    const files = await filesIn(zip);
    const held = heldFiles(files.find((f) => f.name === inRun(COPY))?.data.toString('utf8') ?? '');
    expect(JSON.parse(held.get('requests/a@375.json')?.toString('utf8') ?? '')).toEqual([{ url: 'http://localhost:3100/@fs~/shop/app.js', failure: 'ENOENT ~/shop/app.js' }]);
    expect(held.get('snapshots/a@375.yml')?.toString('utf8')).toBe('- text: Error in ./app.tsx\n');
    for (const [name, bytes] of [...held, ...files.map((f) => [f.name, f.data] as const)]) expect(bytes.toString('utf8'), name).not.toContain(homedir());
  });

  it('draws report.html and the copy again from the redacted report.json, never taking the pages that the folder holds', async () => {
    const { cwd, zip } = await project({ 'report.html': `<script>alert('planted-page')</script>${LEAK}`, [COPY]: `<script>alert('planted-copy')</script>${LEAK}` });

    expect((await cli(cwd, ['--zip'])).code).toBe(0);

    const files = await filesIn(zip);
    const page = files.find((f) => f.name === inRun('report.html'))?.data.toString('utf8') ?? '';
    const copy = files.find((f) => f.name === inRun(COPY))?.data.toString('utf8') ?? '';
    expect(page).toContain('<title>');
    expect(page).toContain(`<a class="send-open" href="${COPY}">`);
    expect(copy).toContain('data-sc-file="report.json"');
    expect(heldFiles(copy).get('report.json')?.toString('utf8')).toBe(REPORT_JSON);
    for (const text of [page, copy]) {
      expect(text).not.toContain('planted-');
      expect(text).not.toContain(SECRET);
    }
  });

  it('changes nothing in the run folder, not a byte and not a date', async () => {
    const { cwd, dir } = await project({ [COPY]: 'old copy', 'requests/a@375.json': `[{"url":"${LEAK}"}]\n`, 'summary.md': 'x\n' });
    const before = await snapshotOf(dir);

    expect((await cli(cwd, ['--zip'])).code).toBe(0);

    expect(await snapshotOf(dir)).toEqual(before);
    expect(Object.keys(before)).toContain('requests/a@375.json');
  });

  it('refuses a run whose report.json is not valid JSON, with the message report gives, and writes no zip', async () => {
    const { cwd, dir } = await project({ 'report.json': '{ not json' });

    const result = await cli(cwd, ['--zip']);

    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${join(dir, 'report.json')} is not valid JSON (line 1, column 3)\n`);
    expect((await readdir(cwd)).filter((name) => name.endsWith('.zip'))).toEqual([]);
  });

  it('refuses a run with no report.json, and one whose report.json does not match the schema', async () => {
    const missing = await project({});
    await writeFile(join(missing.dir, 'report.json'), '{}');
    const wrong = await cli(missing.cwd, ['--zip']);
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toContain('report.json does not match the report schema');

    const none = await project({});
    await rm(join(none.dir, 'report.json'));
    const result = await cli(none.cwd, ['--zip']);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: no report.json in ${none.dir}\n`);
  });
});

describe('report --zip, a text file that the mask would cut', () => {
  const LIMIT = 8_000_000;

  it('leaves out, by name, a text file over what the mask searches, and keeps one of exactly that size whole', async () => {
    const { cwd, zip } = await project({ 'analysis/at.md': Buffer.alloc(LIMIT, 'a'), 'analysis/over.md': Buffer.alloc(LIMIT + 1, 'a'), 'requests/big.json': Buffer.alloc(21 * 1024 * 1024, 'a') });

    const result = await cli(cwd, ['--zip']);

    expect(result.code).toBe(0);
    expect(await namesIn(zip)).toEqual([inRun('README.txt'), inRun('analysis/at.md'), inRun('report.html'), inRun('report.json')]);
    const kept = (await filesIn(zip)).find((f) => f.name === inRun('analysis/at.md'))?.data;
    expect(kept?.length).toBe(LIMIT);
    expect(result.stdout).toContain('not in it: analysis/over.md, requests/big.json\n');
  });
});

describe('report --zip, the date of a file', () => {
  it('clamps a date after 2107 to the last day the zip format has, and a date before 1980 to its first', async () => {
    const { cwd, dir, zip } = await project({ 'summary.md': 'a\n', 'junit.xml': 'b\n' });
    await utimes(join(dir, 'summary.md'), new Date(2150, 5, 6, 7, 8, 10), new Date(2150, 5, 6, 7, 8, 10));
    await utimes(join(dir, 'junit.xml'), new Date(1970, 5, 6, 7, 8, 10), new Date(1970, 5, 6, 7, 8, 10));

    const result = await cli(cwd, ['--zip']);

    expect(result.code).toBe(0);
    const files = await filesIn(zip);
    expect(files.find((f) => f.name === inRun('summary.md'))?.date).toEqual(new Date(2107, 11, 31, 23, 59, 58));
    expect(files.find((f) => f.name === inRun('junit.xml'))?.date).toEqual(new Date(1980, 0, 1, 0, 0, 0));
  });
});

describe('report --zip, names that another system cannot take', () => {
  const REFUSED = [
    'requests/CON.json',
    'requests/nul.json',
    'requests/Com1.json',
    'requests/aux.log.json',
    'requests/a|b.json',
    'requests/q?.json',
    'requests/s*.json',
    'requests/a"b.json',
    'requests/a<b>.json',
    'snapshots/x\u202Ey.yml',
    'snapshots/zero\u200Bwidth.yml',
  ];

  it('leaves out, by name, a file with a character or a reserved name of Windows, or a format character', async () => {
    const files = Object.fromEntries([...REFUSED, 'requests/con@375.json', 'requests/index@375.json'].map((rel) => [rel, '[]\n']));
    const { cwd, zip } = await project(files);

    const result = await cli(cwd, ['--zip']);

    expect(result.code).toBe(0);
    const names = await namesIn(zip);
    expect(names).toContain(inRun('requests/con@375.json')); // control: a name that only starts like a device is kept
    expect(names).toContain(inRun('requests/index@375.json'));
    for (const rel of REFUSED) expect(names, rel).not.toContain(inRun(rel));
    const shown = result.stdout.split('\n').find((line) => line.startsWith('not in it: ')) ?? '';
    expect(shown.endsWith(', and 3 more')).toBe(true); // eleven names are left out, and eight are shown
  });

  it('prints such a name without the control that makes it read backwards', async () => {
    const { cwd } = await project({ 'snapshots/x\u202Ey.yml': '- a\n' });

    const result = await cli(cwd, ['--zip']);

    expect(result.stdout).toContain('not in it: snapshots/xy.yml\n');
  });

  it('prints such a name escaped in --json, and it reads back as the real name', async () => {
    const { cwd } = await project({ 'snapshots/x\u202Ey.yml': '- a\n' });

    const result = await cli(cwd, ['--zip', '--json']);

    expect(result.stdout).not.toMatch(/[\u202a-\u202e]/);
    expect(result.stdout).toContain('x\\u202ey.yml');
    expect((JSON.parse(result.stdout) as { leftOut: string[] }).leftOut).toEqual(['snapshots/x\u202Ey.yml']);
  });
});

describe('report --zip, writing the file', () => {
  const entries = async (cwd: string): Promise<string[]> => (await readdir(cwd)).filter((name) => name.endsWith('.zip') || name.endsWith('.tmp') || name.startsWith('.smokejumper-zip')).sort();

  it('refuses a dangling link at the name, without --force, and leaves the link as it was', async () => {
    const { cwd, zip } = await project({});
    await symlink(join(cwd, 'nowhere.zip'), zip);

    const result = await cli(cwd, ['--zip']);

    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${zip} is there already; add --force to write over it, or name another file: --zip <file>\n`);
    expect((await lstat(zip)).isSymbolicLink()).toBe(true);
    expect(await entries(cwd)).toEqual([`smokejumper-${RUN_ID}.zip`]); // no zip made at the other end of the link, no temporary file left
  });

  it('with --force replaces a link at the name by the zip, and writes nothing through it', async () => {
    const { cwd, zip } = await project({});
    const elsewhere = join(await tempProject(), 'mine.txt');
    await writeFile(elsewhere, 'mine');
    await symlink(elsewhere, zip);

    const result = await cli(cwd, ['--zip', '--force']);

    expect(result.code).toBe(0);
    expect((await lstat(zip)).isFile()).toBe(true);
    expect(await readFile(elsewhere, 'utf8')).toBe('mine');
    expect(await namesIn(zip)).toContain(inRun('report.json'));
    expect(await entries(cwd)).toEqual([`smokejumper-${RUN_ID}.zip`]);
  });

  it('leaves no zip and no temporary file when it is stopped before it starts to write', async () => {
    const { cwd, dir } = await project({});
    const f = fakeIo(cwd);
    const stop = new AbortController();
    stop.abort();

    const code = await runReportZip(
      { ok: true, runsDir: join(cwd, '.smokejumper/runs'), dir, id: RUN_ID, name: null, ref: RUN_ID },
      { zip: true, signal: stop.signal },
      f.io,
    );

    expect(code).toBe(2);
    expect(f.stderr()).toBe('error: stopped by a signal; no zip was written\n');
    expect(await entries(cwd)).toEqual([]);
  });
});

describe('report --zip, a signed-in run', () => {
  it('says in stronger words that the zip shows what the signed-in session saw', async () => {
    const base = report([], { run: { ...report([]).run, id: RUN_ID, httpAccess: true as const } });
    const { cwd } = await project({ 'report.json': renderJson(base) });

    const result = await cli(cwd, ['--zip']);

    expect(result.stderr).toBe(
      'warning: this run was signed in, so the zip shows what the signed-in session saw: names, e-mail addresses, orders. Send it only to someone who may see that account.\n',
    );
  });

  it('keeps stdout to the JSON alone with --json, and says the same on stderr', async () => {
    const { cwd } = await project({});

    const result = await cli(cwd, ['--zip', '--json']);

    expect(() => JSON.parse(result.stdout)).not.toThrow();
    expect(result.stderr).toBe('note: this zip shows the screens of your app. Look at it before you send it.\n');
  });
});
