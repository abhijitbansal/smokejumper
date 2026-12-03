import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { loadConfig, resolveConfig } from '@smokejumper/spec';
import { register, runInit, type InitOptions } from '../src/commands/init';
import { fakeIo, programWith } from './fake-io';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const execFileAsync = promisify(execFile);

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function project(files: Record<string, string> = {}, emptyDirs: string[] = []): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sj-init-'));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
  for (const rel of emptyDirs) await mkdir(join(dir, rel), { recursive: true });
  return dir;
}

const read = (dir: string, rel: string) => readFile(join(dir, rel), 'utf8');

async function init(cwd: string, options: InitOptions = {}) {
  const f = fakeIo(cwd);
  const code = await runInit(options, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

/**
 * Stands in for the installed smokejumper package, whose defineConfig is the identity function
 * (packages/spec/src/config.ts), so the generated config loads exactly as written.
 */
async function installSmokejumperStub(dir: string): Promise<void> {
  const pkg = join(dir, 'node_modules', 'smokejumper');
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'smokejumper', type: 'module', exports: './index.js' }));
  await writeFile(join(pkg, 'index.js'), 'export function defineConfig(config) {\n  return config;\n}\n');
}

const NEXT = JSON.stringify({ dependencies: { next: '16.4.6', react: '19.3.1' } });

