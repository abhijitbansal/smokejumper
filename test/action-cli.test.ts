import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateEnv, loadAction, parseOutputs, root, runScript, step, type Ran } from './action-shared';

const VERSION = (JSON.parse(readFileSync(join(root, 'packages/cli/package.json'), 'utf8')) as { version: string }).version;

/** A CLI with the command `ci`. One without it answers `ci --help` with its general help and exit 0, as 0.8.2 does. */
const NEW_CLI = '#!/usr/bin/env bash\nif [ "$1" = ci ]; then echo "Usage: smokejumper ci [options]"; else echo 9.9.9; fi\n';
const OLD_CLI = '#!/usr/bin/env bash\nif [ "$1" = --version ]; then echo 0.8.2; else echo "Usage: smokejumper [options] [command]"; fi\n';
const BROKEN_CLI = '#!/usr/bin/env bash\necho "SyntaxError: Unexpected token (fake)" >&2\nexit 1\n';

// Which smokejumper the Action runs (D682): the project's own, or this version of it when the project names none.
describe('the step that finds the CLI', () => {
  let dir: string;
  let workspace: string;
  let temp: string;
  let bin: string;

  const write = (file: string, text: string, mode = 0o644): void => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    chmodSync(file, mode);
  };
  const packageJson = (folder: string, value: unknown): void => write(join(folder, 'package.json'), JSON.stringify(value));
  const install = (folder: string, cli: string): string => {
    const file = join(folder, 'node_modules/.bin/smokejumper');
    write(file, cli, 0o755);
    return file;
  };

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'smokejumper-action-cli-')));
    workspace = join(dir, 'work space');
    temp = join(dir, 'runner-temp');
    bin = join(dir, 'bin');
    for (const d of [workspace, temp, bin]) mkdirSync(d, { recursive: true });
    // stands in for npm: records what it is asked, and installs the CLI of FAKE_INSTALLS where --prefix says
    write(
      join(bin, 'npm'),
      [
        '#!/usr/bin/env bash',
        'printf "%s\\n" "$@" > "$FAKE_NPM_ARGS"',
        'if [ -z "${FAKE_INSTALLS:-}" ]; then echo "npm error 404 (fake)" >&2; exit 1; fi',
        'mkdir -p "$3/node_modules/.bin" && printf "%s" "$FAKE_INSTALLS" > "$3/node_modules/.bin/smokejumper" && chmod +x "$3/node_modules/.bin/smokejumper"',
        '',
      ].join('\n'),
      0o755,
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const npmArgs = (): string[] | null => (existsSync(join(dir, 'npm-args')) ? readFileSync(join(dir, 'npm-args'), 'utf8').trimEnd().split('\n') : null);

  async function find(cwd: string, env: Record<string, string> = {}): Promise<Ran & { bin: string | undefined; playwright: string | undefined }> {
    const s = step(loadAction().action, 'cli');
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const ran = await runScript(s.run ?? '', {
      cwd,
      scriptDir: dir,
      env: {
        ...evaluateEnv(s.env, {}),
        PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, GITHUB_OUTPUT: output, GITHUB_WORKSPACE: workspace, RUNNER_TEMP: temp,
        FAKE_NPM_ARGS: join(dir, 'npm-args'), FAKE_INSTALLS: NEW_CLI, ...env,
      },
    });
    const { bin: found, playwright } = parseOutputs(output);
    return { ...ran, bin: found, playwright };
  }

  it('names the version of this release', () => {
    expect(step(loadAction().action, 'cli').env?.SJ_VERSION).toBe(VERSION);
  });

  it('takes the CLI of the project', async () => {
    packageJson(workspace, { devDependencies: { smokejumper: '^9.0.0' } });
    const own = install(workspace, NEW_CLI);
    expect(await find(workspace)).toMatchObject({ code: 0, bin: own });
    expect(npmArgs()).toBeNull();
  });

  it('takes the CLI that a monorepo installed in the folder above working-directory', async () => {
    const own = install(workspace, NEW_CLI);
    const inner = join(workspace, 'apps/web');
    packageJson(inner, { devDependencies: { smokejumper: '*' } });
    expect(await find(inner)).toMatchObject({ code: 0, bin: own });
  });

  it('does not look above a workspace that is reached by a link', async () => {
    install(dir, NEW_CLI);
    const link = join(dir, 'link');
    symlinkSync(workspace, link);
    const ran = await find(workspace, { GITHUB_WORKSPACE: link });
    expect(ran).toMatchObject({ code: 0, bin: join(temp, 'smokejumper/node_modules/.bin/smokejumper') });
  });

  it('says which one it uses', async () => {
    const own = install(workspace, NEW_CLI);
    expect((await find(workspace)).stdout).toBe(`smokejumper: using ${own}\n`);
  });

  it('takes the nearest of two', async () => {
    install(workspace, OLD_CLI);
    const inner = join(workspace, 'web');
    const own = install(inner, NEW_CLI);
    expect(await find(inner)).toMatchObject({ code: 0, bin: own });
  });

  it('takes a CLI that the job installed for the whole machine', async () => {
    write(join(bin, 'smokejumper'), NEW_CLI, 0o755);
    expect(await find(workspace)).toMatchObject({ code: 0, bin: join(bin, 'smokejumper') });
    expect(npmArgs()).toBeNull();
  });

  it('refuses a CLI that is older than the command ci, though it answers ci --help', async () => {
    install(workspace, OLD_CLI);
    const ran = await find(workspace);
    expect(ran.code).toBe(2);
    expect(ran.bin).toBeUndefined();
    expect(ran.stdout).toContain('::error::smokejumper: the smokejumper of this project (0.8.2) has no ci command; it needs 0.9.0 or later');
    expect(npmArgs()).toBeNull();
  });

  it('shows why a CLI does not start, with the version of Node.js', async () => {
    install(workspace, BROKEN_CLI);
    const ran = await find(workspace);
    expect(ran.code).toBe(2);
    expect(ran.stdout + ran.stderr).toContain('SyntaxError: Unexpected token (fake)');
    expect(ran.stdout).toContain(`does not start with Node.js ${process.version}`);
  });

  it.each([
    ['the folder of the config', '.'],
    ['a folder above it', '..'],
  ])('asks for the install when %s lists smokejumper and nothing is installed', async (_where, up) => {
    const inner = join(workspace, 'web');
    mkdirSync(inner);
    packageJson(join(inner, up), { devDependencies: { smokejumper: '^0.9.0' } });
    const ran = await find(inner);
    expect(ran.code).toBe(2);
    expect(ran.stdout).toContain('::error::smokejumper: smokejumper is not installed');
    expect(ran.stdout).toContain('Install the dependencies of the project before this action');
    expect(npmArgs()).toBeNull();
  });

  it.each([
    ['no package.json', null],
    ['a package.json that does not name it', { name: 'x', dependencies: { astro: '1' } }],
    ['a package.json that is no object of the usual shape', []],
  ])('brings its own exact version for a project with %s, and leaves nothing in the project', async (_what, manifest) => {
    if (manifest !== null) packageJson(workspace, manifest);
    const before = readdirSync(workspace);
    const ran = await find(workspace);
    expect(ran).toMatchObject({ code: 0, bin: join(temp, 'smokejumper/node_modules/.bin/smokejumper') });
    expect(npmArgs()).toEqual(['install', '--prefix', join(temp, 'smokejumper'), '--ignore-scripts', '--no-audit', '--no-fund', `smokejumper@${VERSION}`]);
    expect(readdirSync(workspace)).toEqual(before);
  });

  it('hands on the Playwright beside its own copy, and none for the CLI of a project', async () => {
    expect((await find(workspace)).playwright).toBe(join(temp, 'smokejumper/node_modules/.bin/playwright'));
    install(workspace, NEW_CLI);
    expect((await find(workspace)).playwright).toBeUndefined();
  });

  it('reads a package.json that starts with a byte order mark', async () => {
    write(join(workspace, 'package.json'), `\uFEFF${JSON.stringify({ devDependencies: { smokejumper: '^0.9.0' } })}`);
    const ran = await find(workspace);
    expect([ran.code, npmArgs()]).toEqual([2, null]);
    expect(ran.stdout).toContain('smokejumper is not installed');
  });

  it('installs nothing beside a package.json that it cannot read, since that may name another version', async () => {
    write(join(workspace, 'package.json'), '{ "devDependencies": { "smokejumper": "0.9.0", } }');
    const ran = await find(workspace);
    expect([ran.code, npmArgs()]).toEqual([2, null]);
    expect(ran.stdout).toContain(`::error::smokejumper: ${join(workspace, 'package.json')} is not valid JSON`);
  });

  it("names the linker for a project with Yarn Plug'n'Play, which has no node_modules", async () => {
    packageJson(workspace, { devDependencies: { smokejumper: '^0.9.0' } });
    write(join(workspace, '.pnp.cjs'), '');
    const ran = await find(workspace);
    expect(ran.code).toBe(2);
    expect(ran.stdout).toContain('nodeLinker: node-modules');
  });

  it('ends with exit 2 when npm cannot install it', async () => {
    const ran = await find(workspace, { FAKE_INSTALLS: '' });
    expect(ran.code).toBe(2);
    expect(ran.stdout).toContain(`::error::smokejumper: npm could not install smokejumper@${VERSION}`);
    expect(ran.stderr).toContain('npm error 404 (fake)');
  });

  it('says what is missing on a runner without Node.js', async () => {
    const ran = await find(workspace, { PATH: '/usr/bin:/bin' });
    expect(ran.code).toBe(2);
    expect(ran.stdout).toContain('::error::smokejumper: this runner has no Node.js. Add actions/setup-node before this action');
  });
});
