// `init --print-config` (the template on stdout, nothing written) and `init` in a folder below a project that has a config (nothing
// written; it says which config is used there and names --cwd). The template's own content is in init-template.test.ts.
import { chmod, mkdir, readdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { runInit } from '../src/commands/init';
import { configTemplate } from '../src/init/templates';
import { finishOutcome } from '../src/outcome';
import { fakeIo } from './fake-io';

/** Every path under `dir` with the text of each file, so "nothing was written" is a comparison of two listings. */
async function tree(dir: string, base = dir): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const rel = path.slice(base.length + 1);
    if (entry.isDirectory()) Object.assign(out, { [`${rel}/`]: '' }, await tree(path, base));
    else out[rel] = await readFile(path, 'utf8');
  }
  return out;
}

const REPO_CONFIG = "globalThis.__sjInitRan = true;\nexport default { baseURL: 'http://127.0.0.1:1', framework: 'generic' };\n";

/** A project with `.git` and a config at its root, and an app folder two levels below it. */
async function monorepo(options: { git?: boolean } = {}): Promise<{ root: string; app: string }> {
  const root = join(await realpath(await makeTempDir('sj-init-sub-')), 'proj');
  const app = join(root, 'apps', 'web');
  await mkdir(app, { recursive: true });
  if (options.git !== false) await mkdir(join(root, '.git'));
  await writeFile(join(root, 'smokejumper.config.mjs'), REPO_CONFIG);
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'web', dependencies: { vite: '7.1.0' } }));
  // the walk above the folder refuses what others can write to: modes of a plain checkout, whatever the umask of the machine is
  for (const dir of [dirname(root), root, join(root, 'apps'), app]) await chmod(dir, 0o755);
  await chmod(join(root, 'smokejumper.config.mjs'), 0o644);
  return { root, app };
}

describe('init --print-config', () => {
  it('prints the template to stdout and writes nothing, in an empty folder', async () => {
    const dir = await makeTempDir('sj-print-');
    const f = fakeIo(dir);

    const code = await runCli(['init', '--print-config'], f.io);

    expect(code).toBe(0);
    expect(f.stdout()).toBe(configTemplate('generic', 'smokejumper/auth.setup.mts'));
    expect(f.stderr()).toBe('');
    expect(await tree(dir)).toEqual({});
  });

  it('prints the template of the framework it detects, and of --framework, and the setup file that matches the package type', async () => {
    const dir = await makeTempDir('sj-print-');
    await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', dependencies: { astro: '5.14.0' } }));

    const detected = fakeIo(dir);
    await runCli(['init', '--print-config'], detected.io);
    const forced = fakeIo(dir);
    await runCli(['init', '--print-config', '--framework', 'vite'], forced.io);

    expect(detected.stdout()).toBe(configTemplate('astro', 'smokejumper/auth.setup.ts'));
    expect(forced.stdout()).toBe(configTemplate('vite', 'smokejumper/auth.setup.ts'));
    expect(forced.stdout()).toContain('\nbaseURL: ${PREVIEW_URL:-http://localhost:5173}\n');
  });

  it('prints it where a config already exists, and leaves that config and every other file as they are', async () => {
    const dir = await makeTempDir('sj-print-');
    await writeFile(join(dir, 'smokejumper.config.mts'), "export default { baseURL: 'http://localhost:9' };\n");
    await writeFile(join(dir, '.gitignore'), 'node_modules\n');
    const before = await tree(dir);
    const f = fakeIo(dir);

    const code = await runCli(['init', '--print-config'], f.io);

    expect(code).toBe(0);
    expect(f.stdout()).toBe(configTemplate('generic', 'smokejumper/auth.setup.mts'));
    expect(await tree(dir)).toEqual(before);
  });

  it('prints it in a folder below a project with a config, where plain init would write nothing', async () => {
    const { app } = await monorepo();
    const f = fakeIo(app);

    const code = await runCli(['init', '--print-config'], f.io);

    expect(code).toBe(0);
    expect(f.stdout()).toBe(configTemplate('vite', 'smokejumper/auth.setup.mts'));
  });

  it('prints with --quiet too: the template is what was asked for', async () => {
    const dir = await makeTempDir('sj-print-');
    const f = fakeIo(dir);

    await runCli(['--quiet', 'init', '--print-config'], f.io);

    expect(f.stdout()).toBe(configTemplate('generic', 'smokejumper/auth.setup.mts'));
  });

  it('still refuses an unknown --framework, and says so on stderr with nothing on stdout', async () => {
    const dir = await makeTempDir('sj-print-');
    const f = fakeIo(dir);

    const code = await runCli(['init', '--print-config', '--framework', 'svelte'], f.io);

    expect(code).toBe(2);
    expect(f.stdout()).toBe('');
    expect(f.stderr()).toContain('--framework must be one of');
  });

  it('is listed in `init --help`', async () => {
    const f = fakeIo(await makeTempDir('sj-print-'));

    await runCli(['init', '--help'], f.io);

    expect(f.stdout()).toContain('--print-config');
  });
});

