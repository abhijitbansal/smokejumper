// The config lookup of a command run in a folder below its project: the line that says which file is read, printed before it is
// read and once per command line; the log that records it; and the messages when no config is found or the walk stops. The rules
// of the walk itself (owner, ceiling, .git) are in packages/spec/test/config-search.test.ts.
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { readLog } from '../src/log/read';
import { loadProjectConfig, noConfigMessage } from '../src/project-config';
import { runCli } from '../src/program';
import { fakeIo, type FakeIo } from './fake-io';
import { writeFiles } from './git-repo';
import { richReport } from './report-fixture';

const RUN_ID = '20261206-090000-abcd';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const CONFIG = 'baseURL: http://127.0.0.1:1\nframework: generic\n';
/** A config that cannot be loaded: it names a setting that does not exist. */
const BROKEN = `${CONFIG}bogus: 1\n`;

interface Project {
  /** the folder that holds `.git`, the config and the runs */
  root: string;
  /** where the command runs: two folders below it */
  sub: string;
  config: string;
}

/** A project with a `.git` folder, a config and one finished run at its root; the command runs in `apps/web`. */
async function project(options: { config?: string | false; name?: string; git?: boolean } = {}): Promise<Project> {
  const base = await realpath(await makeTempDir('sj-walk-'));
  const root = join(base, 'proj');
  const sub = join(root, 'apps', 'web');
  await mkdir(sub, { recursive: true });
  if (options.git !== false) await mkdir(join(root, '.git'));
  const name = options.name ?? 'smokejumper.config.yaml';
  const config = join(root, name);
  if (options.config !== false) writeFiles(root, { [name]: options.config ?? CONFIG });
  // the walk refuses what others can write to: modes of a plain checkout, whatever the umask of the machine is
  for (const folder of [base, root, join(root, 'apps'), sub]) await chmod(folder, 0o755);
  if (options.config !== false) await chmod(config, 0o644);
  const dir = join(root, '.smokejumper', 'runs', RUN_ID);
  const report = { ...richReport(), run: { ...richReport().run, id: RUN_ID } };
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(report));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const p of report.pages) {
    if (p.screenshot) await writeFile(join(dir, p.screenshot), TINY_PNG);
    if (p.snapshot) await writeFile(join(dir, p.snapshot), `- heading "${p.route}"\n`);
  }
  await writeFile(join(root, '.smokejumper', 'runs', 'latest.txt'), `${RUN_ID}\n`);
  return { root, sub, config };
}

/** An io in `cwd` that keeps its run log in a folder of its own, not under the home folder. */
async function ioIn(cwd: string, env: Record<string, string | undefined> = {}): Promise<FakeIo> {
  const logs = await makeTempDir('sj-walk-logs-');
  return fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: logs, ...env });
}

const configLines = (stderr: string): string[] => stderr.split('\n').filter((line) => line.startsWith('config: '));

/** Every command that reads the config, with arguments that get it as far as the load; the same table as config-announce.test.ts. */
const WALKING: Array<{ name: string; argv: string[] }> = [
  { name: 'auth from-chrome', argv: ['auth', 'from-chrome', 'nobody'] },
  { name: 'auth login', argv: ['auth', 'login', 'nobody'] },
  { name: 'crawl', argv: ['crawl', 'http://127.0.0.1:1/'] },
  { name: 'impact', argv: ['impact', '--base', 'HEAD'] },
  { name: 'routes', argv: ['routes'] },
  { name: 'run', argv: ['run'] },
  { name: 'baseline', argv: ['baseline'] },
  { name: 'baseline --crawl', argv: ['baseline', '--crawl', 'http://127.0.0.1:1/'] },
  { name: 'report', argv: ['report', '--print'] },
  { name: 'runs', argv: ['runs'] },
  { name: 'review', argv: ['review'] },
  { name: 'analyze', argv: ['analyze', 'nowhere'] },
  { name: 'plan --refresh', argv: ['plan', '--refresh', '/x'] },
  { name: 'spec proposals', argv: ['spec', 'proposals'] },
];

