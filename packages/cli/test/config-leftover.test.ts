// A config of 0.3 (`smokejumper.config.{ts,mts,mjs,js}`) that is still in a project (D428): commands say that it is no longer
// read, `init` writes the YAML file beside it, and the file is never opened or run. That every command stops on one is in
// config-walk.test.ts, which has the table of the commands.
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';

const NAMES = ['smokejumper.config.ts', 'smokejumper.config.mts', 'smokejumper.config.mjs', 'smokejumper.config.js'];
const YAML = 'baseURL: http://127.0.0.1:1\n';
const GOES_ON = 'configs are YAML since 0.4.0; run `smokejumper init` and copy your settings into the new file';
const unread = (name: string): string =>
  `warning: ${name} is no longer read (configs are YAML since 0.4.0): copy your settings into smokejumper.config.yaml, then delete it\n`;

/** A code config that writes `mark` if it is ever run. It is plain JavaScript, so it would run under any of the four names. */
const marking = (mark: string): string =>
  `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(mark)}, 'ran');\nexport default { baseURL: 'http://127.0.0.1:1' };\n`;

interface Folder {
  cwd: string;
  /** the file the code config writes when it runs */
  mark: string;
}

async function folder(files: Record<string, string | 'leftover'>): Promise<Folder> {
  const cwd = await realpath(await makeTempDir('sj-leftover-'));
  const mark = join(cwd, 'ran');
  for (const [name, text] of Object.entries(files)) await writeFile(join(cwd, name), text === 'leftover' ? marking(mark) : text);
  return { cwd, mark };
}

