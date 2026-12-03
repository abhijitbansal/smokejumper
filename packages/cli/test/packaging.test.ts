import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';

const execFileAsync = promisify(execFile);
const cliDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(cliDir, '..', '..');
const require = createRequire(import.meta.url);

/** The files under `dir`, recursively, and with `dirs` the directories too; none when `dir` is absent. */
async function under(dir: string, opts: { dirs?: boolean } = {}): Promise<string[]> {
  try {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    return entries.filter((e) => e.isFile() || (opts.dirs === true && e.isDirectory())).map((e) => join(e.parentPath, e.name));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

/** Runs a program and reports how it ended instead of throwing on a non-zero exit. */
async function run(file: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { ...options, maxBuffer: 16 * 1024 * 1024 });
    return { code: 0, stdout, stderr };
  } catch (e) {
    const err = e as { code?: number | string; stdout?: string; stderr?: string };
    if (typeof err.code !== 'number') throw e;
    return { code: err.code, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

const SKILLS_DIR = join(repoRoot, 'skills');
const LICENSE_FILE = join(repoRoot, 'LICENSE');

/**
 * What the build reads: every package's sources, the tsup config, the CLI manifest, and the
 * skills and LICENSE it copies. Directories count too, so a deleted file makes the build stale.
 */
async function buildInputs(): Promise<string[]> {
  const packages = await readdir(join(repoRoot, 'packages'));
  const roots = [...packages.map((p) => join(repoRoot, 'packages', p, 'src')), SKILLS_DIR];
  const trees = await Promise.all(roots.map(async (r) => [r, ...(await under(r, { dirs: true }))]));
  return [...trees.flat(), join(cliDir, 'tsup.config.ts'), join(cliDir, 'package.json'), LICENSE_FILE];
}

/** What the build writes: the bundles, the declaration file, and a copy of every skill file and of LICENSE. */
async function buildOutputs(): Promise<string[]> {
  const skills = (await under(SKILLS_DIR)).map((f) => join(cliDir, 'skills', relative(SKILLS_DIR, f)));
  return [...['dist/index.js', 'dist/cli.js', 'dist/index.d.ts', 'LICENSE'].map((rel) => join(cliDir, rel)), ...skills];
}

/**
 * The unit project has no global build (D85 builds for the browser project only), so this file
 * runs the build itself when an output is missing or older than an input. A full `vitest run`
 * finds the browser project's fresh build and does not rebuild, so CLI tests running in parallel
 * never see dist/ cleaned under them.
 */
async function ensureFreshBuild(): Promise<void> {
  const mtime = (f: string) => stat(f).then((s) => s.mtimeMs, () => null);
  const outputs = await Promise.all((await buildOutputs()).map(mtime));
  const inputs = (await Promise.all((await buildInputs()).map(mtime))).filter((m): m is number => m !== null);
  const fresh = !outputs.includes(null) && Math.max(...inputs) <= Math.min(...(outputs as number[]));
  if (!fresh) await execFileAsync(join(cliDir, 'node_modules', '.bin', 'tsup'), [], { cwd: cliDir });
}

/** sha256 of a file, or null when it is missing. */
const hashOf = (file: string) => readFile(file).then((b) => createHash('sha256').update(b).digest('hex'), () => null);

/** sha256 of every file under `dir`, keyed by its path relative to `dir` with `/` separators. */
async function treeHashes(dir: string): Promise<Record<string, string | null>> {
  const files = (await under(dir)).map((f) => relative(dir, f).split(sep).join('/')).sort();
  return Object.fromEntries(await Promise.all(files.map(async (rel) => [rel, await hashOf(join(dir, rel))] as const)));
}

/** Every module a declaration file names: import/export from, side-effect imports, import() types, references. */
function moduleSpecifiers(dts: string): string[] {
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /<reference\s+(?:types|path)\s*=\s*['"]([^'"]+)['"]/g,
  ];
  return patterns.flatMap((re) => [...dts.matchAll(re)].map((m) => m[1] as string));
}

beforeAll(ensureFreshBuild, 120_000);

describe('published types (D55)', () => {
  const CONFIG_TYPES = ['ChecksConfig', 'Flow', 'Framework', 'ModelPricing', 'SmokejumperConfig', 'SpecFrontmatter', 'SpecStatus', 'Suppression'];

  /**
   * A config file in a temp project outside the workspace that imports a copy of dist/ by absolute
   * path, so nothing can resolve through the workspace's node_modules. Both files are identical but
   * for `extra`, and every exported type is named, so a missing export fails too.
   */
  async function typecheck(extra: string): Promise<{ code: number; stdout: string }> {
    const dir = await realpath(await makeTempDir('sj-types-'));
    await cp(join(cliDir, 'dist'), join(dir, 'dist'), { recursive: true });
    const entry = join(dir, 'dist', 'index.js');
    const source = [
      `import { defineConfig, ${CONFIG_TYPES.map((t) => `type ${t}`).join(', ')} } from '${entry}';`,
      '',
      `export type PublicTypes = [${CONFIG_TYPES.join(', ')}];`,
      `export default defineConfig({ baseURL: 'http://x'${extra} });`,
      '',
    ].join('\n');
    await writeFile(join(dir, 'smokejumper.config.ts'), source);
    const tsc = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
    const args = ['--noEmit', '--pretty', 'false', '--strict', '--skipLibCheck', 'false', '--target', 'es2023', '--module', 'esnext', '--moduleResolution', 'bundler', 'smokejumper.config.ts'];
    const { code, stdout } = await run(process.execPath, [tsc, ...args], { cwd: dir });
    return { code, stdout };
  }

  it('dist/index.d.ts imports no module, so it needs no @smokejumper/ package', async () => {
    const dts = await readFile(join(cliDir, 'dist', 'index.d.ts'), 'utf8');
    expect(moduleSpecifiers(dts)).toEqual([]);
    expect(dts).toMatch(/^interface SmokejumperConfig \{$/m);
  });

  it('runs TypeScript 6, the version the typecheck tests below are about', () => {
    expect((require('typescript/package.json') as { version: string }).version).toMatch(/^6\./);
  });

  // Each tsc run takes about half a second: a child process type-checks the real declaration file.
  it('a config that imports defineConfig and the config types from dist/index.js passes tsc --noEmit', async () => {
    expect(await typecheck('')).toEqual({ code: 0, stdout: '' });
  });

  it('the same config with an unknown key fails tsc with TS2353 naming the key and SmokejumperConfig', async () => {
    const r = await typecheck(', bogus: 1');
    expect(r.code).not.toBe(0);
    expect(r.stdout.trim().split('\n')).toEqual([
      expect.stringMatching(
        /^smokejumper\.config\.ts\(4,\d+\): error TS2353: Object literal may only specify known properties, and 'bogus' does not exist in type 'SmokejumperConfig'\.$/,
      ),
    ]);
  });
});

describe('files the build copies into the package', () => {
  it('packages/cli/skills/ holds the same files as skills/, byte for byte', async () => {
    const source = await treeHashes(SKILLS_DIR);
    expect(Object.keys(source)).toContain('smokejumper/SKILL.md');
    expect(await treeHashes(join(cliDir, 'skills'))).toEqual(source);
  });

  it('packages/cli/LICENSE is the root LICENSE, byte for byte', async () => {
    expect(await readFile(LICENSE_FILE, 'utf8')).toMatch(/^\s*Apache License\s+Version 2\.0, January 2004\n/);
    expect(await hashOf(join(cliDir, 'LICENSE'))).toBe(await hashOf(LICENSE_FILE));
  });

  it('git ignores both copies, so they are never committed, and still tracks the manifest beside them', async () => {
    const paths = ['packages/cli/LICENSE', 'packages/cli/skills/smokejumper/SKILL.md', 'packages/cli/package.json'];
    const r = await run('git', ['check-ignore', ...paths], { cwd: repoRoot });
    expect(r.stdout.split('\n').filter((l) => l !== '')).toEqual(['packages/cli/LICENSE', 'packages/cli/skills/smokejumper/SKILL.md']);
  });
});