describe('the config: line', () => {
  it.each(WALKING)('$name prints it once, with the path of the config above, when run below the project', async ({ argv }) => {
    const p = await project();
    const f = await ioIn(p.sub);

    await runCli(argv, f.io);

    expect(configLines(f.stderr())).toEqual([`config: ${p.config}`]);
    expect(f.invocation.configAnnounced).toEqual([p.config]);
  });

  it.each(WALKING)('$name prints no line with --quiet and still uses the file', async ({ argv }) => {
    const p = await project();
    const f = await ioIn(p.sub);

    await runCli(['--quiet', ...argv], f.io);

    expect(configLines(f.stderr())).toEqual([]);
    expect(f.invocation.configAnnounced).toEqual([p.config]);
  });

  it('prints it before the error of a config that cannot be loaded, so the person sees which file it is', async () => {
    const p = await project({ config: BROKEN });
    const f = await ioIn(p.sub);

    const code = await runCli(['routes'], f.io);

    expect(code).toBe(2);
    const [first = '', second = ''] = f.stderr().split('\n');
    expect(first).toBe(`config: ${p.config}`);
    expect(second.startsWith(`error: ${p.config}: unknown config key "bogus"`)).toBe(true);
  });

  it('prints it once for a command that loads the config twice', async () => {
    const p = await project();
    const f = await ioIn(p.sub);

    await runCli(['review'], f.io);

    expect(f.invocation.configLoads).toBe(2);
    expect(configLines(f.stderr())).toEqual([`config: ${p.config}`]);
  });

  it('prints none for a config in the working directory (control)', async () => {
    const p = await project();
    const f = await ioIn(p.root);

    await runCli(['runs'], f.io);

    expect(configLines(f.stderr())).toEqual([]);
    expect(f.invocation.configAnnounced).toEqual([p.config]);
  });

  it('prints none for --config, which never walks, and the file is the one named', async () => {
    const p = await project();
    const f = await ioIn(p.sub);

    await runCli(['--config', p.config, 'runs'], f.io);

    expect(configLines(f.stderr())).toEqual([]);
    expect(f.invocation.configAnnounced).toEqual([p.config]);
  });

  it('leaves stdout as it is, with --json: the same bytes from the folder below as from the project', async () => {
    const p = await project();
    const below = await ioIn(p.sub);
    const at = await ioIn(p.root);

    expect(await runCli(['runs', '--json'], below.io)).toBe(0);
    expect(await runCli(['runs', '--json'], at.io)).toBe(0);

    // the runs folder is the project's, not the folder below it (the lookup went to the project's config)
    expect(JSON.parse(below.stdout())).toMatchObject({ runsDir: join(p.root, '.smokejumper', 'runs'), runs: [{ id: RUN_ID }] });
    expect(below.stdout()).toBe(at.stdout());
    expect(configLines(below.stderr())).toEqual([`config: ${p.config}`]);
  });

  it('names a project folder that has a space in it as it is', async () => {
    const base = await realpath(await makeTempDir('sj-walk-'));
    const root = join(base, 'my proj');
    await mkdir(join(root, '.git'), { recursive: true });
    await mkdir(join(root, 'web'));
    writeFiles(root, { 'smokejumper.config.yaml': CONFIG });
    const f = await ioIn(join(root, 'web'));

    await runCli(['runs'], f.io);

    expect(configLines(f.stderr())).toEqual([`config: ${join(root, 'smokejumper.config.yaml')}`]);
  });
});

describe('the run log', () => {
  /** The `config` events of the one log file a command wrote under `dir`. */
  async function configEvents(dir: string): Promise<unknown[]> {
    const names = (await readdir(dir)).filter((n) => n.endsWith('.jsonl'));
    expect(names).toHaveLength(1);
    const lines = (await readFile(join(dir, names[0] as string), 'utf8')).split('\n').filter((l) => l !== '');
    return lines.map((l) => JSON.parse(l) as { event: string }).filter((e) => e.event === 'config').map(({ event: _event, log: _log, v: _v, t: _t, ...rest }: Record<string, unknown>) => rest);
  }

  it.each([[[]], [['--quiet']]])('records the file a crawl used, found above the working directory, with the flags %j', async (flags) => {
    const p = await project();
    const logs = await makeTempDir('sj-walk-logs-');
    const f = await ioIn(p.sub, { SMOKEJUMPER_LOG_DIR: logs });

    await runCli([...flags, 'crawl', 'http://127.0.0.1:1/'], f.io);

    expect(await configEvents(logs)).toEqual([{ dir: p.root, found: 'above' }]);
  });

  it('is a line that `logs show` knows, so reading the log skips nothing', async () => {
    const p = await project();
    const logs = await makeTempDir('sj-walk-logs-');

    await runCli(['crawl', 'http://127.0.0.1:1/'], (await ioIn(p.sub, { SMOKEJUMPER_LOG_DIR: logs })).io);

    const file = (await readdir(logs)).find((n) => n.endsWith('.jsonl')) as string;
    expect(readLog(join(logs, file)).skipped).toBe(0);
  });

  it('records a config of the working directory too, and one named with --config', async () => {
    const p = await project();
    const here = await makeTempDir('sj-walk-logs-');
    const named = await makeTempDir('sj-walk-logs-');

    await runCli(['crawl', 'http://127.0.0.1:1/'], (await ioIn(p.root, { SMOKEJUMPER_LOG_DIR: here })).io);
    await runCli(['--config', p.config, 'crawl', 'http://127.0.0.1:1/'], (await ioIn(p.sub, { SMOKEJUMPER_LOG_DIR: named })).io);

    expect(await configEvents(here)).toEqual([{ dir: p.root, found: 'cwd' }]);
    expect(await configEvents(named)).toEqual([{ dir: p.root, found: 'flag' }]);
  });
});

