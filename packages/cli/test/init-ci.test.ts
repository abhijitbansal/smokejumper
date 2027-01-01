// `init --ci` writes the GitHub workflow of a project from what the project states (D612): what cannot be read is a line to fill
// in that fails the job, never a guess; nothing is overwritten; and the workflow can do no more than read and comment.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { CONFIG_REFERENCE, loadConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runInit, type InitOptions } from '../src/commands/init';
import { runCli } from '../src/program';
import { cliVersion } from '../src/version';
import { fakeIo } from './fake-io';

const WORKFLOW = '.github/workflows/smokejumper.yml';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CI_YML = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

/** Each input of the Action: written into the workflow with its default, or left out with the reason. A new input has to be sorted in. */
const WRITTEN = { 'working-directory': '.', 'upload-traces': 'false', 'upload-signed-in': 'false', 'retention-days': '7' };
const LEFT_OUT = {
  'base-url': 'wins over ci.app.url',
  'start-command': 'wins over ci.app',
  mode: 'wins over ci.scope',
  judge: 'wins over ci.ai',
  'wait-timeout': 'wins over ci.app.waitSeconds',
  'base-ref': 'GitHub says it',
  'github-token': 'GitHub gives it',
  headers: 'only for a protected preview',
  'specs-dir': 'no longer needed',
  'runs-dir': 'no longer needed',
};
const API_KEY = { 'api-key': '${{ secrets.SMOKEJUMPER_API_KEY }}' };
/** What `ci` holds in a new config besides `app`, and what `app` holds besides how the app starts. */
const CI = { test: 'auto', gate: false, checks: 'all', scope: 'changed', ai: 'off' };
const WAIT = { waitSeconds: 300 };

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