async function run(cwd: string, argv: string[], env: Record<string, string | undefined> = {}) {
  const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: await makeTempDir('sj-leftover-logs-'), ...env });
  const code = await runCli(argv, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

describe('the leftover file of these tests', () => {
  it('writes its mark when it is run (control: without this, "never run" proves nothing)', async () => {
    const p = await folder({ 'control.mjs': 'leftover' });

    await import(pathToFileURL(join(p.cwd, 'control.mjs')).href);

    expect(existsSync(p.mark)).toBe(true);
  });
});

describe('a leftover code config in the working directory', () => {
  it.each(NAMES)('%s stops a command that works with no config, and is not run', async (name) => {
    const p = await folder({ [name]: 'leftover' });

    const r = await run(p.cwd, ['crawl', 'http://127.0.0.1:1/']);

    expect(r).toEqual({ code: 2, stdout: '', stderr: `error: ${join(p.cwd, name)}: ${GOES_ON}\n` });
    expect(existsSync(p.mark)).toBe(false);
  });

  it('is ignored beside a YAML config: no error, and it is not run', async () => {
    const p = await folder({ 'smokejumper.config.ts': 'leftover', 'smokejumper.config.yaml': YAML });

    const r = await run(p.cwd, ['runs', '--json']);

    expect([r.code, r.stderr]).toEqual([0, '']);
    expect(existsSync(p.mark)).toBe(false);
  });
});

describe('--config naming a code file', () => {
  it.each([...NAMES, 'other.cjs'])('%s: configs are YAML now, and the file is not run', async (name) => {
    const p = await folder({ [name]: 'leftover', 'smokejumper.config.yaml': YAML });

    const r = await run(p.cwd, ['--config', name, 'routes']);

    expect([r.code, r.stderr]).toEqual([2, `error: ${join(p.cwd, name)}: ${GOES_ON}\n`]);
    expect(existsSync(p.mark)).toBe(false);
  });

  it('with another ending names the two endings a config has', async () => {
    const p = await folder({ 'config.json': '{"baseURL":"http://127.0.0.1:1"}' });

    const r = await run(p.cwd, ['--config', 'config.json', 'routes']);

    expect([r.code, r.stderr]).toEqual([2, `error: ${join(p.cwd, 'config.json')}: a config is a YAML file: its name must end in .yaml or .yml\n`]);
  });

  it('is described by --help with the endings and the default names', async () => {
    const r = await run(await makeTempDir('sj-leftover-'), ['--help']);

    expect(r.stdout.replace(/\s+/g, ' ')).toContain(
      'path to the config file, .yaml or .yml (default: smokejumper.config.yaml or .yml in --cwd, or in a folder above it, up to the one with .git)',
    );
  });
});

describe('init where a leftover config is', () => {
  it.each(NAMES)('writes the YAML config beside %s, warns that the old file is not read, and leaves it as it is', async (name) => {
    const p = await folder({ [name]: 'leftover' });

    const r = await run(p.cwd, ['init'], { CI: 'true' });

    expect([r.code, r.stderr]).toEqual([0, unread(name)]);
    expect(r.stdout.split('\n')[0]).toBe('created smokejumper.config.yaml (framework generic: no package.json)');
    expect(await readFile(join(p.cwd, 'smokejumper.config.yaml'), 'utf8')).toContain('\nbaseURL: ');
    expect(await readFile(join(p.cwd, name), 'utf8')).toBe(marking(p.mark));
    expect(existsSync(p.mark)).toBe(false);
  });

  it('warns of each of two leftover files', async () => {
    const p = await folder({ 'smokejumper.config.ts': 'leftover', 'smokejumper.config.js': 'leftover' });

    const r = await run(p.cwd, ['init'], { CI: 'true' });

    expect(r.stderr).toBe(`${unread('smokejumper.config.ts')}${unread('smokejumper.config.js')}`);
  });

  it('says nothing of one beside a YAML config, which it leaves', async () => {
    const p = await folder({ 'smokejumper.config.ts': 'leftover', 'smokejumper.config.yaml': YAML });

    const r = await run(p.cwd, ['init'], { CI: 'true' });

    expect([r.code, r.stderr]).toEqual([0, '']);
    expect(r.stdout.split('\n')[0]).toBe('skipped smokejumper.config.yaml (already exists)');
    expect(await readFile(join(p.cwd, 'smokejumper.config.yaml'), 'utf8')).toBe(YAML);
  });

  it('says nothing with --print-config, which writes nothing', async () => {
    const p = await folder({ 'smokejumper.config.ts': 'leftover' });

    const r = await run(p.cwd, ['init', '--print-config'], { CI: 'true' });

    expect([r.code, r.stderr]).toEqual([0, '']);
    expect(existsSync(join(p.cwd, 'smokejumper.config.yaml'))).toBe(false);
  });

  it('ends the error: the command that stopped goes on once init has run', async () => {
    const p = await folder({ 'smokejumper.config.ts': 'leftover' });
    expect((await run(p.cwd, ['runs'])).code).toBe(2);

    await run(p.cwd, ['init'], { CI: 'true' });
    const r = await run(p.cwd, ['runs', '--json']);

    expect([r.code, r.stderr]).toEqual([0, '']);
  });
});

/** A project with `.git` and a leftover config at its root, and the folder `apps/web` below it. */
async function monorepo(): Promise<{ root: string; app: string; mark: string }> {
  const root = await realpath(await makeTempDir('sj-leftover-'));
  const app = join(root, 'apps', 'web');
  const mark = join(root, 'ran');
  await mkdir(app, { recursive: true });
  await mkdir(join(root, '.git'));
  await writeFile(join(root, 'smokejumper.config.ts'), marking(mark));
  // the walk above the folder refuses what others can write to: modes of a plain checkout, whatever the umask of the machine is
  for (const dir of [root, join(root, 'apps'), app]) await chmod(dir, 0o755);
  await chmod(join(root, 'smokejumper.config.ts'), 0o644);
  return { root, app, mark };
}

describe('init in a folder below a leftover config', () => {
  it('writes nothing there, and names the folder to run it in', async () => {
    const p = await monorepo();

    const r = await run(p.app, ['init'], { CI: 'true' });

    expect([r.code, r.stderr]).toEqual([0, '']);
    const leftover = join('..', '..', 'smokejumper.config.ts');
    expect(r.stdout).toBe(`skipped smokejumper.config.yaml (${leftover} is no longer read, configs are YAML since 0.4.0; run smokejumper init --cwd ${join('..', '..')} to replace it)\n`);
    expect(existsSync(join(p.app, 'smokejumper.config.yaml'))).toBe(false);
  });

  it('ends the error when its advice is followed', async () => {
    const p = await monorepo();
    expect((await run(p.app, ['runs'])).stderr).toContain(GOES_ON);

    await run(p.app, ['init', '--cwd', join('..', '..')], { CI: 'true' });
    const r = await run(p.app, ['runs', '--json']);

    expect([r.code, r.stderr]).toEqual([0, `config: ${join(p.root, 'smokejumper.config.yaml')}\n`]);
    expect(existsSync(p.mark)).toBe(false);
  });
});