describe('when no config is found', () => {
  it('names the folders it looked in, below a project that has none', async () => {
    const p = await project({ config: false });
    const f = await ioIn(p.sub);

    const code = await runCli(['routes'], f.io);

    expect(code).toBe(2);
    expect(f.stderr()).toBe(
      `error: no smokejumper.config.yaml found in ${p.sub} or in a folder above it up to ${p.root}, which holds .git. Create one with: smokejumper init\n`,
    );
  });

  it('keeps the old wording when only the working directory was searched (no .git above)', async () => {
    const p = await project({ config: false, git: false });
    const f = await ioIn(p.sub);

    await runCli(['routes'], f.io);

    expect(f.stderr()).toBe(`error: no smokejumper.config.yaml found in ${p.sub}. Create one with: smokejumper init\n`);
  });

  it('says why when the walk stopped for safety: a folder of another user', async () => {
    const p = await project();
    const f = await ioIn(p.sub);
    f.io.uid = (process.getuid?.() ?? 0) + 1;

    const code = await runCli(['routes'], f.io);

    expect(code).toBe(2);
    // the error says it once (R12): a warning with the same sentence before it is not printed
    expect(f.stderr()).toBe(
      `error: no smokejumper.config.yaml found in ${p.sub} (the folders above were not searched: ${p.sub} is owned by another user). Run it from the project root, or pass --config <path>\n`,
    );
    expect(configLines(f.stderr())).toEqual([]);
  });

  it('says why when GIT_CEILING_DIRECTORIES stopped it', async () => {
    const p = await project();
    const f = await ioIn(p.sub, { GIT_CEILING_DIRECTORIES: p.root });

    await runCli(['routes'], f.io);

    expect(f.stderr()).toBe(
      `error: no smokejumper.config.yaml found in ${p.sub} (the folders above were not searched: GIT_CEILING_DIRECTORIES names ${p.root}). Run it from the project root, or pass --config <path>\n`,
    );
  });

  it('adds the stop to the other endings as well, and cuts control characters from the folders of every ending (S16)', () => {
    const search = { file: null, found: null, lookedUpTo: '/work/a\nb', stopped: 'the folders above are not searched on Windows' } as const;

    expect(noConfigMessage('/work/a b/web', 'none', search)).toBe(
      'no smokejumper.config.yaml found in /work/a b/web or in a folder above it up to /work/a b, which holds .git (the folders above are not searched on Windows)',
    );
    expect(noConfigMessage('/work/a b/web', 'run-made-for', search)).toBe(
      'no smokejumper.config.yaml found in /work/a b/web or in a folder above it up to /work/a b, which holds .git (the folders above are not searched on Windows): run this command in the project the run was made for',
    );
  });

  it('warns, and goes on without a config, when the file above is not the current user’s', async () => {
    const p = await project();
    const f = await ioIn(p.sub);

    const loaded = await loadProjectConfig(f.io, {}, { uid: 1, fileOwner: async (path) => (path === p.config ? 2 : 1) });

    expect(loaded.config).toBeNull();
    const text = `warning: ${p.config} was not loaded: it is owned by another user. Run it from the project root, or pass --config <path>\n`;
    expect(f.stderr()).toBe(text);
  });

  it('keeps that reason in the message of a command that needs a config', async () => {
    const p = await project();

    const loaded = await loadProjectConfig((await ioIn(p.sub)).io, {}, { uid: 1, fileOwner: async (path) => (path === p.config ? 2 : 1) });

    expect(noConfigMessage(loaded.cwd, 'init', loaded.search)).toContain(`(${p.config} was not loaded: it is owned by another user)`);
  });
});

/** The warning lines of a stopped lookup (the ones that say the folders above were not searched, or a file above was not loaded). */
const stopLines = (stderr: string): string[] => stderr.split('\n').filter((line) => line.startsWith('warning: ') && /not searched|not loaded/.test(line));

