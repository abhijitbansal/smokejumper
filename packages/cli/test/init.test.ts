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
import { configTemplate } from '../src/init/templates';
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
const ASTRO = JSON.stringify({ dependencies: { astro: '5.14.0' } });
const VITE = JSON.stringify({ devDependencies: { vite: '7.1.0' } });
const TYPELESS = JSON.stringify({ name: 'site' });
const MODULE = JSON.stringify({ name: 'site', type: 'module' });

/** The smokejumper.config.* files in a directory, sorted. */
const configFiles = async (dir: string) => (await readdir(dir)).filter((f) => f.startsWith('smokejumper.config.')).sort();

/**
 * Imports a config file in a real node process (vitest transforms TypeScript itself and would hide
 * what Node does) and reports its default export as JSON, the exit code and stderr.
 */
async function loadInNode(cwd: string, file: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const script = [
    "const { pathToFileURL } = await import('node:url');",
    'const config = await import(pathToFileURL(process.env.SJ_CONFIG).href);',
    'process.stdout.write(JSON.stringify(config.default));',
  ].join('\n');
  const env: NodeJS.ProcessEnv = { ...process.env, SJ_CONFIG: file };
  for (const key of ['PREVIEW_URL', 'NODE_OPTIONS', 'NODE_NO_WARNINGS']) delete env[key];
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], { cwd, env });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: unknown; stdout?: string; stderr?: string };
    if (typeof err.code !== 'number') throw e;
    return { code: err.code, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

describe('smokejumper init', () => {
  it('writes the config, specs folder, auth setup, workflow and .gitignore into an empty directory and lists them', async () => {
    const dir = await project();
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(
      [
        'created smokejumper.config.mts (framework generic: no package.json)',
        'created smokejumper/specs/.gitkeep',
        'created smokejumper/auth.setup.mts',
        'created .github/workflows/smokejumper.yml',
        'created .gitignore (added **/.smokejumper/runs/, .auth/)',
        'next: start your app, then run npx smokejumper crawl http://localhost:3000',
        'next: or draft a spec for a page with npx smokejumper plan http://localhost:3000',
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
    // Final review B2: Astro and Vite sites got generic, whose ignore list hides src/content Markdown.
    ['astro in dependencies', { 'package.json': ASTRO }, [], 'astro', 'astro is a dependency'],
    ['astro in devDependencies', { 'package.json': JSON.stringify({ devDependencies: { astro: '5.14.0' } }) }, [], 'astro', 'astro is a dependency'],
    ['vite in devDependencies', { 'package.json': VITE }, [], 'vite', 'vite is a dependency'],
    ['vite in dependencies', { 'package.json': JSON.stringify({ dependencies: { vite: '7.1.0' } }) }, [], 'vite', 'vite is a dependency'],
    ['astro and vite, which Astro bundles and some sites list', { 'package.json': JSON.stringify({ dependencies: { astro: '5.14.0', vite: '7.1.0' } }) }, [], 'astro', 'astro is a dependency'],
    ['next with app/ and vite (vitest sites list vite)', { 'package.json': JSON.stringify({ dependencies: { next: '16.4.6' }, devDependencies: { vite: '7.1.0' } }) }, ['app'], 'nextjs-app', 'next is a dependency and app/ exists'],
    ['next with only pages/ and vite stays generic, not the Vite adapter', { 'package.json': JSON.stringify({ dependencies: { next: '16.4.6' }, devDependencies: { vite: '7.1.0' } }) }, ['pages'], 'generic', 'next is a dependency, but there is no app/ or src/app/ directory'],
    ['a name that only contains astro', { 'package.json': JSON.stringify({ dependencies: { 'astro-icon': '1.1.5' } }) }, [], 'generic', 'next is not a dependency'],
  ])('detects the framework: %s', async (_label, files, emptyDirs, framework, why) => {
    // No package.json here says "type": "module", so the config is .mts (D109).
    const dir = await project(files, emptyDirs);
    const r = await init(dir);
    expect(r.stdout.split('\n')[0]).toBe(`created smokejumper.config.mts (framework ${framework}: ${why})`);
    expect(await read(dir, 'smokejumper.config.mts')).toContain(`\n  framework: '${framework}',\n`);
  });

  it('lets --framework override what it detects', async () => {
    const dir = await project({ 'package.json': NEXT }, ['app']);
    const r = await init(dir, { framework: 'generic' });
    expect(r.stdout.split('\n')[0]).toBe('created smokejumper.config.mts (framework generic: from --framework)');
    expect(await read(dir, 'smokejumper.config.mts')).toContain("\n  framework: 'generic',\n");
  });

  it.each(['astro', 'vite', 'nextjs-app'])('accepts --framework %s and writes it into the config', async (framework) => {
    const dir = await project({ 'package.json': TYPELESS });
    const r = await init(dir, { framework });
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe(`created smokejumper.config.mts (framework ${framework}: from --framework)`);
    expect(await read(dir, 'smokejumper.config.mts')).toContain(`\n  framework: '${framework}',\n`);
  });

  it.each(['remix', 'nextjs', 'react-router', ''])('exits 2 for --framework "%s", lists the accepted values and writes nothing', async (framework) => {
    const dir = await project();
    const r = await init(dir, { framework });
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: --framework must be one of nextjs-app, astro, vite, generic (got "${framework}")\n`);
    expect(r.stdout).toBe('');
    expect(await readdir(dir)).toEqual([]);
  });

  it('falls back to generic with a warning when package.json is not JSON', async () => {
    const dir = await project({ 'package.json': '{ "dependencies": ' }, ['app']);
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe('created smokejumper.config.mts (framework generic: package.json could not be parsed)');
    expect(r.stderr).toMatch(/^warning: package\.json is not valid JSON \(.+\); using framework generic\n$/);
  });

  it('overwrites nothing on a second run and lists what it skipped', async () => {
    const dir = await project({ 'package.json': NEXT }, ['app']);
    expect((await init(dir)).code).toBe(0);
    await writeFile(join(dir, 'smokejumper.config.mts'), '// edited by hand\n');
    await writeFile(join(dir, 'smokejumper/auth.setup.mts'), '// my sign-in\n');
    const before = {
      gitignore: await read(dir, '.gitignore'),
      workflow: await read(dir, '.github/workflows/smokejumper.yml'),
    };
    const second = await init(dir);
    expect(second.code).toBe(0);
    expect(second.stderr).toBe('');
    expect(second.stdout).toBe(
      [
        'skipped smokejumper.config.mts (already exists)',
        'skipped smokejumper/specs/.gitkeep (already exists)',
        'skipped smokejumper/auth.setup.mts (already exists)',
        'skipped .github/workflows/smokejumper.yml (already exists)',
        'skipped .gitignore (already lists **/.smokejumper/runs/ and .auth/)',
        '',
      ].join('\n'),
    );
    expect(await read(dir, 'smokejumper.config.mts')).toBe('// edited by hand\n');
    expect(await read(dir, 'smokejumper/auth.setup.mts')).toBe('// my sign-in\n');
    expect(await read(dir, '.gitignore')).toBe(before.gitignore);
    expect(await read(dir, '.github/workflows/smokejumper.yml')).toBe(before.workflow);
  });

  it.each([
    ['no package.json', {}, {}, 'created smokejumper.config.mts (framework generic: no package.json)'],
    ['a package.json with no "type"', { 'package.json': TYPELESS }, {}, 'created smokejumper.config.mts (framework generic: next is not a dependency)'],
    ['"type": "commonjs"', { 'package.json': '{"type":"commonjs"}' }, {}, 'created smokejumper.config.mts (framework generic: next is not a dependency)'],
    ['a "type" Node does not accept ("Module")', { 'package.json': '{"type":"Module"}' }, {}, 'created smokejumper.config.mts (framework generic: next is not a dependency)'],
    ['a package.json that is not JSON', { 'package.json': '{ "type": "module"' }, {}, 'created smokejumper.config.mts (framework generic: package.json could not be parsed)'],
    ['"type": "module"', { 'package.json': MODULE }, {}, 'created smokejumper.config.ts (framework generic: next is not a dependency)'],
    ['"type": "module" after a BOM', { 'package.json': `\uFEFF${MODULE}` }, {}, 'created smokejumper.config.ts (framework generic: next is not a dependency)'],
    ['"type": "module" and --framework, which skips detection', { 'package.json': MODULE }, { framework: 'generic' }, 'created smokejumper.config.ts (framework generic: from --framework)'],
  ])('names the config by the package type, .ts only for "type": "module" (D109): %s', async (_label, files, options, line) => {
    const dir = await project(files);
    const r = await init(dir, options);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe(line);
    const name = line.split(' ')[1] ?? '';
    expect(await configFiles(dir)).toEqual([name]);
    expect(await read(dir, name)).toContain("\n  framework: 'generic',\n");
  });

  it.each([
    ['smokejumper.config.ts', 'a package with no "type"', TYPELESS, 'skipped smokejumper.config.mts (smokejumper.config.ts exists)'],
    ['smokejumper.config.mts', 'a package with no "type"', TYPELESS, 'skipped smokejumper.config.mts (already exists)'],
    ['smokejumper.config.mjs', 'a package with no "type"', TYPELESS, 'skipped smokejumper.config.mts (smokejumper.config.mjs exists)'],
    ['smokejumper.config.js', 'a package with no "type"', TYPELESS, 'skipped smokejumper.config.mts (smokejumper.config.js exists)'],
    ['smokejumper.config.ts', 'a "type": "module" package', MODULE, 'skipped smokejumper.config.ts (already exists)'],
    ['smokejumper.config.mts', 'a "type": "module" package', MODULE, 'skipped smokejumper.config.ts (smokejumper.config.mts exists)'],
    ['smokejumper.config.mjs', 'a "type": "module" package', MODULE, 'skipped smokejumper.config.ts (smokejumper.config.mjs exists)'],
    ['smokejumper.config.js', 'a "type": "module" package', MODULE, 'skipped smokejumper.config.ts (smokejumper.config.js exists)'],
  ])('skips the config when %s exists in %s, so it never shadows or overwrites it', async (existing, _kind, pkg, line) => {
    const mine = "export default { baseURL: 'http://localhost:4000' };\n";
    const dir = await project({ 'package.json': pkg, [existing]: mine });
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe(line);
    expect(await configFiles(dir)).toEqual([existing]);
    expect(await read(dir, existing)).toBe(mine);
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
    ['nextjs-app', 'smokejumper.config.mts', { 'package.json': NEXT }, ['app']],
    ['generic', 'smokejumper.config.mts', {}, []],
    ['generic', 'smokejumper.config.ts', { 'package.json': MODULE }, []],
    ['astro', 'smokejumper.config.mts', { 'package.json': ASTRO }, []],
    ['vite', 'smokejumper.config.mts', { 'package.json': VITE }, []],
  ])('writes a %s config (%s) that loadConfig resolves, whose auth paths are the files init wrote and ignores', async (framework, name, files, emptyDirs) => {
    const dir = await project(files, emptyDirs);
    await init(dir);
    await installSmokejumperStub(dir);
    const config = await loadConfig(dir);
    expect(config).toMatchObject({
      framework,
      specsDir: 'smokejumper/specs',
      auth: { user: { storageState: '.auth/user.json', setup: name.endsWith('.mts') ? 'smokejumper/auth.setup.mts' : 'smokejumper/auth.setup.ts' } },
      root: dir,
      file: join(dir, name),
      warnings: [],
    });
    expect(existsSync(join(dir, config?.specsDir ?? 'missing', '.gitkeep'))).toBe(true);
    expect(existsSync(join(dir, config?.auth.user?.setup ?? 'missing'))).toBe(true);
    expect((await read(dir, '.gitignore')).split('\n')).toContain('.auth/');
    expect(await read(dir, name)).toContain("\n  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:3000',\n");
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
    const env: NodeJS.ProcessEnv = { ...process.env, SJ_CONFIG: join(dir, 'smokejumper.config.mts'), SJ_SETUP: join(dir, 'smokejumper', 'auth.setup.mts') };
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

  it.each([
    ['a package.json with no "type"', TYPELESS, 'smokejumper.config.mts'],
    ['"type": "commonjs"', JSON.stringify({ name: 'site', type: 'commonjs' }), 'smokejumper.config.mts'],
    ['"type": "module"', MODULE, 'smokejumper.config.ts'],
  ])('writes a config that node loads without a MODULE_TYPELESS_PACKAGE_JSON warning (D109): %s', async (_label, pkg, name) => {
    const dir = await project({ 'package.json': pkg });
    await init(dir);
    await installSmokejumperStub(dir);
    const r = await loadInNode(dir, join(dir, name));
    expect(r.code, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      baseURL: 'http://localhost:3000',
      framework: 'generic',
      auth: { user: { storageState: '.auth/user.json', setup: name.endsWith('.mts') ? 'smokejumper/auth.setup.mts' : 'smokejumper/auth.setup.ts' } },
    });
    expect(r.stderr).not.toContain('MODULE_TYPELESS_PACKAGE_JSON');
  });

  it('positive control: the same config as a .ts file in a package with no "type" makes node print MODULE_TYPELESS_PACKAGE_JSON', async () => {
    const dir = await project({ 'package.json': TYPELESS, 'smokejumper.config.ts': configTemplate('generic') });
    await installSmokejumperStub(dir);
    const r = await loadInNode(dir, join(dir, 'smokejumper.config.ts'));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ baseURL: 'http://localhost:3000', framework: 'generic' });
    expect(r.stderr).toContain('[MODULE_TYPELESS_PACKAGE_JSON] Warning');
  });

  it('writes a pull request workflow that fetches full history, starts the app through the action and passes only inputs the action declares', async () => {
    const dir = await project();
    await init(dir);
    const text = await read(dir, '.github/workflows/smokejumper.yml');
    const workflow = parseYaml(text);
    expect(Object.keys(workflow.on)).toEqual(['pull_request']);
    expect(workflow.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
    const jobs = Object.values(workflow.jobs) as Array<{ steps: Array<{ uses?: string; run?: string; with?: Record<string, unknown> }> }>;
    expect(jobs).toHaveLength(1);
    const steps = jobs[0]?.steps ?? [];
    expect(steps[0]).toEqual({ uses: 'actions/checkout@v4', with: { 'fetch-depth': 0 } });
    const smokejumper = steps.filter((s) => s.uses === 'abhijitbansal/smokejumper/action@v0.1.0');
    expect(smokejumper).toHaveLength(1);
    const inputs = smokejumper[0]?.with ?? {};
    const action = parseYaml(await readFile(join(repoRoot, 'action', 'action.yml'), 'utf8')) as { inputs: Record<string, { required?: boolean }> };
    const required = Object.entries(action.inputs).filter(([, v]) => v.required === true).map(([k]) => k);
    expect(required).toEqual(['base-url']);
    expect(Object.keys(inputs).filter((k) => !Object.hasOwn(action.inputs, k))).toEqual([]);
    expect(inputs).toEqual({
      'base-url': 'http://localhost:3000',
      'start-command': 'npm start',
      'api-key': '${{ secrets.SMOKEJUMPER_API_KEY }}',
    });
    // the action runs the app now: no step backgrounds a server itself, and the unresolvable reference is gone
    expect(steps.map((s) => s.run ?? '').filter((r) => /npm start|&\s*\)/.test(r))).toEqual([]);
    expect(text).not.toContain('smokejumper/action@v1');
    expect(text).not.toContain('<ref>');
  });

  it('writes an auth setup stub that reads credentials from the environment', async () => {
    const dir = await project();
    await init(dir);
    const setup = await read(dir, 'smokejumper/auth.setup.mts');
    expect(setup).toContain('export default async function setup({ page, baseURL }');
    expect(setup).toContain('process.env.SMOKEJUMPER_USER_EMAIL');
    expect(setup).toContain('process.env.SMOKEJUMPER_USER_PASSWORD');
  });

  it('leaves out the next-step hints with --quiet', async () => {
    const dir = await project();
    const r = await init(dir, { quiet: true });
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe('created smokejumper.config.mts (framework generic: no package.json)');
    expect(r.stdout).not.toContain('next:');
    expect(r.stdout).not.toContain('smokejumper plan');
  });

  it('prints the crawl and the plan next steps with the config baseURL when it created the config', async () => {
    const dir = await project();
    const r = await init(dir);
    expect(r.stdout.split('\n').filter((l) => l.startsWith('next:'))).toEqual([
      'next: start your app, then run npx smokejumper crawl http://localhost:3000',
      'next: or draft a spec for a page with npx smokejumper plan http://localhost:3000',
    ]);
  });

  it('resolves --cwd against the working directory', async () => {
    const parent = await project({}, ['site']);
    const r = await init(parent, { cwd: 'site' });
    expect(r.code).toBe(0);
    expect(await configFiles(join(parent, 'site'))).toEqual(['smokejumper.config.mts']);
    expect(await configFiles(parent)).toEqual([]);
  });

  it('exits 2 for --config and writes nothing', async () => {
    const dir = await project();
    const r = await init(dir, { config: 'other.config.ts' });
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: init writes its config file into the working directory and takes no --config; use --cwd <dir>\n');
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
    expect(r.stdout).toBe('created smokejumper.config.mts (framework generic: no package.json)\n');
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
    expect(await read(dir, 'smokejumper.config.mts')).toContain("\n  framework: 'generic',\n");
    await expect(cli.run(['init', '--bogus'])).rejects.toMatchObject({ code: 'commander.unknownOption' });
  });

  it('the auth setup script runs in a typeless package with no MODULE_TYPELESS_PACKAGE_JSON warning, and an .ts one still warns (positive control)', async () => {
    const dir = await project({ 'package.json': TYPELESS });
    await init(dir);
    await installSmokejumperStub(dir);
    expect(existsSync(join(dir, 'smokejumper', 'auth.setup.ts'))).toBe(false);
    const importIn = async (file: string) => {
      const env: NodeJS.ProcessEnv = { ...process.env, SJ_FILE: file };
      delete env.NODE_OPTIONS;
      return execFileAsync(process.execPath, ['--input-type=module', '-e', "const { pathToFileURL } = await import('node:url'); await import(pathToFileURL(process.env.SJ_FILE).href);"], { cwd: dir, env });
    };
    const ok = await importIn(join(dir, 'smokejumper', 'auth.setup.mts'));
    expect(ok.stderr).not.toContain('MODULE_TYPELESS_PACKAGE_JSON');
    await writeFile(join(dir, 'smokejumper', 'auth.setup.ts'), await read(dir, 'smokejumper/auth.setup.mts'));
    const warned = await importIn(join(dir, 'smokejumper', 'auth.setup.ts'));
    expect(warned.stderr).toContain('MODULE_TYPELESS_PACKAGE_JSON');
  });
});
