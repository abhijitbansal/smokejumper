import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { draftFromPlannerOutput } from '@smokejumper/ai';
import { LEGEND_BEGIN, legendText, loadConfig, loadSpecs, readMarks, resolveConfig } from '@smokejumper/spec';
import { register, runInit, type InitOptions } from '../src/commands/init';
import { writeDrafts } from '../src/commands/plan-write';
import { configTemplate } from '../src/init/templates';
import { runCli } from '../src/program';
import { fakeIo, programWith } from './fake-io';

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
 * The same through the real program, with no CI: what a person at a terminal sees, the next-step hints included (design 2).
 * `runInit` alone prints no hint; `runCli` prints them after the command, on stderr.
 */
async function initCli(cwd: string, args: string[] = [], env: Record<string, string | undefined> = {}) {
  const f = fakeIo(cwd, { CI: '', ...env });
  const code = await runCli(['init', ...args], f.io);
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
  it('writes no GitHub workflow: CI support is not part of 0.1.0 (D196)', async () => {
    const dir = await project();
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, '.github'))).toBe(false);
    expect(r.stdout).not.toContain('.github/workflows');
    expect(r.stderr).toBe('');
  });

  it('leaves a workflow the project already has untouched and does not mention it', async () => {
    const mine = 'name: mine\n';
    const dir = await project({ '.github/workflows/smokejumper.yaml': mine });
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain('.github');
    expect(await readdir(join(dir, '.github', 'workflows'))).toEqual(['smokejumper.yaml']);
    expect(await read(dir, '.github/workflows/smokejumper.yaml')).toBe(mine);
  });

  it('writes the config, specs folder, auth setup and .gitignore into an empty directory and lists them', async () => {
    const dir = await project();
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(
      [
        'created smokejumper.config.mts (framework generic: no package.json)',
        'created smokejumper/specs/.gitkeep',
        'created smokejumper/specs/specs.yaml',
        'created smokejumper/auth.setup.mts',
        'created .gitignore (added **/.smokejumper/runs/, .auth/)',
        '',
      ].join('\n'),
    );
    expect(await read(dir, 'smokejumper/specs/.gitkeep')).toBe('');
    expect(await read(dir, '.gitignore')).toBe('# smokejumper\n**/.smokejumper/runs/\n.auth/\n');
  });

  describe('the legend of the specs folder (D351)', () => {
    it('init creates specs/specs.yaml with the legend, and the project then loads no spec and no error', async () => {
      const dir = await project();
      expect((await init(dir)).code).toBe(0);
      expect(await read(dir, 'smokejumper/specs/specs.yaml')).toBe(`${legendText()}\n`);
      const loaded = await loadSpecs(join(dir, 'smokejumper', 'specs'), dir);
      expect([loaded.specs, loaded.errors]).toEqual([[], []]);
    });

    it('init leaves a specs.yaml that exists as it is and lists it as skipped', async () => {
      const mine = '# my own specs\nhome:\n  route: /\n  purpose: Home.\n  status: approved\n';
      const dir = await project({ 'smokejumper/specs/specs.yaml': mine });
      const r = await init(dir);
      expect(r.code).toBe(0);
      expect(r.stdout.split('\n')).toContain('skipped smokejumper/specs/specs.yaml (already exists)');
      expect(await read(dir, 'smokejumper/specs/specs.yaml')).toBe(mine);
    });

    it('init leaves a specs.yaml with a mapping that does not parse as it is, and still exits 0', async () => {
      const broken = 'home: [unclosed\n';
      const dir = await project({ 'smokejumper/specs/specs.yaml': broken });
      const r = await init(dir);
      expect([r.code, r.stderr]).toEqual([0, '']);
      expect(await read(dir, 'smokejumper/specs/specs.yaml')).toBe(broken);
    });

    it('plan appends its first draft under the legend init wrote, and the legend is there once', async () => {
      const dir = await project();
      await init(dir);
      const specsDir = join(dir, 'smokejumper', 'specs');
      const made = draftFromPlannerOutput({ route: '/about', url: 'http://h/about' }, { purpose: 'About us.', flows: [], invariants: [] }, 'A note.');
      await writeDrafts({ specsDir, root: dir, baseURL: 'http://h', drafts: [{ route: '/about', draft: made }], who: { harness: 'claude-code' }, day: '2026-12-19' });

      const text = await read(dir, 'smokejumper/specs/specs.yaml');
      expect(text.startsWith(`${legendText()}\n\nabout:\n`)).toBe(true);
      expect(text.split(LEGEND_BEGIN)).toHaveLength(2);
      expect(readMarks(text, 'yaml', 'about').purpose).toEqual({ source: 'ai', detail: 'claude-code, 2026-12-19' });
      const loaded = await loadSpecs(specsDir, dir);
      expect([loaded.errors, loaded.specs.map((s) => s.id)]).toEqual([[], ['about']]);
    });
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
    const edited = "export default { baseURL: 'http://localhost:3000', framework: 'generic' };\n// edited by hand\n";
    await writeFile(join(dir, 'smokejumper.config.mts'), edited);
    await writeFile(join(dir, 'smokejumper/auth.setup.mts'), '// my sign-in\n');
    const before = await read(dir, '.gitignore');
    const second = await init(dir);
    expect(second.code).toBe(0);
    expect(second.stderr).toBe('');
    expect(second.stdout).toBe(
      [
        'skipped smokejumper.config.mts (already exists)',
        'framework generic (from smokejumper.config.mts)',
        'skipped smokejumper/specs/.gitkeep (already exists)',
        'skipped smokejumper/specs/specs.yaml (already exists)',
        'skipped smokejumper/auth.setup.mts (already exists)',
        'skipped .gitignore (already lists **/.smokejumper/runs/ and .auth/)',
        '',
      ].join('\n'),
    );
    expect(await read(dir, 'smokejumper.config.mts')).toBe(edited);
    expect(await read(dir, 'smokejumper/auth.setup.mts')).toBe('// my sign-in\n');
    expect(await read(dir, '.gitignore')).toBe(before);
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

  // The effective impact adapter is what `run --changed` will use; a config that already exists is not rewritten, so
  // init names its framework (a project whose config says generic on an Astro repo gets a hint).
  it('names the framework of an existing config and the file it came from', async () => {
    const dir = await project({ 'package.json': ASTRO, 'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:4321', framework: 'vite' };\n" });
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.split('\n').slice(0, 2)).toEqual(['skipped smokejumper.config.mts (smokejumper.config.mjs exists)', 'framework vite (from smokejumper.config.mjs)']);
    expect(r.stdout).not.toContain('next:');
  });

  // Design 2 changes what init says after an existing config: it once printed no step, and now it names the crawl, the plan and
  // the skills like after a new config, on stderr, with the baseURL of the config it found.
  it('after an existing config prints the next steps on stderr with that config\'s baseURL, and nothing on stdout', async () => {
    const dir = await project({ 'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:4321', framework: 'vite' };\n" });
    const r = await initCli(dir);
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain('next:');
    expect(r.stderr).toBe(
      [
        'next: start your app, then crawl it: npx smokejumper crawl http://localhost:4321',
        'next: or draft a spec for a page: npx smokejumper plan http://localhost:4321',
        'next: install the agent skills: npx smokejumper skills install',
        '',
      ].join('\n'),
    );
  });

  it('names the framework a config that sets none resolves to (generic)', async () => {
    const dir = await project({ 'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:3000' };\n" });
    const r = await init(dir);
    expect(r.stdout.split('\n')[1]).toBe('framework generic (from smokejumper.config.mjs)');
  });

  it('warns on stderr, prints no framework line and still exits 0 when the existing config throws on load', async () => {
    const dir = await project({ 'smokejumper.config.mjs': "throw new Error('boom');\n" });
    const r = await init(dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`warning: could not read the existing config to name its framework: could not load ${join(dir, 'smokejumper.config.mjs')}: boom\n`);
    expect(r.stdout).not.toContain('framework ');
    // init still did the rest
    expect(r.stdout).toContain('created smokejumper/specs/.gitkeep');
    expect(r.stdout).toContain('created .gitignore');
  });

  it('prints no framework line of its own when it creates the config (control)', async () => {
    const dir = await project();
    const r = await init(dir);
    expect(r.stdout.split('\n').filter((l) => l.startsWith('framework '))).toEqual([]);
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
    // runInit alone prints no hint at all; the hints for a found config are in the test above (through runCli)
    expect(r.stdout).not.toContain('next:');
    expect(r.stderr).toBe('');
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
    ['nextjs-app', 'smokejumper.config.mts', { 'package.json': NEXT }, ['app'], 3000],
    ['generic', 'smokejumper.config.mts', {}, [], 3000],
    ['generic', 'smokejumper.config.ts', { 'package.json': MODULE }, [], 3000],
    ['astro', 'smokejumper.config.mts', { 'package.json': ASTRO }, [], 4321],
    ['vite', 'smokejumper.config.mts', { 'package.json': VITE }, [], 5173],
  ])('writes a %s config (%s) that loadConfig resolves, whose auth paths are the files init wrote and ignores', async (framework, name, files, emptyDirs, port) => {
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
    expect(await read(dir, name)).toContain(`\n  baseURL: process.env.PREVIEW_URL ?? 'http://localhost:${port}',\n`);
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

  it('writes an auth setup stub that reads credentials from the environment', async () => {
    const dir = await project();
    await init(dir);
    const setup = await read(dir, 'smokejumper/auth.setup.mts');
    expect(setup).toContain('export default async function setup({ page, baseURL }');
    expect(setup).toContain('process.env.SMOKEJUMPER_USER_EMAIL');
    expect(setup).toContain('process.env.SMOKEJUMPER_USER_PASSWORD');
  });

  it('the config template says a state needs no setup script when it is saved with auth from-chrome', async () => {
    const dir = await project();
    await init(dir);
    const config = await read(dir, 'smokejumper.config.mts');
    expect(config).toContain('or delete `setup` and run `npx smokejumper auth from-chrome user`');
    // the entry itself is unchanged
    expect(config).toContain("auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.mts' } }");
  });

  it.each([
    ['--quiet', ['--quiet'], { CI: '' }],
    ['CI set', [], { CI: 'true' }],
  ])('leaves out the next-step hints with %s, on stdout and on stderr', async (_label, args, env) => {
    const dir = await project();
    const r = await initCli(dir, args, env);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe('created smokejumper.config.mts (framework generic: no package.json)');
    expect(r.stdout + r.stderr).not.toContain('next:');
    expect(r.stdout + r.stderr).not.toContain('smokejumper plan');
  });

  it('prints the crawl and the plan next steps with the config baseURL on stderr, not stdout, when it created the config (control: the three tests above print none)', async () => {
    const dir = await project();
    const r = await initCli(dir);
    expect(r.stdout).not.toContain('next:');
    expect(r.stderr.split('\n').filter((l) => l.startsWith('next:'))).toEqual([
      'next: start your app, then crawl it: npx smokejumper crawl http://localhost:3000',
      'next: or draft a spec for a page: npx smokejumper plan http://localhost:3000',
      'next: install the agent skills: npx smokejumper skills install',
    ]);
  });

  // Final review Minor: the baseURL and the next steps named port 3000 for every framework, so the first crawl of a
  // stock Astro (4321) or Vite (5173) app failed with "cannot reach".
  it.each([
    ['--framework astro', { framework: 'astro' }, { 'package.json': TYPELESS }, 4321],
    ['--framework vite', { framework: 'vite' }, { 'package.json': TYPELESS }, 5173],
    ['--framework nextjs-app (control)', { framework: 'nextjs-app' }, { 'package.json': TYPELESS }, 3000],
    ['--framework generic (control)', { framework: 'generic' }, { 'package.json': TYPELESS }, 3000],
    ['an astro dependency, detected', {}, { 'package.json': ASTRO }, 4321],
    ['a vite dependency, detected', {}, { 'package.json': VITE }, 5173],
  ])('writes the framework dev-server port into the config and the next steps: %s', async (_label, options, files, port) => {
    const dir = await project(files);
    const framework = (options as InitOptions).framework;
    const r = await initCli(dir, framework === undefined ? [] : ['--framework', framework]);
    const url = `http://localhost:${port}`;
    expect(r.code).toBe(0);
    expect(await read(dir, 'smokejumper.config.mts')).toContain(`\n  baseURL: process.env.PREVIEW_URL ?? '${url}',\n`);
    expect(r.stderr.split('\n').filter((l) => l.startsWith('next:'))).toEqual([
      `next: start your app, then crawl it: npx smokejumper crawl ${url}`,
      `next: or draft a spec for a page: npx smokejumper plan ${url}`,
      'next: install the agent skills: npx smokejumper skills install',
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

  it('writes no workflow and prints no repository-root warning when run in a subdirectory of a git repository', async () => {
    const repo = await project({}, ['.git', 'apps/web']);
    const nested = await init(join(repo, 'apps', 'web'));
    expect(nested.code).toBe(0);
    expect(nested.stderr).toBe('');
    expect(existsSync(join(repo, '.github'))).toBe(false);
    expect(existsSync(join(repo, 'apps', 'web', '.github'))).toBe(false);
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