/** A project whose root everyone can write to, so the walk up from `apps/web` stops there (F10). */
async function openRoot(options: { config?: string | false } = {}): Promise<Project> {
  const p = await project(options);
  await chmod(p.root, 0o777);
  return p;
}

/** The lines that tell the way out of a stopped lookup: whatever their prefix, a command says it once (R12). */
const wayOutLines = (stderr: string): string[] => stderr.split('\n').filter((line) => line.includes('Run it from the project root, or pass --config <path>'));

describe('a lookup that a safety rule stopped (F10)', () => {
  // the ways in that load the config and end with the "no config" error are in WALKING (`run`, `routes`, `impact`, `auth`, `baseline`,
  // `plan --refresh`) or here (`plan` of a route, `plan --all`). `plan --ingest` reads its answer file before the config, so it is not run here.
  const SAYING_ONCE = [...WALKING, { name: 'plan /x', argv: ['plan', '/x'] }, { name: 'plan --all', argv: ['plan', '--all'] }];

  it.each(SAYING_ONCE)('$name says the folder, the reason and the way out once, as a warning or as the error', async ({ argv }) => {
    const p = await openRoot();
    const f = await ioIn(p.sub);

    await runCli(argv, f.io);

    const warning = `warning: the folders above were not searched: ${p.root} can be written by everyone (only ${p.sub} was searched). Run it from the project root, or pass --config <path>`;
    const error = `error: no smokejumper.config.yaml found in ${p.sub} (the folders above were not searched: ${p.root} can be written by everyone). Run it from the project root, or pass --config <path>`;
    const said = wayOutLines(f.stderr());
    expect(said).toHaveLength(1);
    expect([warning, error]).toContain(said[0]);
  });

  it('prints the warning, not an error, where the command goes on without a config (crawl, runs)', async () => {
    const p = await openRoot();
    const f = await ioIn(p.sub);

    await runCli(['runs'], f.io);

    expect(wayOutLines(f.stderr())).toEqual([
      `warning: the folders above were not searched: ${p.root} can be written by everyone (only ${p.sub} was searched). Run it from the project root, or pass --config <path>`,
    ]);
  });

  it('gives no hint that advises init after a stopped lookup: a config is there (R5), and advises it where none is (control)', async () => {
    const stopped = await openRoot();
    const none = await openRoot({ config: false });
    const a = await ioIn(stopped.sub, { CI: '' });
    const b = await ioIn(none.sub, { CI: '' });

    await runCli(['skills', 'install', '--dry-run'], a.io);
    await runCli(['skills', 'install', '--dry-run'], b.io);

    expect(a.stderr()).not.toContain('no smokejumper config yet');
    expect(b.stderr()).toContain('this folder has no smokejumper config yet');
  });

  it('prints no warning, and advises init, where no config stands above (R12)', async () => {
    const p = await openRoot({ config: false });
    const f = await ioIn(p.sub);

    await runCli(['runs'], f.io);
    const code = await runCli(['routes'], f.io);

    expect(code).toBe(2);
    expect(wayOutLines(f.stderr())).toEqual([]);
    expect(stopLines(f.stderr())).toEqual([]);
    expect(f.stderr()).toContain('Create one with: smokejumper init');
  });

  it('prints the warning once for a command that loads the config twice', async () => {
    const p = await openRoot();
    const f = await ioIn(p.sub);

    await loadProjectConfig(f.io, {});
    await loadProjectConfig(f.io, {});

    expect(f.invocation.configLoads).toBe(2);
    expect(stopLines(f.stderr())).toHaveLength(1);
  });

  it('keeps standard output clean JSON when the command goes on without a config, with --json', async () => {
    const p = await openRoot();
    const f = await ioIn(p.sub);

    expect(await runCli(['runs', '--json'], f.io)).toBe(0);

    expect(stopLines(f.stderr())).toHaveLength(1);
    expect(JSON.parse(f.stdout())).toMatchObject({ runs: [] });
  });

  it('does not advise init: the message of a command that needs a config names the way out', async () => {
    const p = await openRoot();
    const f = await ioIn(p.sub);

    expect(await runCli(['routes'], f.io)).toBe(2);

    const lines = f.stderr().split('\n');
    expect(lines.filter((l) => l.startsWith('error: '))).toEqual([
      `error: no smokejumper.config.yaml found in ${p.sub} (the folders above were not searched: ${p.root} can be written by everyone). Run it from the project root, or pass --config <path>`,
    ]);
    expect(f.stderr()).not.toContain('smokejumper init');
  });

  it('does not advise init when a file above was refused either', async () => {
    const p = await project();
    const f = await ioIn(p.sub);

    const loaded = await loadProjectConfig(f.io, {}, { uid: 1, fileOwner: async (path) => (path === p.config ? 2 : 1) });

    expect(noConfigMessage(loaded.cwd, 'init', loaded.search)).toBe(
      `no smokejumper.config.yaml found in ${p.sub} or in a folder above it up to ${p.root}, which holds .git (${p.config} was not loaded: it is owned by another user). Run it from the project root, or pass --config <path>`,
    );
    expect(stopLines(f.stderr())).toEqual([`warning: ${p.config} was not loaded: it is owned by another user. Run it from the project root, or pass --config <path>`]);
  });

  it('still advises init where nothing stopped the lookup (control)', async () => {
    const p = await project({ config: false });
    const f = await ioIn(p.sub);

    expect(await runCli(['routes'], f.io)).toBe(2);

    expect(stopLines(f.stderr())).toEqual([]);
    expect(f.stderr()).toContain('Create one with: smokejumper init');
  });

  it('prints no warning with --config, which never walks', async () => {
    const p = await openRoot();
    const f = await ioIn(p.sub);

    await runCli(['--config', p.config, 'runs'], f.io);

    expect(stopLines(f.stderr())).toEqual([]);
    expect(f.invocation.configAnnounced).toEqual([p.config]);
  });

  it('prints no warning when the config is found above (control)', async () => {
    const p = await project();
    const f = await ioIn(p.sub);

    await runCli(['runs'], f.io);

    expect(stopLines(f.stderr())).toEqual([]);
    expect(configLines(f.stderr())).toEqual([`config: ${p.config}`]);
  });

  it('cuts control characters out of the folder in the warning', async () => {
    const base = await realpath(await makeTempDir('sj-walk-'));
    const root = join(base, 'a\u001b[2Jb');
    const sub = join(root, 'web');
    await mkdir(join(root, '.git'), { recursive: true });
    await mkdir(sub);
    // a config stands above: with none, the lookup says nothing of the stop (R12)
    writeFiles(root, { 'smokejumper.config.yaml': CONFIG });
    await chmod(root, 0o777);
    const f = await ioIn(sub);

    await runCli(['runs'], f.io);

    expect(stopLines(f.stderr())).toEqual([
      `warning: the folders above were not searched: ${join(base, 'a [2Jb')} can be written by everyone (only ${sub.replace('\u001b', ' ')} was searched). Run it from the project root, or pass --config <path>`,
    ]);
  });
});

