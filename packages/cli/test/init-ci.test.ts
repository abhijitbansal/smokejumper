// `init --ci` writes the GitHub workflow of a project from what the project states (D612): what cannot be read is a line to fill
// in that fails the job, never a guess; nothing is overwritten; and the workflow can do no more than read and comment.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runInit, type InitOptions } from '../src/commands/init';
import { cliVersion } from '../src/version';
import { fakeIo } from './fake-io';

const WORKFLOW = '.github/workflows/smokejumper.yml';
const CI_YML = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.github', 'workflows', 'ci.yml'), 'utf8');

/** the pin of an action as this repository's own workflow writes it */
function pinned(action: string): string {
  const line = new RegExp(`uses: (${action}@[0-9a-f]{40} # v\\d+)`).exec(CI_YML)?.[1];
  if (line === undefined) throw new Error(`ci.yml does not use ${action}`);
  return line;
}

async function repo(files: Record<string, string> = {}, { git = true } = {}): Promise<string> {
  const dir = await makeTempDir('init-ci');
  if (git) await mkdir(join(dir, '.git'), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
  return dir;
}

async function init(cwd: string, options: InitOptions = { ci: true }) {
  const f = fakeIo(cwd);
  const code = await runInit(options, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const manifest = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({ name: 'shop', scripts: { build: 'next build', start: 'next start' }, devDependencies: { smokejumper: cliVersion() }, ...over });

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  'working-directory'?: string;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  concurrency: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<string, { 'runs-on': string; 'timeout-minutes': number; steps: Step[] }>;
}

async function workflow(dir: string): Promise<{ text: string; yaml: Workflow; steps: Step[]; action: Record<string, unknown>; runs: string[] }> {
  const text = await readFile(join(dir, WORKFLOW), 'utf8');
  const yaml = parse(text) as Workflow;
  const steps = Object.values(yaml.jobs).flatMap((job) => job.steps);
  const action = steps.find((step) => step.uses?.startsWith('abhijitbansal/smokejumper/action@'))?.with ?? {};
  return { text, yaml, steps, action, runs: steps.flatMap((step) => step.run ?? []) };
}

const NPM = { 'package.json': manifest(), 'package-lock.json': '{}' };

describe('init --ci', () => {
  it('writes an npm project’s workflow from its lockfile and scripts', async () => {
    const dir = await repo(NPM);
    const r = await init(dir);

    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`created ${WORKFLOW}`);
    expect(r.stdout).not.toContain('fill in');
    const w = await workflow(dir);
    expect(w.runs).toEqual(['npm ci', 'npm run build']);
    expect(w.action).toEqual({ 'base-url': 'http://localhost:3000', 'start-command': 'npm start', 'api-key': '${{ secrets.SMOKEJUMPER_API_KEY }}' });
    expect(w.steps.at(-1)?.uses).toBe(`abhijitbansal/smokejumper/action@v${cliVersion()}`);
    // the config is written too, as init writes it without the flag
    expect(existsSync(join(dir, 'smokejumper.config.yaml'))).toBe(true);
  });

  it('gives the job no more than it needs, on pull requests only, and pins what it uses as this repository does', async () => {
    const dir = await repo(NPM);
    await init(dir);
    const w = await workflow(dir);

    expect(Object.keys(w.yaml.on)).toEqual(['pull_request']);
    expect(w.text).not.toContain('pull_request_target');
    expect(w.yaml.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
    expect(w.yaml.concurrency).toEqual({ group: 'smokejumper-${{ github.ref }}', 'cancel-in-progress': true });
    expect(Object.keys(w.yaml.jobs)).toEqual(['smokejumper']);
    expect(w.yaml.jobs.smokejumper?.['runs-on']).toBe('ubuntu-latest');
    expect(w.yaml.jobs.smokejumper?.['timeout-minutes']).toBe(15);
    expect(w.steps[0]?.with).toEqual({ 'fetch-depth': 0, 'persist-credentials': false });
    expect(w.text).toContain(`uses: ${pinned('actions/checkout')}`);
    expect(w.text).toContain(`uses: ${pinned('actions/setup-node')}`);
    // the one expression with a secret is the model key, and no run script holds an expression
    expect(w.text.match(/secrets\.\w+/g)).toEqual(['secrets.SMOKEJUMPER_API_KEY']);
    expect(w.runs.filter((run) => run.includes('${{'))).toEqual([]);
  });

  it('writes no key into any file, whatever the environment holds', async () => {
    const dir = await repo(NPM);
    const f = fakeIo(dir, { SMOKEJUMPER_API_KEY: 'sk-test-0123456789abcdef', SMOKEJUMPER_HEADERS: 'x-token: hunter2' });
    await runInit({ ci: true }, f.io);

    const written = await readFile(join(dir, WORKFLOW), 'utf8');
    for (const secret of ['sk-test-0123456789abcdef', 'hunter2']) expect(written + f.stdout() + f.stderr()).not.toContain(secret);
  });

  it('names the secret that ci.ai on needs', async () => {
    const off = await init(await repo(NPM));
    expect(off.stdout).toContain('to let CI call a model, set ci.ai: on and create the repository secret SMOKEJUMPER_API_KEY');

    const on = await init(await repo({ ...NPM, 'smokejumper.config.yaml': 'baseURL: http://localhost:3000\nci:\n  ai: "on"\n' }));
    expect(on.stdout).toContain('ci.ai is on: create the repository secret SMOKEJUMPER_API_KEY');
  });

  it.each([
    ['pnpm with packageManager', { 'package.json': manifest({ packageManager: 'pnpm@10.4.1' }), 'pnpm-lock.yaml': '' }, ['pnpm install --frozen-lockfile', 'pnpm run build'], 'pnpm start'],
    ['yarn 1', { 'package.json': manifest(), 'yarn.lock': '' }, ['yarn install --frozen-lockfile', 'yarn run build'], 'yarn start'],
    [
      'yarn with node_modules',
      { 'package.json': manifest({ packageManager: 'yarn@4.6.0' }), 'yarn.lock': '', '.yarnrc.yml': 'nodeLinker: node-modules\n' },
      ['corepack enable', 'yarn install --immutable', 'yarn run build'],
      'yarn start',
    ],
  ])('takes the commands of the package manager: %s', async (_name, files, runs, start) => {
    const dir = await repo(files);
    const r = await init(dir);

    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain('fill in');
    const w = await workflow(dir);
    expect(w.runs).toEqual(runs);
    expect(w.action['start-command']).toBe(start);
  });

  it('sets pnpm up from packageManager, and asks for the version when the project names none', async () => {
    const named = await repo({ 'package.json': manifest({ packageManager: 'pnpm@10.4.1' }), 'pnpm-lock.yaml': '' });
    await init(named);
    const first = await workflow(named);
    expect(first.text).toContain(`uses: ${pinned('pnpm/action-setup')}`);
    expect(first.steps.find((s) => s.uses?.startsWith('pnpm/'))?.with).toBeUndefined();

    const unnamed = await repo({ 'package.json': manifest(), 'pnpm-lock.yaml': '' });
    const r = await init(unnamed);
    expect(r.stdout).toContain('fill in the pnpm version');
    const second = await workflow(unnamed);
    expect(second.steps.find((s) => s.uses?.startsWith('pnpm/'))?.with).toEqual({ version: null });
    expect(second.text).toMatch(/version: +# FILL IN/);
  });

  it.each([
    ['no lockfile', { 'package.json': manifest() }, 'no lockfile'],
    ['two lockfiles', { 'package.json': manifest(), 'package-lock.json': '{}', 'yarn.lock': '' }, 'package-lock.json and yarn.lock'],
    ['a lockfile of another manager than packageManager', { 'package.json': manifest({ packageManager: 'pnpm@10.4.1' }), 'package-lock.json': '{}' }, 'packageManager says pnpm'],
    ['bun', { 'package.json': manifest(), 'bun.lock': '' }, 'bun'],
  ])('does not guess the install command with %s: the step fails until it is filled in', async (_name, files, why) => {
    const dir = await repo(files);
    const r = await init(dir);

    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`fill in the install command: .*${why}`));
    const w = await workflow(dir);
    expect(w.text).toContain('# FILL IN');
    expect(w.runs[0]).toMatch(/^echo '[^']*fill in the install command[^']*' && exit 1$/);
    expect(w.runs.join('\n')).not.toMatch(/npm ci|yarn install|pnpm install/);
  });

  it('leaves out the build step of a project that has no build script, and says so in the file', async () => {
    const dir = await repo({ 'package.json': manifest({ scripts: { start: 'node server.js' } }), 'package-lock.json': '{}' });
    await init(dir);
    const w = await workflow(dir);

    expect(w.runs).toEqual(['npm ci']);
    expect(w.text).toContain('# package.json has no build script');
  });

  it.each([
    ['--port in the start script', { start: 'next start --port 4100' }, 'npm start', 'http://localhost:4100', false],
    ['-p in the start script', { start: 'next start -p 4200' }, 'npm start', 'http://localhost:4200', false],
    ['PORT= in the start script', { start: 'PORT=4300 node server.js' }, 'npm start', 'http://localhost:4300', false],
    ['vite preview, with no start script', { preview: 'vite preview', dev: 'vite' }, 'npm run preview', 'http://localhost:4173', true],
    ['a start script of its own', { start: 'node server.js' }, 'npm start', 'http://localhost:3000', true],
  ])('reads the address from %s', async (_name, scripts, start, url, check) => {
    const dir = await repo({ 'package.json': manifest({ scripts }), 'package-lock.json': '{}' });
    const r = await init(dir);
    const w = await workflow(dir);

    expect(w.action).toMatchObject({ 'start-command': start, 'base-url': url });
    expect(r.stdout.includes('check base-url')).toBe(check);
    expect(/base-url: \S+ +# CHECK/.test(w.text)).toBe(check);
  });

  // GitHub evaluates an expression in an input: a config of the project must not be able to put one into the file
  it('writes no expression that stands in the baseURL of the config', async () => {
    const dir = await repo({
      'package.json': manifest({ scripts: { start: 'node server.js' } }),
      'package-lock.json': '{}',
      // `$$` is how a config writes a literal `$`
      'smokejumper.config.yaml': 'baseURL: "http://localhost:3000/shop#$$' + '{{ secrets.OTHER }}"\n',
    });
    const r = await init(dir);
    const w = await workflow(dir);

    expect([r.stderr, w.action['base-url']]).toEqual(['', 'http://localhost:3000/shop']);
    expect(w.text).not.toContain('secrets.OTHER');
  });

  it('asks for the start command when there is no start or preview script, and never takes the dev script', async () => {
    const dir = await repo({ 'package.json': manifest({ scripts: { build: 'vite build', dev: 'vite' } }), 'package-lock.json': '{}' });
    const r = await init(dir);
    const w = await workflow(dir);

    expect(r.stdout).toContain('fill in the start command: package.json has no start or preview script');
    expect(w.action['start-command']).toBeUndefined();
    expect(w.text).toMatch(/# start-command: +# FILL IN/);
    expect(w.runs.at(-1)).toMatch(/^echo '[^']*fill in the start command[^']*' && exit 1$/);
    expect(w.runs.join('\n')).not.toContain('dev');
  });

  it('says that smokejumper has to be a dependency when the project lists none', async () => {
    const dir = await repo({ 'package.json': manifest({ devDependencies: {} }), 'package-lock.json': '{}' });
    const r = await init(dir);

    expect(r.stdout).toContain(`fill in the dependency: npm install --save-dev smokejumper@${cliVersion()}`);
  });

  it.each([
    ['.nvmrc', '22.18.0\n', { 'node-version-file': '.nvmrc' }, false],
    ['.node-version', 'v24\n', { 'node-version-file': '.node-version' }, false],
    ['.nvmrc', '20\n', { 'node-version': 24 }, true],
    ['.nvmrc', 'lts/iron\n', { 'node-version': 24 }, true],
    ['.nvmrc', 'lts/Hydrogen\n', { 'node-version': 24 }, true],
    ['.nvmrc', 'lts/jod\n', { 'node-version-file': '.nvmrc' }, false],
    ['.nvmrc', 'lts/*\n', { 'node-version-file': '.nvmrc' }, false],
  ])('takes Node from %s (%j)', async (file, content, expected, check) => {
    const dir = await repo({ ...NPM, [file]: content });
    const r = await init(dir);
    const w = await workflow(dir);

    expect(w.steps.find((s) => s.uses?.startsWith('actions/setup-node'))?.with).toEqual(expected);
    expect(r.stdout.includes('check the Node version')).toBe(check);
  });

  it('writes the workflow of an app in a folder of a repository at the root, and installs where the lockfile is', async () => {
    const dir = await repo({ 'package.json': JSON.stringify({ workspaces: ['apps/*'] }), 'package-lock.json': '{}', 'apps/web/package.json': manifest() });
    const r = await init(join(dir, 'apps', 'web'));

    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`created ../../${WORKFLOW}`);
    expect(existsSync(join(dir, 'apps', 'web', '.github'))).toBe(false);
    const w = await workflow(dir);
    expect(w.action['working-directory']).toBe('apps/web');
    expect(w.steps.find((s) => s.run === 'npm ci')?.['working-directory']).toBeUndefined();
    expect(w.steps.find((s) => s.run === 'npm run build')?.['working-directory']).toBe('apps/web');
  });

  it('passes the folders of the config that are not the default ones', async () => {
    const dir = await repo({ ...NPM, 'smokejumper.config.yaml': 'baseURL: http://localhost:3000\nspecsDir: qa/specs\nrunsDir: qa/runs\n' });
    await init(dir);

    expect((await workflow(dir)).action).toMatchObject({ 'specs-dir': 'qa/specs', 'runs-dir': 'qa/runs' });
  });

  it.each([WORKFLOW, '.github/workflows/smokejumper.yaml'])('never overwrites a workflow that is there (%s)', async (there) => {
    const dir = await repo({ ...NPM, [there]: 'name: mine\n' });
    const r = await init(dir);

    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`skipped ${there} (already exists)`);
    expect(await readFile(join(dir, there), 'utf8')).toBe('name: mine\n');
    expect(existsSync(join(dir, WORKFLOW))).toBe(there === WORKFLOW);
  });

  it('does not write through a link, and writes nothing at all', async () => {
    const dir = await repo(NPM);
    const elsewhere = await repo();
    await symlink(elsewhere, join(dir, '.github'));
    const r = await init(dir);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('.github');
    expect(r.stderr).toContain('Nothing was written.');
    expect(existsSync(join(elsewhere, 'workflows'))).toBe(false);
    expect(existsSync(join(dir, 'smokejumper.config.yaml'))).toBe(false);
  });

  it('refuses a folder name that would be read as an expression', async () => {
    const dir = await repo({ 'apps/${{ github.token }}/package.json': manifest() });
    const r = await init(join(dir, 'apps', '${{ github.token }}'));

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('folder name');
    expect(existsSync(join(dir, '.github'))).toBe(false);
  });

  it('writes into the folder itself outside a git repository, and says that the root of the repository is its place', async () => {
    const dir = await repo(NPM, { git: false });
    const r = await init(dir);

    expect(r.code).toBe(0);
    expect(existsSync(join(dir, WORKFLOW))).toBe(true);
    expect(r.stdout).toContain('check the place of the workflow: this folder is not in a git repository');
  });

  it('is refused beside --print-config, which writes nothing', async () => {
    const dir = await repo(NPM);
    const r = await init(dir, { ci: true, printConfig: true });

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--ci and --print-config do not go together');
    expect(existsSync(join(dir, '.github'))).toBe(false);
  });
});

describe('init without --ci', () => {
  it('writes no workflow and names the flag that does', async () => {
    const dir = await repo(NPM);
    const r = await init(dir, {});

    expect(r.code).toBe(0);
    expect(existsSync(join(dir, '.github'))).toBe(false);
    expect(r.stdout).toContain('no CI workflow written: npx smokejumper init --ci writes one for GitHub Actions');
  });

  it('says nothing about it when the repository has the workflow already', async () => {
    const dir = await repo({ ...NPM, [WORKFLOW]: 'name: mine\n' });

    expect((await init(dir, {})).stdout).not.toContain('init --ci');
  });
});
