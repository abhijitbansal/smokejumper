import { copyFile, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type PageResult } from '@smokejumper/core';
import { applyEnvHeaders, ConfigError, resolveConfig } from '@smokejumper/spec';
import { tab, textOf } from '../../report/test/helpers';
import { runCli } from '../src/program';
import { makeTempDir } from '../../../test/helpers/tmp';
import { entry } from './analyze-fixture';
import { fakeIo } from './fake-io';
import { withoutAttachedLine } from './attached-line';
import { TWO_ROUTES, project, review } from './review-shared';
import { configYaml } from './helpers';
import { packFiles } from './pack-files';

describe('review never writes through a symbolic link in the run folder (D270)', () => {
  const OUTSIDE_BYTES = 'not smokejumper\n';
  const PACK_FILES = ['findings.schema.json', 'pack.json', 'pack.md', 'pages-1.md', 'read-1.md', 'visual-1.md'];

  /** A folder outside the run, with one file in it. */
  async function outsideFolder(): Promise<{ folder: string; file: string }> {
    const folder = await makeTempDir('sj-review-outside-');
    const file = join(folder, 'precious.txt');
    await writeFile(file, OUTSIDE_BYTES);
    return { folder, file };
  }

  it('review/ that is a link to a folder: exit 2 and the folder is not written', async () => {
    const { cwd, dir } = await project();
    const { folder } = await outsideFolder();
    await symlink(folder, join(dir, 'review'));
    const r = await review(cwd, [dir]);
    expect(r).toMatchObject({ code: 2, stdout: '', stderr: `error: ${join(dir, 'review')} is a symbolic link; smokejumper does not write through links in a run folder\n` });
    expect(await readdir(folder)).toEqual(['precious.txt']);
    expect(await readFile(join(folder, 'precious.txt'), 'utf8')).toBe(OUTSIDE_BYTES);
  });

  it('review that is a plain file: exit 2 and the file is unchanged', async () => {
    const { cwd, dir } = await project();
    await writeFile(join(dir, 'review'), 'a file');
    const r = await review(cwd, [dir]);
    expect(r).toMatchObject({ code: 2, stderr: `error: ${join(dir, 'review')} is not a folder; smokejumper cannot write its files there\n` });
    expect(await readFile(join(dir, 'review'), 'utf8')).toBe('a file');
  });

  it.each(PACK_FILES)('review/%s that is a link to a file: the file is not written and the run gets a regular file', async (name) => {
    const { cwd, dir } = await project();
    const { file } = await outsideFolder();
    await mkdir(join(dir, 'review'));
    await symlink(file, join(dir, 'review', name));
    expect((await review(cwd, [dir])).code).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
    expect((await lstat(join(dir, 'review', name))).isFile()).toBe(true);
    expect(await readFile(join(dir, 'review', name), 'utf8')).not.toBe(OUTSIDE_BYTES);
    // positive control: the other files are written, and no temporary file stays
    expect((await readdir(join(dir, 'review'))).sort()).toEqual(PACK_FILES);
  });

  it('a normal run writes the six files and nothing else', async () => {
    const { cwd, dir } = await project();
    expect((await review(cwd, [dir])).code).toBe(0);
    expect((await readdir(join(dir, 'review'))).sort()).toEqual(PACK_FILES);
  });

  // the one who joins writes a finding for the ones it gathers, and the attach refuses one that lacks a field
  it('the step that gathers small findings names every field that a finding must have', async () => {
    const { cwd, dir } = await project();
    await review(cwd, [dir]);
    const schema = JSON.parse(await readFile(join(dir, 'review', 'findings.schema.json'), 'utf8')) as { properties: { findings: { items: { required: string[] } } } };
    const required = schema.properties.findings.items.required;
    const step = /^3\. Gather small faults[\s\S]*?(?=^4\. )/m.exec(await readFile(join(dir, 'review', 'pack.md'), 'utf8'))?.[0] ?? '';
    expect(required).toContain('confidence');
    expect(required.filter((field) => !step.includes(`\`${field}`))).toEqual([]);
  });

  it.each(['answer.json', 'visual-answer-1.json'])('review/%s that is a link to a file: it is removed with a warning and the file is untouched (D272)', async (name) => {
    const { cwd, dir } = await project();
    const { file } = await outsideFolder();
    await mkdir(join(dir, 'review'));
    await symlink(file, join(dir, 'review', name));
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(`warning: ${join(dir, 'review', name)} was a symbolic link, a pipe or a hard link, not a plain file of this run; it was removed, so an answer written there stays in the run folder\n`);
    expect((await readdir(join(dir, 'review'))).sort()).toEqual(PACK_FILES);
    await writeFile(join(dir, 'review', name), '{}');
    expect(await readFile(file, 'utf8')).toBe(OUTSIDE_BYTES);
  });

  it('review/answer.json that is a plain file of the run stays, with no warning (positive control)', async () => {
    const { cwd, dir } = await project();
    await mkdir(join(dir, 'review'));
    await writeFile(join(dir, 'review', 'answer.json'), '{"mine":true}');
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain('warning:');
    expect(await readFile(join(dir, 'review', 'answer.json'), 'utf8')).toBe('{"mine":true}');
  });

  describe('--ingest reads no run file through a link', () => {
    /** A run with a pack (so `review/` exists) and an empty answer. */
    async function ingestable() {
      const p = await project();
      expect((await review(p.cwd, [p.dir])).code).toBe(0);
      const answer = join(p.dir, 'review', 'answer.json');
      await writeFile(answer, JSON.stringify({ reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, findings: [] }));
      return { ...p, answer };
    }

    it('a run that is not linked takes the answer (positive control)', async () => {
      const { cwd, dir, answer } = await ingestable();
      expect((await review(cwd, [dir, '--ingest', answer])).code).toBe(0);
      expect(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')).review.findings).toEqual([]);
    });

    it.each(['report.json', 'review/pack.json'])('%s a link to a file: exit 2, nothing is written and the link stays', async (name) => {
      const { cwd, dir, answer } = await ingestable();
      const { folder } = await outsideFolder();
      const outside = join(folder, 'moved');
      const bytes = await readFile(join(dir, name), 'utf8');
      await writeFile(outside, bytes);
      await rm(join(dir, name));
      await symlink(outside, join(dir, name));
      const r = await review(cwd, [dir, '--ingest', answer]);
      expect(r).toMatchObject({ code: 2, stdout: '' });
      expect(r.stderr).toBe(`error: cannot read ${join(dir, name)}: it is a symbolic link; smokejumper does not read through links in a run folder\n`);
      expect(await readFile(outside, 'utf8')).toBe(bytes);
      expect((await lstat(join(dir, name))).isSymbolicLink()).toBe(true);
    });

    /** A run whose first page pass names `requests/pricing@375.json`, a log with one same-origin call to `/api/leak`; ingested, and the page it wrote. */
    async function pageWithLeakyLog(place: (log: string, outside: string) => Promise<void>): Promise<string> {
      const rep = TWO_ROUTES();
      rep.pages[0] = { ...(rep.pages[0] as PageResult), requestLog: 'requests/pricing@375.json' };
      const { cwd, dir } = await project(rep);
      const { folder } = await outsideFolder();
      const outside = join(folder, 'log.json');
      await writeFile(outside, JSON.stringify([entry({ url: 'http://localhost:3100/api/leak' })]));
      await mkdir(join(dir, 'requests'));
      await place(join(dir, 'requests', 'pricing@375.json'), outside);
      const answer = join(dir, 'answer.json');
      await writeFile(answer, JSON.stringify({ reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' }, findings: [] }));
      expect((await review(cwd, [dir, '--ingest', answer])).code).toBe(0);
      return readFile(join(dir, 'report.html'), 'utf8');
    }

    it('a request log that is a link out of the run does not reach the page', async () => {
      const html = await pageWithLeakyLog((log, outside) => symlink(outside, log));
      expect(textOf(tab(html, 'network'))).not.toContain('made 1 request');
      // the page was written again, with the review section and the reason the log was left out
      expect(html).toContain('>AI review (advisory)</h2>');
      expect(html).toContain('request log path outside the run directory');
      // control: the same log as a regular file of the run reaches the page (its one request is in the totals), so the absence above is the link and not the log being hidden
      const plain = await pageWithLeakyLog((log, outside) => copyFile(outside, log));
      expect(textOf(tab(plain, 'network'))).toContain('made 1 request');
    });

    it('report.html a link to a file: the file is not written and the run gets a regular report.html', async () => {
      const { cwd, dir, answer } = await ingestable();
      const { folder } = await outsideFolder();
      const outside = join(folder, 'report.html');
      await writeFile(outside, OUTSIDE_BYTES);
      await rm(join(dir, 'report.html'));
      await symlink(outside, join(dir, 'report.html'));
      expect((await review(cwd, [dir, '--ingest', answer])).code).toBe(0);
      expect(await readFile(outside, 'utf8')).toBe(OUTSIDE_BYTES);
      expect((await lstat(join(dir, 'report.html'))).isFile()).toBe(true);
    });
  });

  it('review/pack.md that is a folder: exit 2 with a message, and nothing else is written', async () => {
    const { cwd, dir } = await project();
    await mkdir(join(dir, 'review', 'pack.md'), { recursive: true });
    const r = await review(cwd, [dir]);
    expect(r).toMatchObject({ code: 2, stdout: '', stderr: `error: ${join(dir, 'review', 'pack.md')} is a folder; smokejumper cannot replace it with a file\n` });
    expect(await readdir(join(dir, 'review'))).toEqual(['pack.md']);
  });

  it('a page text that is a link to a file that does not exist (yet) is not named in the pack', async () => {
    const { cwd, dir } = await project();
    await rm(join(dir, 'snapshots', 'pricing@1440.yml'));
    await symlink('/nonexistent-smokejumper-target/secret.yml', join(dir, 'snapshots', 'pricing@1440.yml'));
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('warning: /pricing at 1440: snapshots/pricing@1440.yml: resolves outside the run folder and is left out of the pack\n');
    expect(await packFiles(dir)).not.toContain('pricing@1440.yml');
  });

  it('a screenshot and a page text that are links to files outside the run are not named in the pack', async () => {
    const { cwd, dir } = await project();
    const { file } = await outsideFolder();
    for (const name of ['screenshots/pricing@375.png', 'snapshots/pricing@1440.yml']) {
      await rm(join(dir, name));
      await symlink(file, join(dir, name));
    }
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe(
      [
        'warning: /pricing at 375: screenshots/pricing@375.png: resolves outside the run folder and is left out of the pack',
        'warning: /pricing at 1440: snapshots/pricing@1440.yml: resolves outside the run folder and is left out of the pack',
        '',
      ].join('\n'),
    );
    const md = await packFiles(dir);
    const pack = await readFile(join(dir, 'review', 'pack.json'), 'utf8');
    for (const text of [md, pack]) {
      expect(text).not.toContain('pricing@375.png');
      expect(text).not.toContain('pricing@1440.yml');
      // positive control: the files that are files of the run are named
      expect(text).toContain('pricing@1440.png');
      expect(text).toContain('about@1440.yml');
    }
  });
});

describe('review writes its run log (D344)', () => {
  const CONFIG = configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' });
  const CONFIG_KEEP_0 = configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic', logs: { keep: 0 } });

  /** a log folder that does not exist yet, of this test alone: the shared folder is written and pruned by every worker */
  const ownLogDir = async (): Promise<string> => join(await makeTempDir('sj-review-logs-'), 'logs');
  const logFiles = async (dir: string): Promise<string[]> => (await readdir(dir)).sort();

  async function reviewWith(cwd: string, env: Record<string, string>) {
    const f = fakeIo(cwd, env);
    const code = await runCli(['review'], f.io);
    return { code, stderr: withoutAttachedLine(f.stderr()) };
  }

  it('writes one log of a start and an end with exit code 0', async () => {
    const { cwd } = await project();
    const dir = await ownLogDir();
    const r = await reviewWith(cwd, { SMOKEJUMPER_LOG_DIR: dir });
    expect(r).toEqual({ code: 0, stderr: '' });
    const files = await logFiles(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}\.jsonl$/);
    const lines = (await readFile(join(dir, files[0] as string), 'utf8')).trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.map((l) => l['event'])).toEqual(['start', 'end']);
    // option names only, and only the ones typed: `--no-spec-refresh` is not named for a bare `review` (F18)
    expect(lines[0]).toMatchObject({ command: 'review', flags: [] });
    expect(lines[1]).toMatchObject({ exitCode: 0 });
  });

  it('writes none and makes no folder when the config says logs.keep 0', async () => {
    // control: a project whose config has the default keep writes its log
    const writing = await project();
    await writeFile(join(writing.cwd, 'smokejumper.config.yaml'), CONFIG);
    const dir = await ownLogDir();
    expect((await reviewWith(writing.cwd, { SMOKEJUMPER_LOG_DIR: dir })).code).toBe(0);
    expect(await logFiles(dir)).toHaveLength(1);

    // a config file of its own folder: the loader caches a module by its path
    const quiet = await project();
    await writeFile(join(quiet.cwd, 'smokejumper.config.yaml'), CONFIG_KEEP_0);
    const stopped = await ownLogDir();
    expect(await reviewWith(quiet.cwd, { SMOKEJUMPER_LOG_DIR: stopped })).toEqual({ code: 0, stderr: '' });
    await expect(lstat(stopped)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // the config is read when the run is looked up, so every path of `review` and `analyze` has it, not only the ones that read the specs
  it.each([
    ['review --not-run declined (a path that reads no spec)', ['review', '--not-run', 'declined'], 0],
    ['review --ingest of a file that is not there', ['review', '--ingest', 'no-such-answer.json'], 2],
    ['analyze of a run with no request log', ['analyze'], 2],
    ['analyze --print of a run with no request log', ['analyze', '--print'], 2],
  ] as const)('%s: logs.keep 0 writes no log and makes no folder, the default writes one', async (_name, args, exitCode) => {
    const run = async (config: string) => {
      const { cwd } = await project();
      await writeFile(join(cwd, 'smokejumper.config.yaml'), config);
      const dir = await ownLogDir();
      const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: dir });
      return { code: await runCli([...args], f.io), dir };
    };
    const writing = await run(CONFIG);
    expect(writing.code).toBe(exitCode);
    const files = await logFiles(writing.dir);
    expect(files).toHaveLength(1);
    const last = (await readFile(join(writing.dir, files[0] as string), 'utf8')).trimEnd().split('\n').at(-1) as string;
    expect(JSON.parse(last)).toMatchObject({ event: 'end', exitCode });

    const stopped = await run(CONFIG_KEEP_0);
    expect(stopped.code).toBe(exitCode);
    await expect(lstat(stopped.dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  describe('and the name of the user (D339, D409)', () => {
    // the process gets a made-up user: these hold on every computer and none reads the real one
    const spyUser = () => vi.spyOn(os, 'userInfo').mockReturnValue({ username: 'Build.Box-7' } as ReturnType<typeof os.userInfo>);
    afterEach(() => vi.restoreAllMocks());

    /** every file name and file text under `dir`, as one string */
    const everything = async (dir: string): Promise<string> => {
      const names = (await readdir(dir, { recursive: true })).map(String);
      const texts = await Promise.all(names.map((n) => readFile(join(dir, n), 'utf8').catch(() => '')));
      return [...names, ...texts].join('\n');
    };

    it('review names its own log with the user name and puts the name nowhere in the run folder', async () => {
      spyUser();
      const { cwd, dir } = await project();
      await writeFile(join(cwd, 'smokejumper.config.yaml'), CONFIG);
      const reportBefore = await readFile(join(dir, 'report.json'), 'utf8');
      const logDir = await ownLogDir();
      const r = await reviewWith(cwd, { SMOKEJUMPER_LOG_DIR: logDir });
      expect(r.code).toBe(0);
      const files = await logFiles(logDir);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^\d{8}-\d{6}-build-box-7-[0-9a-f]{4}\.jsonl$/);
      expect(await readFile(join(dir, 'report.json'), 'utf8')).toBe(reportBefore);
      expect(await everything(dir)).not.toContain('build-box-7');
      // control: the log folder does hold the name, so the scan above can see it
      expect(await everything(logDir)).toContain('build-box-7');
    });

    it('with runIdHost: false review names its log with no user name', async () => {
      spyUser();
      const { cwd } = await project();
      await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic', runIdHost: false }));
      const logDir = await ownLogDir();
      expect((await reviewWith(cwd, { SMOKEJUMPER_LOG_DIR: logDir })).code).toBe(0);
      expect(await logFiles(logDir)).toEqual([expect.stringMatching(/^\d{8}-\d{6}-[0-9a-f]{4}\.jsonl$/)]);
    });

    it('a review that ends on a config error logs under an id with no user name', async () => {
      spyUser();
      const { cwd } = await project();
      await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://127.0.0.1:1', bogusKey: 1 }));
      const logDir = await ownLogDir();
      expect((await reviewWith(cwd, { SMOKEJUMPER_LOG_DIR: logDir })).code).toBe(2);
      expect(await logFiles(logDir)).toEqual([expect.stringMatching(/^\d{8}-\d{6}-[0-9a-f]{4}\.jsonl$/)]);
    });
  });

  // N4 of the second security re-review: a typed directory used to swallow the ConfigError of a bad SMOKEJUMPER_RUN_ID_HOST (D374 (3))
  describe('a bad SMOKEJUMPER_RUN_ID_HOST (D374)', () => {
    const MESSAGE = 'error: SMOKEJUMPER_RUN_ID_HOST "1": the accepted values are 0 (leave your user name out of the run id), empty or unset (the config\'s runIdHost decides, default on)\n';
    const withEnv = async (args: (dir: string) => string[], env: Record<string, string>) => {
      const { cwd, dir } = await project();
      await writeFile(join(cwd, 'smokejumper.config.yaml'), CONFIG);
      const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: await ownLogDir(), ...env });
      return { code: await runCli(args(dir), f.io), stderr: f.stderr() };
    };

    it.each([
      ['review of a typed run directory', (dir: string) => ['review', dir]],
      ['review of the latest run', () => ['review']],
      ['analyze of a typed run directory', (dir: string) => ['analyze', dir]],
    ])('%s exits 2 with the accepted values and does not go on', async (_name, args) => {
      const r = await withEnv(args, { SMOKEJUMPER_RUN_ID_HOST: '1' });
      expect(r.code).toBe(2);
      expect(r.stderr).toBe(MESSAGE);
    });

    it('the same review of a typed run directory runs with the variable unset or 0 (control)', async () => {
      expect((await withEnv((dir) => ['review', dir], {})).code).toBe(0);
      expect((await withEnv((dir) => ['review', dir], { SMOKEJUMPER_RUN_ID_HOST: '0' })).code).toBe(0);
    });
  });

  it('exits with the code it has without a malformed SMOKEJUMPER_HEADERS, and prints no error line', async () => {
    const { cwd } = await project();
    await writeFile(join(cwd, 'smokejumper.config.yaml'), CONFIG);
    // control: applyEnvHeaders throws a ConfigError for this value (no colon), as `run` would exit 2 on it
    expect(() => applyEnvHeaders(resolveConfig({ baseURL: 'http://x' }, '/r', null), { SMOKEJUMPER_HEADERS: 'x-preview secret-canary-11' })).toThrow(ConfigError);
    const without = await reviewWith(cwd, { SMOKEJUMPER_LOG_DIR: await ownLogDir() });
    const withBad = await reviewWith(cwd, { SMOKEJUMPER_LOG_DIR: await ownLogDir(), SMOKEJUMPER_HEADERS: 'x-preview secret-canary-11' });
    expect(without.code).toBe(0);
    expect(withBad.code).toBe(without.code);
    expect(withBad.stderr).not.toContain('error:');
    expect(withBad.stderr).not.toContain('secret-canary-11');
    // the one difference is the pack's own refresh check (D356, `configSignsIn` reads the header variable): it is a warning that
    // names the rule and not the value, and says no spec is offered; the log adds nothing
    expect(withBad.stderr.replace(without.stderr, '')).toMatch(/^warning: no spec offered for refresh: SMOKEJUMPER_HEADERS line 1 must be /);
  });
});
