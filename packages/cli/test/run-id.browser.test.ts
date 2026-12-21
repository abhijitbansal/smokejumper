import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RUN_ID_PATTERN, userSlug } from '@smokejumper/core';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { CLEAN_PAGE, runCli, tempProject } from './helpers';

// `--run-id` and SMOKEJUMPER_RUN_ID (v0.2 P2): a named group of runs, `<runsDir>/<name>/<id>/`, next to the 0.1.0 layout.

// an id of either shape: the pattern of the code, without its anchors (a run carries the computer's short name by default, D339)
const ID = RUN_ID_PATTERN.source.slice(1, -1);

describe('--run-id on the commands that make a run', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({ routes: { '/clean': respond.html(CLEAN_PAGE), '/about': respond.html(CLEAN_PAGE) } });
  });
  afterAll(() => server.close());

  const runsOf = (cwd: string) => join(cwd, '.smokejumper', 'runs');
  const readRun = async (cwd: string, ref: string) => JSON.parse(await readFile(join(runsOf(cwd), ref, 'report.json'), 'utf8'));
  const top = (cwd: string) => readFile(join(runsOf(cwd), 'latest.txt'), 'utf8');

  const configTs = () => `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${server.url}', viewports: [1440] });\n`;
  const SPEC = '---\nroute: /clean\npurpose: test\nstatus: approved\n---\n';
  const project = () => tempProject({ 'smokejumper.config.ts': configTs(), 'smokejumper/specs/clean.md': SPEC }, { linkCli: true });

  it('crawl --run-id files the run under the group and records the name in the report', async () => {
    const cwd = await tempProject();
    const r = await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440', '--run-id', 'pr-42'], { cwd });
    expect(r.code).toBe(0);
    const ref = (await top(cwd)).match(new RegExp(`^(pr-42/(${ID}))\n$`));
    expect(ref).not.toBeNull();
    const [, runRef, id] = ref as RegExpMatchArray;
    expect(await readFile(join(runsOf(cwd), 'pr-42', 'latest.txt'), 'utf8')).toBe(`${id}\n`);
    expect((await readRun(cwd, runRef)).run).toMatchObject({ id, runName: 'pr-42', mode: 'crawl', command: 'crawl' });
    expect(r.stderr.endsWith(`report: ${join(runsOf(cwd), 'pr-42', id, 'report.html')}\n`)).toBe(true);
  });

  it('a second run with the same name keeps the first one', async () => {
    const cwd = await tempProject();
    const args = ['crawl', `${server.url}/clean`, '--viewports', '1440', '--run-id', 'pr-42'];
    expect((await runCli(args, { cwd })).code).toBe(0);
    const first = (await top(cwd)).trim();
    expect((await runCli(args, { cwd })).code).toBe(0);
    const second = (await top(cwd)).trim();
    expect(second).not.toBe(first);
    const group = (await readdir(join(runsOf(cwd), 'pr-42'))).sort();
    expect(group).toHaveLength(3);
    expect(group).toContain('latest.txt');
    expect(group).toContain(first.split('/')[1]);
    expect(await readFile(join(runsOf(cwd), 'pr-42', 'latest.txt'), 'utf8')).toBe(`${second.split('/')[1]}\n`);
    expect((await readRun(cwd, first)).run.runName).toBe('pr-42');
  });

  it('the report of a second run of the group says what changed since the first, and the first says there was none (D337)', async () => {
    const cwd = await tempProject();
    const args = ['crawl', `${server.url}/clean`, '--viewports', '1440', '--run-id', 'pr-42'];
    expect((await runCli(args, { cwd })).code).toBe(0);
    const first = (await top(cwd)).trim();
    expect((await runCli(args, { cwd })).code).toBe(0);
    const second = (await top(cwd)).trim();
    const htmlOf = (ref: string) => readFile(join(runsOf(cwd), ref, 'report.html'), 'utf8');
    expect(await htmlOf(first)).toContain('data-part="perf-previous-none"');
    const later = await htmlOf(second);
    expect(later).toContain('data-part="perf-previous"');
    expect(later).toContain(`Compared with run ${first}, the previous run of this group`);
  });

  it('an unnamed crawl keeps the 0.1.0 layout (control)', async () => {
    const cwd = await tempProject();
    const r = await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440'], { cwd });
    expect(r.code).toBe(0);
    const ref = await top(cwd);
    expect(ref).toMatch(new RegExp(`^${ID}\n$`));
    const id = ref.trim();
    expect((await readdir(runsOf(cwd))).sort()).toEqual([id, 'latest.txt']);
    expect((await readRun(cwd, id)).run).toMatchObject({ runName: null, command: 'crawl' });
  });

  // a clone of somebody else's repository can commit these links; a crawl with no config of its own runs no code of that folder (M-1 of the v0.3 security review)
  it('a crawl with no config does not write through a planted latest.txt link', async () => {
    const cwd = await tempProject();
    const outside = await tempProject();
    const marker = join(outside, 'marker.txt');
    await writeFile(marker, 'precious\n');
    await mkdir(runsOf(cwd), { recursive: true });
    await symlink(marker, join(runsOf(cwd), 'latest.txt'));
    const r = await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440'], { cwd });
    expect(r.code).toBe(0);
    expect(await readFile(marker, 'utf8')).toBe('precious\n');
    expect(await top(cwd)).toMatch(new RegExp(`^${ID}\n$`));
  });

  it('a crawl with no config exits 2 and writes nothing when .smokejumper/runs is a link', async () => {
    const cwd = await tempProject();
    const outside = await tempProject();
    await mkdir(join(cwd, '.smokejumper'));
    await symlink(outside, runsOf(cwd));
    const before = await readdir(outside);
    const r = await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: ${runsOf(cwd)} is a symbolic link; smokejumper does not write through a link.`);
    expect(await readdir(outside)).toEqual(before);
  });

  // m1 of the re-review: the natural plant in a clone is a link at .smokejumper itself. It is refused only when the caller passes `root`, so these rows
  // fail when `root: config.root` is dropped from the call site of the command (the rows above hold with the runs folder alone).
  it('a crawl with no config exits 2 and writes nothing when .smokejumper is a link', async () => {
    const cwd = await tempProject();
    const outside = await tempProject();
    await symlink(outside, join(cwd, '.smokejumper'));
    const before = await readdir(outside);
    const r = await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: ${join(cwd, '.smokejumper')} is a symbolic link; smokejumper does not write through a link.`);
    expect(await readdir(outside)).toEqual(before);
  });

  it('a run in a project exits 2 and writes nothing when .smokejumper is a link', async () => {
    const cwd = await project();
    const outside = await tempProject();
    await symlink(outside, join(cwd, '.smokejumper'));
    const r = await runCli(['run'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: ${join(cwd, '.smokejumper')} is a symbolic link; smokejumper does not write through a link.`);
    expect(await readdir(outside)).toEqual([]);
  });

  it('plan --pack exits 2 and writes nothing when .smokejumper is a link', async () => {
    const cwd = await project();
    const outside = await tempProject();
    await symlink(outside, join(cwd, '.smokejumper'));
    const r = await runCli(['plan', '/about', '--pack'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: ${join(cwd, '.smokejumper')} is a symbolic link; smokejumper does not write through a link.`);
    expect(await readdir(outside)).toEqual([]);
  });

  it('a crawl with no config in a real .smokejumper folder runs (control)', async () => {
    const cwd = await tempProject();
    await mkdir(join(cwd, '.smokejumper'));
    const r = await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440'], { cwd });
    expect(r.code).toBe(0);
    expect(await top(cwd)).toMatch(new RegExp(`^${ID}\n$`));
  });

  // owner ruling of 2026-12-20 (L4, D374): SMOKEJUMPER_RUN_ID_HOST=0 leaves the user's name out of the run id and of the shareable file name, for any run,
  // config or not, and beats `runIdHost: true`; any other value is an error that lists the accepted ones
  describe('SMOKEJUMPER_RUN_ID_HOST', () => {
    const slug = userSlug(os.userInfo().username, 20);
    const crawlArgs = (): string[] => ['crawl', `${server.url}/clean`, '--viewports', '1440'];
    const shareFiles = async (cwd: string, id: string) => (await readdir(join(runsOf(cwd), id))).filter((n) => n.startsWith('smokejumper-') && n.endsWith('.html'));
    // the id in `<title>smokejumper report <id>: <verdict></title>` of report.html
    const titleId = async (cwd: string, id: string) => /<title>smokejumper report (\S+): /.exec(await readFile(join(runsOf(cwd), id, 'report.html'), 'utf8'))?.[1];

    // the user of the test has a name with a letter or digit in it; with none, the id has no name in any case and the control proves nothing
    it.skipIf(slug === null)('unset: the run id and the shareable file carry the user name (control)', async () => {
      const cwd = await tempProject();
      const r = await runCli(crawlArgs(), { cwd });
      expect(r.code).toBe(0);
      const id = (await top(cwd)).trim();
      expect(id).toMatch(new RegExp(`^\\d{8}-\\d{6}-${slug}-[0-9a-f]{4}$`));
      // one copy, named with the run id alone: the id holds the user name, so the file name says it once (D416)
      expect(await shareFiles(cwd, id)).toEqual([`smokejumper-${id}.html`]);
      expect((await readRun(cwd, id)).run.id).toBe(id);
      expect(await titleId(cwd, id)).toBe(id);
    });

    it('0: a crawl with no config has no name in the run id, run.id or the shareable file name', async () => {
      const cwd = await tempProject();
      const r = await runCli(crawlArgs(), { cwd, env: { SMOKEJUMPER_RUN_ID_HOST: '0' } });
      expect(r.code).toBe(0);
      const id = (await top(cwd)).trim();
      expect(id).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
      expect(await shareFiles(cwd, id)).toEqual([`smokejumper-${id}.html`]);
      expect((await readRun(cwd, id)).run.id).toBe(id);
      expect(await titleId(cwd, id)).toBe(id);
    });

    it('0 beats runIdHost: true in the config of a project', async () => {
      const cwd = await tempProject({ 'smokejumper.config.ts': configTs().replace('viewports: [1440]', 'viewports: [1440], runIdHost: true'), 'smokejumper/specs/clean.md': SPEC }, { linkCli: true });
      const r = await runCli(['run'], { cwd, env: { SMOKEJUMPER_RUN_ID_HOST: '0' } });
      expect(r.code).toBe(0);
      const id = (await top(cwd)).trim();
      expect(id).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
      expect(await shareFiles(cwd, id)).toEqual([`smokejumper-${id}.html`]);
      expect(await titleId(cwd, id)).toBe(id);
    });

    it.each([
      ['a crawl with no config', async () => ({ cwd: await tempProject(), args: crawlArgs() })],
      ['run in a project', async () => ({ cwd: await project(), args: ['run'] })],
      ['plan --pack in a project', async () => ({ cwd: await project(), args: ['plan', '/about', '--pack'] })],
    ])('1 is an error that lists the accepted values, exit 2, and makes no run folder: %s', async (_name, make) => {
      const { cwd, args } = await make();
      const r = await runCli(args, { cwd, env: { SMOKEJUMPER_RUN_ID_HOST: '1' } });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(
        'error: SMOKEJUMPER_RUN_ID_HOST "1": the accepted values are 0 (leave your user name out of the run id), empty or unset (the config\'s runIdHost decides, default on)\n',
      );
      expect(await readdir(runsOf(cwd)).catch(() => [])).toEqual([]);
    });
  });

  it('run reads SMOKEJUMPER_RUN_ID, and --run-id wins over it', async () => {
    const cwd = await project();
    const env = { SMOKEJUMPER_RUN_ID: 'nightly' };
    const a = await runCli(['run'], { cwd, env });
    expect(a.code).toBe(0);
    const firstRef = (await top(cwd)).trim();
    expect(firstRef).toMatch(new RegExp(`^nightly/${ID}$`));
    expect((await readRun(cwd, firstRef)).run).toMatchObject({ runName: 'nightly', mode: 'run', command: 'run' });

    const b = await runCli(['run', '--run-id', 'pr-7'], { cwd, env });
    expect(b.code).toBe(0);
    const secondRef = (await top(cwd)).trim();
    expect(secondRef).toMatch(new RegExp(`^pr-7/${ID}$`));
    expect((await readRun(cwd, secondRef)).run).toMatchObject({ runName: 'pr-7', command: 'run' });
    expect(await readdir(join(runsOf(cwd), 'nightly'))).toHaveLength(2); // the id and latest.txt
  });

  it('baseline --run-id records command baseline', async () => {
    const cwd = await project();
    const r = await runCli(['baseline', '--run-id', 'base'], { cwd });
    expect(r.code).toBe(0);
    const ref = (await top(cwd)).trim();
    expect(ref).toMatch(new RegExp(`^base/${ID}$`));
    expect((await readRun(cwd, ref)).run).toMatchObject({ runName: 'base', mode: 'run', command: 'baseline' });
  });

  it('plan --pack --run-id files the pack under the group', async () => {
    const cwd = await tempProject({ 'smokejumper.config.ts': configTs(), 'smokejumper/specs/clean.md': SPEC }, { linkCli: true });
    const r = await runCli(['plan', '/about', '--pack', '--run-id', 'plan-1'], { cwd });
    expect(r.code).toBe(0);
    const ref = (await top(cwd)).match(new RegExp(`^(plan-1/(${ID}))\n$`));
    expect(ref).not.toBeNull();
    const [, runRef, id] = ref as RegExpMatchArray;
    const runDir = join(runsOf(cwd), 'plan-1', id);
    expect(runRef).toBe(`plan-1/${id}`);
    expect(r.stdout).toBe(`${join(runDir, 'plan', 'pack.md')}\n`);
    expect(JSON.parse(await readFile(join(runDir, 'plan', 'pack.json'), 'utf8')).runDir).toBe(runDir);
  });
});
