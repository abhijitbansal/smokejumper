// The one helper that loads a command's config (`loadProjectConfig`): every command that reads the config goes through it, and the
// config file is announced to the invocation once per command line, also when the command loads it twice. Nothing is printed
// yet: a later change prints `config: <path>` where the helper pushes to `configAnnounced`.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { loadProjectConfig, noConfigMessage } from '../src/project-config';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';
import { writeFiles } from './git-repo';

const CONFIG = "export default { baseURL: 'http://127.0.0.1:1', framework: 'generic' };\n";
const RUN_ID = '20261206-090000-abcd';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** A project with a config and one finished run (a report, its screenshots and snapshots), so `review` and friends get past finding the run. */
async function project(withConfig = true): Promise<{ cwd: string; config: string }> {
  const cwd = await makeTempDir('sj-announce-');
  const config = join(cwd, 'smokejumper.config.mjs');
  if (withConfig) writeFiles(cwd, { 'smokejumper.config.mjs': CONFIG });
  const runsDir = join(cwd, '.smokejumper', 'runs');
  const dir = join(runsDir, RUN_ID);
  const report = { ...richReport(), run: { ...richReport().run, id: RUN_ID } };
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(report));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const p of report.pages) {
    if (p.screenshot) await writeFile(join(dir, p.screenshot), TINY_PNG);
    if (p.snapshot) await writeFile(join(dir, p.snapshot), `- heading "${p.route}"\n`);
  }
  await writeFile(join(runsDir, 'latest.txt'), `${RUN_ID}\n`);
  return { cwd, config };
}

/** Every command that reads the config, with arguments that get it as far as the load (the run itself may fail after it). */
const COMMANDS: Array<{ name: string; argv: string[]; loads: number }> = [
  { name: 'init', argv: ['init'], loads: 1 },
  { name: 'auth from-chrome', argv: ['auth', 'from-chrome', 'nobody'], loads: 1 },
  { name: 'auth login', argv: ['auth', 'login', 'nobody'], loads: 1 },
  { name: 'crawl', argv: ['crawl', 'http://127.0.0.1:1/'], loads: 1 },
  { name: 'impact', argv: ['impact', '--base', 'HEAD'], loads: 1 },
  { name: 'routes', argv: ['routes'], loads: 1 },
  { name: 'run', argv: ['run'], loads: 1 },
  { name: 'baseline', argv: ['baseline'], loads: 1 },
  { name: 'baseline --crawl', argv: ['baseline', '--crawl', 'http://127.0.0.1:1/'], loads: 1 },
  { name: 'report', argv: ['report', '--print'], loads: 1 },
  { name: 'runs', argv: ['runs'], loads: 1 },
  { name: 'review', argv: ['review'], loads: 2 },
  { name: 'analyze', argv: ['analyze', 'nowhere'], loads: 1 },
  { name: 'plan --refresh', argv: ['plan', '--refresh', '/x'], loads: 1 },
  { name: 'spec proposals', argv: ['spec', 'proposals'], loads: 1 },
];

describe('the config helper', () => {
  it.each(COMMANDS)('$name loads the config $loads time(s) and announces its file once', async ({ argv, loads }) => {
    const { cwd, config } = await project();
    // the commands that keep a run log write it here, not under the home folder
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: await makeTempDir('sj-announce-logs-') });

    await runCli(argv, f.io);

    expect({ loads: f.invocation.configLoads, announced: f.invocation.configAnnounced }).toEqual({ loads, announced: [config] });
  });

  it.each([
    { name: 'logs', argv: ['logs'] },
    { name: 'skills status', argv: ['skills', 'status'] },
  ])('$name reads no config and announces nothing (control)', async ({ argv }) => {
    const { cwd } = await project();
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: join(cwd, 'logs') });

    await runCli(argv, f.io);

    expect({ loads: f.invocation.configLoads, announced: f.invocation.configAnnounced }).toEqual({ loads: 0, announced: [] });
  });

  it('records that no config was found, and announces nothing, when the folder has none', async () => {
    const { cwd } = await project(false);
    const f = fakeIo(cwd);

    const code = await runCli(['routes'], f.io);

    expect(code).toBe(2);
    expect(f.invocation).toMatchObject({ configFound: false, configLoads: 1, configAnnounced: [] });
  });

  it('announces a file once however many times it is loaded', async () => {
    const { cwd, config } = await project();
    const f = fakeIo(cwd);

    await loadProjectConfig(f.io, {});
    await loadProjectConfig(f.io, {});

    expect(f.invocation).toMatchObject({ configFound: true, configLoads: 2, configAnnounced: [config] });
  });

  it('returns the working directory and null for a folder with no config', async () => {
    const { cwd } = await project(false);

    const loaded = await loadProjectConfig(fakeIo(cwd).io, {});

    expect(loaded).toEqual({ cwd, config: null, search: { file: null, found: null, lookedUpTo: null } });
  });
});

describe('noConfigMessage', () => {
  it.each([
    { ending: 'init' as const, text: 'no smokejumper.config.{ts,mts,mjs,js} found in /work/a b. Create one with: smokejumper init' },
    { ending: 'none' as const, text: 'no smokejumper.config.{ts,mts,mjs,js} found in /work/a b' },
    { ending: 'run-made-for' as const, text: 'no smokejumper.config.{ts,mts,mjs,js} found in /work/a b: run this command in the project the run was made for' },
  ])('ends as the commands always ended it: $ending', ({ ending, text }) => {
    expect(noConfigMessage('/work/a b', ending)).toBe(text);
  });

  it('defaults to the init ending and cuts control characters from the folder for every ending (S16)', () => {
    expect(noConfigMessage('/work')).toBe(noConfigMessage('/work', 'init'));
    expect(noConfigMessage('/work/a\nb', 'run-made-for')).not.toContain('\n');
    expect(noConfigMessage('/work/a\nb', 'init')).not.toContain('\n');
    expect(noConfigMessage('/work/a\nb', 'none')).not.toContain('\n');
  });
});