describe('a leftover code config (D428)', () => {
  const error = (file: string): string => `error: ${file}: configs are YAML since 0.4.0; run \`smokejumper init\` and copy your settings into the new file`;
  const leftover = (mark: string): string => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'ran');\nexport default {};\n`;

  async function withLeftover(): Promise<Project & { mark: string }> {
    const mark = join(await makeTempDir('sj-walk-mark-'), 'ran');
    return { ...(await project({ name: 'smokejumper.config.ts', config: leftover(mark) })), mark };
  }

  /** The commands of the table, and the ways to name a run by its folder, which go on past a config that cannot be loaded. */
  const BY_FOLDER = ['report', 'review', 'analyze'].map((name) => ({ name: `${name} <run folder>`, argv: [name, join('.smokejumper', 'runs', RUN_ID)] }));

  it.each([...WALKING, ...BY_FOLDER])('$name in the project stops on it with the one error, and does not run it', async ({ name, argv }) => {
    const p = await withLeftover();
    const f = await ioIn(p.root);

    const code = await runCli(name === 'report <run folder>' ? [...argv, '--print'] : argv, f.io);

    expect(code).toBe(2);
    expect(f.stderr()).toBe(`${error(p.config)}\n`);
    expect(existsSync(p.mark)).toBe(false);
  });

  it.each(WALKING)('$name below the project stops on it too', async ({ argv }) => {
    const p = await withLeftover();
    const f = await ioIn(p.sub);

    const code = await runCli(argv, f.io);

    expect(code).toBe(2);
    expect(f.stderr().split('\n').filter((line) => line.startsWith('error: '))).toEqual([error(p.config)]);
    expect(existsSync(p.mark)).toBe(false);
  });

  it('in a folder that the walk may not pass is the warning of the stop, not the error', async () => {
    const p = await withLeftover();
    await chmod(p.root, 0o777);
    const f = await ioIn(p.sub);

    expect(await runCli(['runs'], f.io)).toBe(0);

    expect(stopLines(f.stderr())).toHaveLength(1);
    expect(f.stderr()).not.toContain('configs are YAML');
  });
});