/** The `ci` block of the config that `init` wrote. */
const ciOf = async (dir: string): Promise<{ gate?: boolean; app?: Record<string, unknown> }> =>
  (parse(await readFile(join(dir, 'smokejumper.config.yaml'), 'utf8')) as { ci?: Record<string, never> }).ci ?? {};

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
    // how the app starts and what counts is in the config, so the workflow has nothing to keep in step with it
    expect(w.action).toEqual({ ...WRITTEN, ...API_KEY });
    expect(w.steps.at(-1)?.uses).toBe(`abhijitbansal/smokejumper/action@v${cliVersion()}`);
    expect(await ciOf(dir)).toEqual({ ...CI, app: { start: 'npm start', url: 'http://localhost:3000', ...WAIT } });
    expect(r.stdout).toContain('ci.gate is false, so CI only reports: look at the first results, then remove that line');
  });

  it('writes every ci setting that has a default, on and with its explanation, so that the file shows what CI does', async () => {
    const dir = await repo(NPM);
    await init(dir);
    const text = await readFile(join(dir, 'smokejumper.config.yaml'), 'utf8');
    const { ci } = (await loadConfig(dir, undefined, { env: {} })) ?? {};

    const rows = CONFIG_REFERENCE.filter((row) => row.section === 'ci' && row.default !== undefined);
    const valueAt = (path: string): unknown => path.split('.').slice(1).reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], ci);
    expect(rows.length).toBeGreaterThan(0);
    // the gate is the one that is not at its default: a new setup only reports
    expect(rows.filter((row) => valueAt(row.path) !== row.default).map((row) => row.path)).toEqual(['ci.gate']);
    expect(rows.filter((row) => !new RegExp(`\\n *# ${row.doc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n *${row.path.split('.').at(-1)}: `).test(text)).map((row) => row.path)).toEqual([]);
    // a reader of YAML 1.1 takes a bare off for false
    expect(text).toContain("\n  ai: 'off'\n");
  });

  it('writes a config that smokejumper ci accepts', async () => {
    const dir = await repo(NPM);
    await init(dir);
    const f = fakeIo(dir);

    expect(await runCli(['ci', '--print'], f.io), f.stderr()).toBe(0);
    expect(f.stdout()).toMatch(/^gate .*\[config\]$/m);
  });

  it('sorts every input of the Action: written with its default, or left to the config', async () => {
    const { inputs } = parse(readFileSync(join(ROOT, 'action', 'action.yml'), 'utf8')) as { inputs: Record<string, { default?: string }> };

    expect(Object.keys(inputs).sort()).toEqual([...Object.keys(WRITTEN), ...Object.keys(LEFT_OUT), ...Object.keys(API_KEY)].sort());
    expect(Object.fromEntries(Object.keys(WRITTEN).map((name) => [name, inputs[name]?.default]))).toEqual(WRITTEN);
  });

  it('says above runs-on why the job takes ubuntu-latest', async () => {
    const dir = await repo(NPM);
    await init(dir);

    expect((await workflow(dir)).text).toContain('\n    # the Action is tested on ubuntu-latest, which has what Chromium needs\n    runs-on: ubuntu-latest\n');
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
    // the one expression with a secret that is on is the model key, and no run script holds an expression
    expect(JSON.stringify(w.yaml).match(/secrets\.\w+/g)).toEqual(['secrets.SMOKEJUMPER_API_KEY']);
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
    expect((await ciOf(dir)).app?.start).toBe(start);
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
    const text = await readFile(join(dir, 'smokejumper.config.yaml'), 'utf8');

    expect((await ciOf(dir)).app).toEqual({ start, url, ...WAIT });
    expect(r.stdout.includes('check ci.app.url')).toBe(check);
    expect(/ url: \S+ +# CHECK/.test(text)).toBe(check);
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

    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('    url: http://localhost:3000/shop  # CHECK');
    expect(w.text + r.stdout).not.toContain('secrets.OTHER');
  });

  it('asks for the start command when there is no start or preview script, and never takes the dev script', async () => {
    const dir = await repo({ 'package.json': manifest({ scripts: { build: 'vite build', dev: 'vite' } }), 'package-lock.json': '{}' });
    const r = await init(dir);
    const w = await workflow(dir);

    expect(r.stdout).toContain('fill in ci.app in smokejumper.config.yaml: package.json has no start or preview script');
    expect(await ciOf(dir)).toEqual({ ...CI, app: WAIT });
    expect(w.runs.at(-1)).toMatch(/^echo '[^']*fill in ci\.app in smokejumper\.config\.yaml[^']*' && exit 1$/);
    expect(w.runs.join('\n')).not.toContain('dev');
  });

  it('asks for no dependency when the project lists no smokejumper: the Action brings its own', async () => {
    const dir = await repo({ 'package.json': manifest({ devDependencies: {} }), 'package-lock.json': '{}' });
    const r = await init(dir);

    expect(r.stdout).not.toContain('fill in');
    expect(r.stdout).toContain(`the project does not list smokejumper, so the Action brings its own copy of ${cliVersion()}`);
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

  it('writes no folder of the config: the Action reads them there', async () => {
    const dir = await repo({ ...NPM, 'smokejumper.config.yaml': 'baseURL: http://localhost:3000\nspecsDir: qa/specs\nrunsDir: qa/runs\n' });
    await init(dir);

    expect((await workflow(dir)).action).toEqual({ ...WRITTEN, ...API_KEY });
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

const PAGE = '<!doctype html><title>Home</title>';

describe('init --ci for a site of plain files', () => {
  it('serves the folder of the pages, and neither installs nor builds', async () => {
    const dir = await repo({ 'docs/index.html': PAGE });
    const r = await init(dir);

    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain('fill in');
    expect(r.stdout).toContain('check ci.app.serve: docs holds an index.html');
    expect(await ciOf(dir)).toEqual({ ...CI, app: { serve: 'docs', url: 'http://localhost:4173', ...WAIT } });
    // what is set is no example
    expect(await readFile(join(dir, 'smokejumper.config.yaml'), 'utf8')).toContain('\n    # For smokejumper ci: a folder of ready pages to serve, instead of start.\n    serve: docs  # CHECK: ');
    const w = await workflow(dir);
    expect(w.runs).toEqual([]);
    expect(w.steps.map((s) => s.uses?.replace(/@.*/, ''))).toEqual(['actions/checkout', 'actions/setup-node', 'abhijitbansal/smokejumper/action']);
  });

  it.each([
    [['docs/index.html', 'site/index.html', 'public/index.html', 'index.html'], 'docs'],
    [['site/index.html', 'public/index.html', 'index.html'], 'site'],
    [['public/index.html', 'index.html'], 'public'],
    [['index.html', 'docs/notes.md'], '.'],
  ])('takes the first folder with an index.html of %j: %s', async (files, serve) => {
    const dir = await repo(Object.fromEntries(files.map((file) => [file, PAGE])));
    await init(dir);

    expect((await ciOf(dir)).app?.serve).toBe(serve);
  });

  it('asks for the folder when there is no index.html to go by, and the job fails until it is there', async () => {
    const dir = await repo({ 'README.md': '# x' });
    const r = await init(dir);

    expect(r.stdout).toContain('fill in ci.app in smokejumper.config.yaml: there is no package.json, and no index.html in docs, site, public or this folder');
    expect(await ciOf(dir)).toEqual({ ...CI, app: WAIT });
    expect(await readFile(join(dir, 'smokejumper.config.yaml'), 'utf8')).toMatch(/^ {2}app:\n(?: {4}#.*\n)* {4}# serve: /m);
    expect((await workflow(dir)).runs).toEqual([expect.stringMatching(/fill in ci\.app.* && exit 1$/)]);
  });

  it('serves the pages of a project whose package.json neither builds nor starts anything', async () => {
    const dir = await repo({ 'package.json': manifest({ scripts: { lint: 'eslint .' } }), 'package-lock.json': '{}', 'public/index.html': PAGE });
    await init(dir);

    expect((await ciOf(dir)).app?.serve).toBe('public');
  });

  // the index.html of a Vite project is its source, not a page that a browser can show
  it('does not serve the source of a project that has a build', async () => {
    const dir = await repo({ 'package.json': manifest({ scripts: { build: 'vite build' } }), 'package-lock.json': '{}', 'index.html': PAGE });
    const r = await init(dir);

    expect((await ciOf(dir)).app).toEqual(WAIT);
    expect(r.stdout).toContain('fill in ci.app');
  });

  it('installs what the repository lists when the pages are in a folder of a project that has smokejumper', async () => {
    const dir = await repo({ ...NPM, 'web/index.html': PAGE });
    await init(join(dir, 'web'));

    expect((await workflow(dir)).runs).toEqual(['npm ci']);
  });
});

describe('the step after init --ci', () => {
  const next = async (files: Record<string, string>): Promise<string[]> => {
    const dir = await repo(files);
    const f = fakeIo(dir, { CI: '' });
    await runCli(['init', '--ci'], f.io);
    return f.stderr().split('\n').filter((line) => line.startsWith('next: '));
  };

  it('is the job itself, on this computer, once the config says how the app starts', async () => {
    expect(await next(NPM)).toEqual(['next: try the job of the workflow here first: npx smokejumper ci']);
  });

  it('is the crawl as without --ci while ci.app is to be filled in', async () => {
    expect(await next({ 'README.md': '# x' })).toEqual(['next: start your app, then crawl it: npx smokejumper crawl http://localhost:3000']);
  });
});

describe('init --ci with a config that exists', () => {
  it.each([
    ['no ci block', 'baseURL: http://localhost:3000\n', ['ci:', '  test: auto', '  gate: false  # report only: look at the first results, then remove this line', '  checks: all', '  scope: changed', "  ai: 'off'", '  app:', '    start: npm start', '    url: http://localhost:3000  # CHECK: next serves 3000 by default', '    waitSeconds: 300']],
    // named by their path, which is right for every way to write the block, and for an `app` that has other keys
    ['a ci block without an app', 'baseURL: http://localhost:3000\nci:\n  scope: all\n', ['  ci.app.start: npm start', '  ci.app.url: http://localhost:3000  # CHECK: next serves 3000 by default']],
    ['a ci block on one line', 'baseURL: http://localhost:3000\nci: { app: { waitSeconds: 20 } }\n', ['  ci.app.start: npm start', '  ci.app.url: http://localhost:3000  # CHECK: next serves 3000 by default']],
  ])('leaves %s as it is and prints what to add', async (_name, config, lines) => {
    const dir = await repo({ ...NPM, 'smokejumper.config.yaml': config });
    const r = await init(dir);

    expect(await readFile(join(dir, 'smokejumper.config.yaml'), 'utf8')).toBe(config);
    const what = config.includes('ci:') ? 'set these in the ci block of' : 'add these lines to';
    expect(r.stdout).toContain(`fill in ci.app: ${what} smokejumper.config.yaml, which init does not change:\n${lines.join('\n')}\n`);
  });

  it('prints a ci block that loads with the values of a new config once it is pasted in', async () => {
    const dir = await repo({ ...NPM, 'smokejumper.config.yaml': 'baseURL: http://localhost:3000\n' });
    const r = await init(dir);
    const block = /^ci:\n(?: .*\n)+/m.exec(r.stdout)?.[0] ?? '';
    await writeFile(join(dir, 'smokejumper.config.yaml'), `baseURL: http://localhost:3000\n${block}`);

    expect((await loadConfig(dir, undefined, { env: {} }))?.ci).toEqual({ ...CI, app: { start: 'npm start', url: 'http://localhost:3000', ...WAIT } });
  });

  it('prints the block also when the project does not say how the app starts, beside the line that asks for it', async () => {
    const dir = await repo({ 'README.md': '# x', 'smokejumper.config.yaml': 'baseURL: http://localhost:3000\n' });
    const r = await init(dir);

    expect(r.stdout).toContain('fill in ci.app in smokejumper.config.yaml: there is no package.json');
    expect(r.stdout).toContain("add these lines to smokejumper.config.yaml, which init does not change:\nci:\n  test: auto\n");
    expect(r.stdout).toContain("\n  ai: 'off'\n  app:\n    waitSeconds: 300\n");
  });

  it.each(['start: node server.js', 'serve: web', 'url: https://preview.example.test'])('asks for nothing when the config has ci.app.%s', async (setting) => {
    const dir = await repo({ 'package.json': manifest({ scripts: {} }), 'package-lock.json': '{}', 'smokejumper.config.yaml': 'baseURL: http://localhost:3000\nci:\n  app:\n    ' + setting + '\n' });
    const r = await init(dir);

    expect(r.stdout).not.toContain('fill in');
    expect((await workflow(dir)).runs).toEqual(['npm ci']);
  });

  it('names the one secret of the workflow, whatever variable the config reads the key from', async () => {
    const dir = await repo({ ...NPM, 'smokejumper.config.yaml': 'baseURL: http://localhost:3000\nmodel:\n  apiKeyEnv: OPENAI_KEY\nci:\n  ai: "on"\n' });
    const r = await init(dir);

    expect(r.stdout).toContain('create the repository secret SMOKEJUMPER_API_KEY');
    expect((await workflow(dir)).action['api-key']).toBe('${{ secrets.SMOKEJUMPER_API_KEY }}');
  });
});

describe('init --ci, the parts that agree with the Action', () => {
  it('counts smokejumper in optionalDependencies as listed, so the workflow installs it', async () => {
    const dir = await repo({ 'package.json': JSON.stringify({ optionalDependencies: { smokejumper: cliVersion() } }), 'package-lock.json': '{}', 'site/index.html': PAGE });
    const r = await init(join(dir, 'site'));

    expect(r.stdout).not.toContain('brings its own copy');
    expect((await workflow(dir)).runs).toEqual(['npm ci']);
  });

  it.each([['65535', 'http://localhost:65535'], ['65536', 'http://localhost:3000']])('reads PORT=%s as %s: a number above 65535 is no port', async (port, url) => {
    const dir = await repo({ 'package.json': manifest({ scripts: { start: `PORT=${port} node server.js` } }), 'package-lock.json': '{}' });
    await init(dir);

    expect((await ciOf(dir)).app?.url).toBe(url);
  });

  it('says that a new config only reports when the workflow was there before', async () => {
    const dir = await repo({ ...NPM, [WORKFLOW]: 'name: mine\n' });
    const r = await init(dir);

    expect(r.stdout).toContain('skipped .github/workflows/smokejumper.yml (already exists)');
    expect(r.stdout).toContain('ci.gate is false, so CI only reports');
  });
});

describe('init --ci --on', () => {
  const HEAD = (branch: string) => ({ '.git/refs/remotes/origin/HEAD': `ref: refs/remotes/origin/${branch}\n` });

  it('runs on each push to the default branch, and may only read', async () => {
    const dir = await repo({ ...NPM, ...HEAD('trunk') });
    const r = await init(dir, { ci: true, on: 'push' });
    const w = await workflow(dir);

    expect(w.yaml.on).toEqual({ push: { branches: ['trunk'] } });
    expect(w.yaml.permissions).toEqual({ contents: 'read' });
    // there is no base branch to compare a push with
    expect(w.text).not.toContain('fetch-depth');
    expect(w.text).not.toContain('pull');
    expect(r.stdout).not.toContain('check the branch');
  });

  it.each([
    ['nothing names the default branch', {}],
    ['its name could not stand in the file as it is', HEAD('a"b')],
  ])('takes main and says so when %s', async (_name, files) => {
    const dir = await repo({ ...NPM, ...files });
    const r = await init(dir, { ci: true, on: 'push' });
    const w = await workflow(dir);

    expect(w.yaml.on).toEqual({ push: { branches: ['main'] } });
    expect(w.text).toContain('# CHECK: ');
    expect(r.stdout).toContain('check the branch');
  });

  it('finds the default branch from a linked worktree', async () => {
    const main = await repo({ ...HEAD('trunk'), '.git/worktrees/w/commondir': '../..\n' });
    const dir = await repo({ ...NPM, '.git': `gitdir: ${join(main, '.git/worktrees/w')}\n` }, { git: false });
    await init(dir, { ci: true, on: 'push' });

    expect((await workflow(dir)).yaml.on).toEqual({ push: { branches: ['trunk'] } });
  });

  it.each([
    [{ ci: true, on: 'both' }, '--on must be one of pull_request, push (got "both")'],
    [{ ci: true, on: 'pull_request_target' }, '--on must be one of pull_request, push (got "pull_request_target")'],
    [{ on: 'push' }, '--on goes with --ci'],
  ])('refuses %j and writes nothing', async (options, message) => {
    const dir = await repo(NPM);
    const r = await init(dir, options);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain(message);
    expect(existsSync(join(dir, 'smokejumper.config.yaml'))).toBe(false);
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