describe('smokejumper init', () => {
  it('writes the config, specs folder, auth setup, workflow and .gitignore into an empty directory and lists them', async () => {
    const dir = await project();
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(
      [
        'created smokejumper.config.ts (framework generic: no package.json)',
        'created smokejumper/specs/.gitkeep',
        'created smokejumper/auth.setup.ts',
        'created .github/workflows/smokejumper.yml',
        'created .gitignore (added **/.smokejumper/runs/, .auth/)',
        'next: start your app, then run npx smokejumper crawl http://localhost:3000',
        '',
      ].join('\n'),
    );
    expect(await read(dir, 'smokejumper/specs/.gitkeep')).toBe('');
    expect(await read(dir, '.gitignore')).toBe('# smokejumper\n**/.smokejumper/runs/\n.auth/\n');
  });

  it.each([
    ['next and app/', { 'package.json': NEXT }, ['app'], 'nextjs-app', 'next is a dependency and app/ exists'],
    ['next in devDependencies and src/app/', { 'package.json': JSON.stringify({ devDependencies: { next: '16.4.6' } }) }, ['src/app'], 'nextjs-app', 'next is a dependency and src/app/ exists'],
    ['next with only pages/', { 'package.json': NEXT }, ['pages'], 'generic', 'next is a dependency, but there is no app/ or src/app/ directory'],
    ['a file named app', { 'package.json': NEXT, app: 'not a directory' }, [], 'generic', 'next is a dependency, but there is no app/ or src/app/ directory'],
    ['app/ without next', { 'package.json': JSON.stringify({ dependencies: { react: '19.3.1' } }) }, ['app'], 'generic', 'next is not a dependency'],
    ['next as a peer dependency only', { 'package.json': JSON.stringify({ peerDependencies: { next: '16.4.6' } }) }, ['app'], 'generic', 'next is not a dependency'],
    ['app/ and no package.json', {}, ['app'], 'generic', 'no package.json'],
    ['a package.json with a BOM', { 'package.json': `\uFEFF${NEXT}` }, ['app'], 'nextjs-app', 'next is a dependency and app/ exists'],
  ])('detects the framework: %s', async (_label, files, emptyDirs, framework, why) => {
    const dir = await project(files, emptyDirs);
    const r = await init(dir);
    expect(r.stdout.split('\n')[0]).toBe(`created smokejumper.config.ts (framework ${framework}: ${why})`);
    expect(await read(dir, 'smokejumper.config.ts')).toContain(`\n  framework: '${framework}',\n`);
  });

  it('lets --framework override what it detects', async () => {
    const dir = await project({ 'package.json': NEXT }, ['app']);
    const r = await init(dir, { framework: 'generic' });
    expect(r.stdout.split('\n')[0]).toBe('created smokejumper.config.ts (framework generic: from --framework)');
    expect(await read(dir, 'smokejumper.config.ts')).toContain("\n  framework: 'generic',\n");
  });

  it.each(['remix', 'nextjs', 'react-router', ''])('exits 2 for --framework "%s", lists the accepted values and writes nothing', async (framework) => {
    const dir = await project();
    const r = await init(dir, { framework });
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: --framework must be one of nextjs-app, generic (got "${framework}")\n`);
    expect(r.stdout).toBe('');
    expect(await readdir(dir)).toEqual([]);
  });

  it('falls back to generic with a warning when package.json is not JSON', async () => {
    const dir = await project({ 'package.json': '{ "dependencies": ' }, ['app']);
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe('created smokejumper.config.ts (framework generic: package.json could not be parsed)');
    expect(r.stderr).toMatch(/^warning: package\.json is not valid JSON \(.+\); using framework generic\n$/);
  });

  it('overwrites nothing on a second run and lists what it skipped', async () => {
    const dir = await project({ 'package.json': NEXT }, ['app']);
    expect((await init(dir)).code).toBe(0);
    await writeFile(join(dir, 'smokejumper.config.ts'), '// edited by hand\n');
    await writeFile(join(dir, 'smokejumper/auth.setup.ts'), '// my sign-in\n');
    const before = {
      gitignore: await read(dir, '.gitignore'),
      workflow: await read(dir, '.github/workflows/smokejumper.yml'),
    };
    const second = await init(dir);
    expect(second.code).toBe(0);
    expect(second.stderr).toBe('');
    expect(second.stdout).toBe(
      [
        'skipped smokejumper.config.ts (already exists)',
        'skipped smokejumper/specs/.gitkeep (already exists)',
        'skipped smokejumper/auth.setup.ts (already exists)',
        'skipped .github/workflows/smokejumper.yml (already exists)',
        'skipped .gitignore (already lists **/.smokejumper/runs/ and .auth/)',
        '',
      ].join('\n'),
    );
    expect(await read(dir, 'smokejumper.config.ts')).toBe('// edited by hand\n');
    expect(await read(dir, 'smokejumper/auth.setup.ts')).toBe('// my sign-in\n');
    expect(await read(dir, '.gitignore')).toBe(before.gitignore);
    expect(await read(dir, '.github/workflows/smokejumper.yml')).toBe(before.workflow);
  });

  it('skips the config when a config with another extension exists, so it never shadows it', async () => {
    const dir = await project({ 'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:4000' };\n" });
    const r = await init(dir);
    expect(r.stdout.split('\n')[0]).toBe('skipped smokejumper.config.ts (smokejumper.config.mjs exists)');
    expect(existsSync(join(dir, 'smokejumper.config.ts'))).toBe(false);
    expect(r.stdout).not.toContain('next:');
  });

  it('skips the workflow when smokejumper.yaml exists', async () => {
    const dir = await project({ '.github/workflows/smokejumper.yaml': 'name: mine\n' });
    const r = await init(dir);
    expect(r.stdout.split('\n')).toContain('skipped .github/workflows/smokejumper.yml (.github/workflows/smokejumper.yaml exists)');
    expect(existsSync(join(dir, '.github/workflows/smokejumper.yml'))).toBe(false);
  });

  it.each([
    ['appends after a final newline', 'node_modules/\n', 'node_modules/\n\n# smokejumper\n**/.smokejumper/runs/\n.auth/\n', 'updated .gitignore (added **/.smokejumper/runs/, .auth/)'],
    ['adds the missing final newline first', 'node_modules/', 'node_modules/\n\n# smokejumper\n**/.smokejumper/runs/\n.auth/\n', 'updated .gitignore (added **/.smokejumper/runs/, .auth/)'],
    ['adds only the line that is missing', 'node_modules/\n.auth/\n', 'node_modules/\n.auth/\n\n# smokejumper\n**/.smokejumper/runs/\n', 'updated .gitignore (added **/.smokejumper/runs/)'],
    ['keeps CRLF line endings', 'node_modules/\r\n', 'node_modules/\r\n\r\n# smokejumper\r\n**/.smokejumper/runs/\r\n.auth/\r\n', 'updated .gitignore (added **/.smokejumper/runs/, .auth/)'],
    ['reads past a BOM and spaces around a line', '\uFEFF.auth/\n  **/.smokejumper/runs/  \n', '\uFEFF.auth/\n  **/.smokejumper/runs/  \n', 'skipped .gitignore (already lists **/.smokejumper/runs/ and .auth/)'],
    ['leaves a deliberate negation alone', '!.auth/\n', '!.auth/\n\n# smokejumper\n**/.smokejumper/runs/\n', 'updated .gitignore (added **/.smokejumper/runs/)'],
    ['does not take the root-only pattern for the any-depth one', '.smokejumper/runs/\n.auth/\n', '.smokejumper/runs/\n.auth/\n\n# smokejumper\n**/.smokejumper/runs/\n', 'updated .gitignore (added **/.smokejumper/runs/)'],
  ])('updates an existing .gitignore: %s', async (_label, before, after, line) => {
    const dir = await project({ '.gitignore': before });
    const r = await init(dir);
    expect(r.stdout.split('\n')).toContain(line);
    expect(await read(dir, '.gitignore')).toBe(after);
    const again = await init(dir);
    expect(again.stdout.split('\n')).toContain('skipped .gitignore (already lists **/.smokejumper/runs/ and .auth/)');
    expect(await read(dir, '.gitignore')).toBe(after);
  });

  it.each([
    ['nextjs-app', { 'package.json': NEXT }, ['app']],
    ['generic', {}, []],
  ])('writes a %s config that loadConfig resolves, whose auth paths are the files init wrote and ignores', async (framework, files, emptyDirs) => {
    const dir = await project(files, emptyDirs);
    await init(dir);
    await installSmokejumperStub(dir);
    const config = await loadConfig(dir);
    expect(config).toMatchObject({
      framework,
      specsDir: 'smokejumper/specs',
      auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } },
      root: dir,
      file: join(dir, 'smokejumper.config.ts'),
      warnings: [],
    });
    expect(existsSync(join(dir, config?.specsDir ?? 'missing', '.gitkeep'))).toBe(true);
    expect(existsSync(join(dir, config?.auth.user?.setup ?? 'missing'))).toBe(true);
    expect((await read(dir, '.gitignore')).split('\n')).toContain('.auth/');
    expect(await read(dir, 'smokejumper.config.ts')).toContain("\n  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3000',\n");
  });

  // vitest transforms TypeScript itself, which would hide a template Node cannot strip (D9).
  it("loads both TypeScript files through Node's own type stripping, outside vitest", async () => {
    const dir = await project({ 'package.json': NEXT }, ['app']);
    await init(dir);
    await installSmokejumperStub(dir);
    const script = [
      "const { pathToFileURL } = await import('node:url');",
      'const config = await import(pathToFileURL(process.env.SJ_CONFIG).href);',
      'const setup = await import(pathToFileURL(process.env.SJ_SETUP).href);',
      'process.stdout.write(JSON.stringify({ config: config.default, setup: typeof setup.default }));',
    ].join('\n');
    const env: NodeJS.ProcessEnv = { ...process.env, SJ_CONFIG: join(dir, 'smokejumper.config.ts'), SJ_SETUP: join(dir, 'smokejumper', 'auth.setup.ts') };
    delete env.PREVIEW_URL;
    delete env.NODE_OPTIONS;
    const local = JSON.parse((await execFileAsync(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, env })).stdout);
    expect(local.setup).toBe('function');
    expect(local.config.baseURL).toBe('http://localhost:3000');
    expect(resolveConfig(local.config, dir, null)).toMatchObject({ baseURL: 'http://localhost:3000', framework: 'nextjs-app', warnings: [] });
    const preview = JSON.parse(
      (await execFileAsync(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, env: { ...env, PREVIEW_URL: 'https://preview.example.com' } })).stdout,
    );
    expect(preview.config.baseURL).toBe('https://preview.example.com');
  });

  it('writes a pull request workflow that fetches full history and passes only inputs the action declares', async () => {
    const dir = await project();
    await init(dir);
    const text = await read(dir, '.github/workflows/smokejumper.yml');
    const workflow = parseYaml(text);
    expect(Object.keys(workflow.on)).toEqual(['pull_request']);
    expect(workflow.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
    const jobs = Object.values(workflow.jobs) as Array<{ steps: Array<{ uses?: string; with?: Record<string, unknown> }> }>;
    expect(jobs).toHaveLength(1);
    const steps = jobs[0]?.steps ?? [];
    expect(steps[0]).toEqual({ uses: 'actions/checkout@v4', with: { 'fetch-depth': 0 } });
    const smokejumper = steps.filter((s) => s.uses === 'smokejumper/action@v1');
    expect(smokejumper).toHaveLength(1);
    const inputs = smokejumper[0]?.with ?? {};
    const action = parseYaml(await readFile(join(repoRoot, 'action', 'action.yml'), 'utf8')) as { inputs: Record<string, { required?: boolean }> };
    const required = Object.entries(action.inputs).filter(([, v]) => v.required === true).map(([k]) => k);
    expect(required).toEqual(['base-url']);
    expect(Object.keys(inputs).filter((k) => !Object.hasOwn(action.inputs, k))).toEqual([]);
    expect(inputs).toEqual({ 'base-url': 'http://localhost:3000', 'api-key': '${{ secrets.SMOKEJUMPER_API_KEY }}' });
    expect(text).toContain('abhijitbansal/smokejumper/action@<ref>');
  });

  it('writes an auth setup stub that reads credentials from the environment', async () => {
    const dir = await project();
    await init(dir);
    const setup = await read(dir, 'smokejumper/auth.setup.ts');
    expect(setup).toContain('export default async function setup({ page, baseURL }');
    expect(setup).toContain('process.env.SMOKEJUMPER_USER_EMAIL');
    expect(setup).toContain('process.env.SMOKEJUMPER_USER_PASSWORD');
  });

  it('leaves out the next-step hint with --quiet', async () => {
    const dir = await project();
    const r = await init(dir, { quiet: true });
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe('created smokejumper.config.ts (framework generic: no package.json)');
    expect(r.stdout).not.toContain('next:');
  });

  it('resolves --cwd against the working directory', async () => {
    const parent = await project({}, ['site']);
    const r = await init(parent, { cwd: 'site' });
    expect(r.code).toBe(0);
    expect(existsSync(join(parent, 'site', 'smokejumper.config.ts'))).toBe(true);
    expect(existsSync(join(parent, 'smokejumper.config.ts'))).toBe(false);
  });

  it('exits 2 for --config and writes nothing', async () => {
    const dir = await project();
    const r = await init(dir, { config: 'other.config.ts' });
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: init writes smokejumper.config.ts into the working directory and takes no --config; use --cwd <dir>\n');
    expect(await readdir(dir)).toEqual([]);
  });

  it('exits 2 when the directory is missing or is a file', async () => {
    const dir = await project({ 'a-file': 'x' });
    const missing = await init(join(dir, 'missing'));
    expect(missing).toEqual({ code: 2, stdout: '', stderr: `error: directory not found: ${join(dir, 'missing')}\n` });
    const file = await init(join(dir, 'a-file'));
    expect(file).toEqual({ code: 2, stdout: '', stderr: `error: not a directory: ${join(dir, 'a-file')}\n` });
  });

  it('exits 2 naming the file it could not write, after listing what it did write', async () => {
    const dir = await project({ smokejumper: 'a file where the folder goes' });
    const r = await init(dir);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('created smokejumper.config.ts (framework generic: no package.json)\n');
    expect(r.stderr).toMatch(/^error: cannot write smokejumper\/specs\/\.gitkeep: E[A-Z]+/);
  });

  it('warns that GitHub reads workflows only at the repository root when run in a subdirectory', async () => {
    const repo = await project({}, ['.git', 'apps/web']);
    const nested = await init(join(repo, 'apps', 'web'));
    expect(nested.code).toBe(0);
    expect(nested.stderr).toBe(
      `warning: GitHub runs workflows only from the repository root: move .github/workflows/smokejumper.yml to ${join(repo, '.github', 'workflows')} and set the action's working-directory to apps/web\n`,
    );
    const atRoot = await init(repo);
    expect(atRoot.code).toBe(0);
    expect(atRoot.stderr).toBe('');
  });

  it('registers init with --framework and rejects an unknown flag', async () => {
    const dir = await project({ 'package.json': NEXT }, ['app']);
    const f = fakeIo(dir);
    const cli = programWith(register, f.io);
    expect(await cli.run(['init', '--framework', 'generic'])).toBe(0);
    expect(await read(dir, 'smokejumper.config.ts')).toContain("\n  framework: 'generic',\n");
    await expect(cli.run(['init', '--bogus'])).rejects.toMatchObject({ code: 'commander.unknownOption' });
  });
});