describe('init in a folder below a project that has a config', () => {
  it('writes nothing, says which config is used there, and names --cwd', async () => {
    const { root, app } = await monorepo();
    const before = await tree(root);
    const f = fakeIo(app, { CI: '' });

    const code = await runCli(['init'], f.io);

    expect(code).toBe(0);
    // the hint moved from stdout to stderr (design 2, review finding 11): stdout holds what init did, stderr what to do next
    expect(f.stdout()).toBe(`skipped smokejumper.config.* (${join('..', '..', 'smokejumper.config.mjs')} is the config used here)\n`);
    expect(f.stderr()).toBe('next: to give this folder its own config: npx smokejumper init --cwd .\n');
    expect(await tree(root)).toEqual(before);
  });

  it('prints no hint in CI (control: the test above prints one)', async () => {
    const { app } = await monorepo();
    const f = fakeIo(app, { CI: 'true' });

    expect(await runCli(['init'], f.io)).toBe(0);

    expect(f.stderr()).toBe('');
  });

  it('records that the config existed, and that none was created', async () => {
    const { app } = await monorepo();
    const f = fakeIo(app);

    await runInit({}, f.io);

    expect(finishOutcome(f.invocation, 'init', 0)).toMatchObject({ configCreated: false, configExisted: true });
  });

  it('never loads the config above: it only looks for the file', async () => {
    const { app } = await monorepo();
    (globalThis as { __sjInitRan?: boolean }).__sjInitRan = false;

    await runInit({}, fakeIo(app).io);

    expect((globalThis as { __sjInitRan?: boolean }).__sjInitRan).toBe(false);
  });

  it('writes the app its own files when --cwd is given: an explicit folder is the answer, not a mistake', async () => {
    const { root, app } = await monorepo();
    const f = fakeIo(root);

    const code = await runCli(['init', '--cwd', 'apps/web'], f.io);

    expect(code).toBe(0);
    expect(f.stdout()).toContain('created smokejumper.config.yaml (framework vite: vite is a dependency)');
    expect(Object.keys(await tree(app))).toContain('smokejumper.config.yaml');
  });

  it('writes the app its own files with --cwd . from inside it', async () => {
    const { app } = await monorepo();
    const f = fakeIo(app);

    const code = await runCli(['init', '--cwd', '.'], f.io);

    expect(code).toBe(0);
    expect(Object.keys(await tree(app))).toContain('smokejumper.config.yaml');
  });

  it('control: the folder where the config is writes nothing, in the old words', async () => {
    const { root } = await monorepo();
    const f = fakeIo(root);

    const code = await runInit({}, f.io);

    expect(code).toBe(0);
    expect(f.stdout()).toContain('skipped smokejumper.config.yaml (smokejumper.config.mjs exists)');
    expect(f.stdout()).not.toContain('is the config used here');
  });

  it('control: with no .git above, the folder is not a part of that project, and init writes there', async () => {
    const { app } = await monorepo({ git: false });
    const f = fakeIo(app);

    const code = await runInit({}, f.io);

    expect(code).toBe(0);
    expect(f.stdout()).toContain('created smokejumper.config.yaml');
    expect(Object.keys(await tree(app))).toContain('smokejumper.config.yaml');
  });

  it('a config the walk would not trust is a config all the same (R5): init writes nothing, says why, and names --cwd', async () => {
    const { root, app } = await monorepo();
    const before = await tree(root);
    const f = fakeIo(app, { CI: '' });
    f.io.uid = (process.getuid?.() ?? 0) + 1;

    const code = await runCli(['init'], f.io);

    expect(code).toBe(0);
    expect(f.stdout()).toMatch(/^skipped smokejumper\.config\.\* \(one stands above, but the folders above were not searched: .* is owned by another user\)\n$/);
    expect(f.stderr()).toBe('next: to give this folder its own config: npx smokejumper init --cwd .\n');
    expect(await tree(root)).toEqual(before);
    expect(finishOutcome(f.invocation, 'init', 0)).toMatchObject({ configCreated: false, configExisted: true, configAbove: true });
  });

  it('writes the app its own files with --cwd where the walk was stopped: the folder is chosen on purpose', async () => {
    const { app } = await monorepo();
    const f = fakeIo(app);
    f.io.uid = (process.getuid?.() ?? 0) + 1;

    expect(await runCli(['init', '--cwd', '.'], f.io)).toBe(0);

    expect(Object.keys(await tree(app))).toContain('smokejumper.config.yaml');
  });

  it('control: where the walk was stopped and no config stands above, init writes and prints no warning (R12)', async () => {
    const { root, app } = await monorepo();
    await unlink(join(root, 'smokejumper.config.mjs'));
    const f = fakeIo(app);
    f.io.uid = (process.getuid?.() ?? 0) + 1;

    const code = await runInit({}, f.io);

    expect(code).toBe(0);
    expect(f.stdout()).toContain('created smokejumper.config.yaml');
    expect(f.stderr()).toBe('');
  });
});
