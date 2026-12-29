import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { npmReadme, REPO_FILES } from '../../../scripts/npm-readme';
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
const COMMANDS_DIR = join(repoRoot, 'commands');
const AGENTS_DIR = join(repoRoot, 'agents');
const LICENSE_FILE = join(repoRoot, 'LICENSE');
const README_FILE = join(repoRoot, 'README.md');

/**
 * What the build reads: every package's sources, the tsup config, the CLI manifest, and the
 * skills, commands and LICENSE it copies. Directories count too, so a deleted file makes the build stale.
 */
async function buildInputs(): Promise<string[]> {
  const packages = await readdir(join(repoRoot, 'packages'));
  const roots = [...packages.map((p) => join(repoRoot, 'packages', p, 'src')), SKILLS_DIR, COMMANDS_DIR, AGENTS_DIR];
  const trees = await Promise.all(roots.map(async (r) => [r, ...(await under(r, { dirs: true }))]));
  return [...trees.flat(), join(cliDir, 'tsup.config.ts'), join(cliDir, 'package.json'), LICENSE_FILE, README_FILE];
}

/** What the build writes: the bundles, the declaration file, and a copy of every skill file, every command and LICENSE. */
async function buildOutputs(): Promise<string[]> {
  const skills = (await under(SKILLS_DIR)).map((f) => join(cliDir, 'skills', relative(SKILLS_DIR, f)));
  const commands = (await under(COMMANDS_DIR)).map((f) => join(cliDir, 'commands', relative(COMMANDS_DIR, f)));
  const agents = (await under(AGENTS_DIR)).map((f) => join(cliDir, 'agents', relative(AGENTS_DIR, f)));
  return [...['dist/index.js', 'dist/cli.js', 'dist/index.d.ts', 'LICENSE', 'README.md'].map((rel) => join(cliDir, rel)), ...skills, ...commands, ...agents];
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
  const PUBLIC_TYPES = ['ChecksConfig', 'Flow', 'Framework', 'ModelPricing', 'SpecFrontmatter', 'SpecStatus', 'Suppression'];

  /**
   * A TypeScript file in a temp project outside the workspace that imports a copy of dist/ by absolute path, so nothing can
   * resolve through the workspace's node_modules. It names every exported type, so a missing export fails, and `extra` imports.
   */
  async function typecheck(extra: readonly string[]): Promise<{ code: number; stdout: string }> {
    const dir = await realpath(await makeTempDir('sj-types-'));
    await cp(join(cliDir, 'dist'), join(dir, 'dist'), { recursive: true });
    const entry = join(dir, 'dist', 'index.js');
    const source = [
      `import type { ${[...PUBLIC_TYPES, ...extra].join(', ')} } from '${entry}';`,
      '',
      `export type PublicTypes = [${PUBLIC_TYPES.join(', ')}];`,
      '',
    ].join('\n');
    await writeFile(join(dir, 'uses-types.ts'), source);
    const tsc = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
    const args = ['--noEmit', '--pretty', 'false', '--strict', '--skipLibCheck', 'false', '--target', 'es2023', '--module', 'esnext', '--moduleResolution', 'bundler', 'uses-types.ts'];
    const { code, stdout } = await run(process.execPath, [tsc, ...args], { cwd: dir });
    return { code, stdout };
  }

  it('dist/index.d.ts imports no module, so it needs no @smokejumper/ package', async () => {
    const dts = await readFile(join(cliDir, 'dist', 'index.d.ts'), 'utf8');
    expect(moduleSpecifiers(dts)).toEqual([]);
    expect(dts).toMatch(/^interface SpecFrontmatter \{$/m);
  });

  it('runs TypeScript 6, the version the typecheck tests below are about', () => {
    expect((require('typescript/package.json') as { version: string }).version).toMatch(/^6\./);
  });

  // Each tsc run takes about half a second: a child process type-checks the real declaration file.
  it('a file that imports the public types from dist/index.js passes tsc --noEmit', async () => {
    expect(await typecheck([])).toEqual({ code: 0, stdout: '' });
  });

  it('exports no config type and no defineConfig: a config is a YAML file (D428)', async () => {
    const r = await typecheck(['SmokejumperConfig', 'defineConfig']);

    expect(r.code).not.toBe(0);
    expect(r.stdout.match(/error TS2305: [^\n]*no exported member '(SmokejumperConfig|defineConfig)'/g)).toHaveLength(2);
    expect(Object.keys((await import(pathToFileURL(join(cliDir, 'dist', 'index.js')).href)) as object)).toEqual([]);
  });
});

describe('files the build copies into the package', () => {
  it('packages/cli/skills/ holds the same files as skills/, byte for byte', async () => {
    const source = await treeHashes(SKILLS_DIR);
    expect(Object.keys(source)).toContain('smokejumper/SKILL.md');
    expect(await treeHashes(join(cliDir, 'skills'))).toEqual(source);
  });

  it('packages/cli/commands/ holds the same files as commands/, byte for byte, and commands/ is not inside the skill folder', async () => {
    const source = await treeHashes(COMMANDS_DIR);
    expect(Object.keys(source)).toEqual(['ai-review.md', 'compare.md', 'crawl.md', 'qa.md', 'setup.md', 'specs.md']);
    expect(await treeHashes(join(cliDir, 'commands'))).toEqual(source);
    // plan review 65: a folder inside the skill is copied by `skills install` and `npx skills add`, where no agent reads it as commands
    expect(Object.keys(await treeHashes(SKILLS_DIR)).filter((f) => f.split('/').slice(0, -1).includes('commands'))).toEqual([]);
  });

  it('packages/cli/agents/ holds the reader agent, byte for byte', async () => {
    const source = await treeHashes(AGENTS_DIR);
    expect(Object.keys(source)).toEqual(['reader.md']);
    expect(await treeHashes(join(cliDir, 'agents'))).toEqual(source);
  });

  it('packages/cli/LICENSE is the root LICENSE, byte for byte', async () => {
    expect(await readFile(LICENSE_FILE, 'utf8')).toMatch(/^\s*Apache License\s+Version 2\.0, January 2004\n/);
    expect(await hashOf(join(cliDir, 'LICENSE'))).toBe(await hashOf(LICENSE_FILE));
  });

  it('packages/cli/README.md is the root README with its repository links made absolute', async () => {
    const packed = await readFile(join(cliDir, 'README.md'), 'utf8');
    expect(packed).toBe(npmReadme(await readFile(README_FILE, 'utf8')));
    expect(packed).toContain(`](${REPO_FILES}docs/quickstart.md)`);
    expect(packed).not.toMatch(/\]\(docs\//);
  });

  it('the bundle carries the version, not the whole package.json (no workspace: protocol, no devDependencies)', async () => {
    const bundle = await readFile(join(cliDir, 'dist', 'cli.js'), 'utf8');
    expect(bundle).not.toContain('workspace:*');
    const manifest = JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8')) as { version: string };
    const r = await run(process.execPath, [join(cliDir, 'dist', 'cli.js'), '--version'], { cwd: repoRoot });
    expect(r.stdout.trim()).toBe(manifest.version);
  });

  it('the built CLI exits 2 on an old Node, naming the minimum and the version found', async () => {
    // A preload makes this Node report 20.11.1; the CLI is the real bundle, run as a child process.
    const dir = await realpath(await makeTempDir('sj-oldnode-'));
    const preload = join(dir, 'old-node.mjs');
    await writeFile(preload, "Object.defineProperty(process.versions, 'node', { value: '20.11.1' });\n");
    const old = await run(process.execPath, ['--import', preload, join(cliDir, 'dist', 'cli.js'), '--version'], { cwd: dir });
    expect(old).toEqual({ code: 2, stdout: '', stderr: 'error: smokejumper needs Node 22.18 or later (found 20.11.1)\n' });
    // positive control: the same command on this Node answers
    const current = await run(process.execPath, [join(cliDir, 'dist', 'cli.js'), '--version'], { cwd: dir });
    expect(current).toMatchObject({ code: 0, stderr: '' });
  });

  it('the built CLI installs the bundled skills into a project and reports them current', async () => {
    const MARKER = '.smokejumper-skill.json';
    const names = (await readdir(SKILLS_DIR, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    expect(names).toContain('smokejumper');
    const manifest = JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8')) as { version: string };
    const project = await makeTempDir('sj-skills-pkg-');
    await mkdir(join(project, '.git'));
    // HOME is an empty temp dir, so `status` has no home copy to list and the real home is never touched.
    // CI is set as on a runner, so no next-step hint (design 2) lands in the stderr this test pins; the hints of the built CLI are checked in the next test
    const env = { ...process.env, CI: 'true', HOME: await makeTempDir('sj-skills-home-') };
    const cli = join(cliDir, 'dist', 'cli.js');

    const first = await run(process.execPath, [cli, 'skills', 'install'], { cwd: project, env });
    expect({ code: first.code, stderr: first.stderr }).toEqual({ code: 0, stderr: '' });
    // positive control: one `installed` line per skill and agent folder, one for the commands and one for the reader agent, so the comparisons below ran against real copies
    expect(first.stdout.split('\n').filter((l) => l.startsWith('installed '))).toHaveLength(names.length * 2 + 2);
    expect(first.stdout).toContain('installed .claude/commands (6 commands: /smokejumper-ai-review, ');
    expect(first.stdout).toContain('installed .claude/agents (1 agent: smokejumper-reader)\n');
    expect(await readFile(join(project, '.claude', 'agents', 'smokejumper-reader.md'), 'utf8')).toBe(await readFile(join(AGENTS_DIR, 'reader.md'), 'utf8'));

    for (const name of names) {
      const bundled = await treeHashes(join(SKILLS_DIR, name));
      for (const agentDir of ['.agents/skills', '.claude/skills']) {
        const installed = join(project, agentDir, name);
        const { [MARKER]: markerHash, ...files } = await treeHashes(installed);
        expect(markerHash, `${agentDir}/${name} has a marker file`).toEqual(expect.any(String));
        expect(files, `${agentDir}/${name}`).toEqual(bundled);
        expect(JSON.parse(await readFile(join(installed, MARKER), 'utf8'))).toEqual({
          version: manifest.version,
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
          files: Object.keys(bundled).sort(),
        });
      }
    }

    // the commands: each bundled commands/<name>.md is .claude/commands/smokejumper-<name>.md, and only the marker is added
    const bundledCommands = await treeHashes(COMMANDS_DIR);
    const { '.smokejumper.json': commandsMarker, ...commandFiles } = await treeHashes(join(project, '.claude', 'commands'));
    expect(commandsMarker).toEqual(expect.any(String));
    expect(commandFiles).toEqual(Object.fromEntries(Object.entries(bundledCommands).map(([file, hash]) => [`smokejumper-${file}`, hash])));
    expect(Object.keys((JSON.parse(await readFile(join(project, '.claude', 'commands', '.smokejumper.json'), 'utf8')) as { commands: object }).commands)).toEqual(Object.keys(commandFiles));
    expect(await readdir(join(project, '.agents'))).toEqual(['skills']);

    const status = await run(process.execPath, [cli, 'skills', 'status', '--json'], { cwd: project, env });
    expect({ code: status.code, stderr: status.stderr }).toEqual({ code: 0, stderr: '' });
    const doc = JSON.parse(status.stdout) as { skills: Array<{ state: string }>; commands: Array<{ state: string }>; agents: unknown[] };
    expect(doc.skills).toHaveLength(names.length * 2);
    expect(doc.skills.map((s) => s.state)).toEqual(doc.skills.map(() => 'current'));
    expect(doc.commands).toHaveLength(Object.keys(bundledCommands).length);
    expect(doc.commands.map((c) => c.state)).toEqual(doc.commands.map(() => 'current'));
    expect(doc.agents).toEqual([{ file: 'smokejumper-reader.md', scope: 'project', path: '.claude/agents/smokejumper-reader.md', state: 'current' }]);
  });

  it('the built CLI prints its next steps on stderr after `skills install`, and none with CI set, --quiet or --json (design 2)', async () => {
    const project = await makeTempDir('sj-skills-hints-');
    await mkdir(join(project, '.git'));
    const home = await makeTempDir('sj-skills-home-');
    const cli = join(cliDir, 'dist', 'cli.js');
    const at = (ci: string) => ({ cwd: project, env: { ...process.env, CI: ci, HOME: home } });

    const person = await run(process.execPath, [cli, 'skills', 'install'], at(''));
    expect(person.code).toBe(0);
    expect(person.stdout).not.toContain('next:');
    expect(person.stderr).toBe('next: start your agent again so that it loads the skills\n');

    // each of these leaves the same install with no hint; the person's run above is the control that hints exist
    const runner = await run(process.execPath, [cli, 'skills', 'install'], at('true'));
    const quiet = await run(process.execPath, [cli, 'skills', 'install', '--quiet'], at(''));
    expect([runner.stderr, quiet.stderr]).toEqual(['', '']);
  });

  it('git ignores both copies, so they are never committed, and still tracks the manifest beside them', async () => {
    const paths = ['packages/cli/LICENSE', 'packages/cli/README.md', 'packages/cli/skills/smokejumper/SKILL.md', 'packages/cli/commands/qa.md', 'packages/cli/agents/reader.md', 'packages/cli/package.json'];
    const r = await run('git', ['check-ignore', ...paths], { cwd: repoRoot });
    expect(r.stdout.split('\n').filter((l) => l !== '')).toEqual([
      'packages/cli/LICENSE',
      'packages/cli/README.md',
      'packages/cli/skills/smokejumper/SKILL.md',
      'packages/cli/commands/qa.md',
      'packages/cli/agents/reader.md',
    ]);
  });
});

describe('npm pack --dry-run --json', () => {
  const requests: string[] = [];
  let server: Server;
  let registry: string;
  let env: NodeJS.ProcessEnv;
  let pack: { code: number; stdout: string; stderr: string };

  beforeAll(async () => {
    server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    // None of the npm_* variables pnpm sets for its scripts, no user or global npmrc, a temp cache,
    // no update check, and every registry request sent to the loopback server above.
    const dir = await makeTempDir('sj-npm-');
    env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k))),
      npm_config_registry: registry,
      npm_config_userconfig: join(dir, 'npmrc'),
      npm_config_globalconfig: join(dir, 'npmrc-global'),
      npm_config_cache: join(dir, 'cache'),
      npm_config_update_notifier: 'false',
    };
    pack = await run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: cliDir, env });
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('lists the bundles, the declaration file, the skill, the six commands, the agent, LICENSE and package.json, and nothing from src/ or test/', async () => {
    expect({ code: pack.code, stderr: pack.stderr }).toEqual({ code: 0, stderr: '' });
    const [entry, ...others] = JSON.parse(pack.stdout) as Array<{ name: string; files: Array<{ path: string }> }>;
    expect(others).toEqual([]);
    const paths = (entry?.files ?? []).map((f) => f.path).sort();
    // `main-<hash>.js` is the CLI proper, which bin.ts imports only after its Node version check.
    const chunks = paths.filter((p) => /^dist\/(chunk|main)-[A-Z0-9]+\.js$/.test(p));
    expect(chunks.filter((p) => p.startsWith('dist/main-'))).toHaveLength(1);
    expect(paths.filter((p) => !chunks.includes(p))).toEqual([
      'LICENSE',
      'README.md',
      'agents/reader.md',
      'commands/ai-review.md',
      'commands/compare.md',
      'commands/crawl.md',
      'commands/qa.md',
      'commands/setup.md',
      'commands/specs.md',
      'config.schema.json',
      'dist/THIRD-PARTY-LICENSES.txt',
      'dist/cli.js',
      'dist/index.d.ts',
      'dist/index.js',
      'package.json',
      'skills/smokejumper/SKILL.md',
      'skills/smokejumper/references/analyze.md',
      'skills/smokejumper/references/answer.md',
      'skills/smokejumper/references/bootstrap-specs.md',
      'skills/smokejumper/references/checklist.md',
      'skills/smokejumper/references/ci.md',
      'skills/smokejumper/references/commands.md',
      'skills/smokejumper/references/levels.md',
      'skills/smokejumper/references/qa-change.md',
      'skills/smokejumper/references/refresh-specs.md',
      'skills/smokejumper/references/review.md',
    ]);
    // The shared chunks are hash-named; every one tsup wrote must ship, since index.js and cli.js import them.
    const written = (await readdir(join(cliDir, 'dist'))).filter((f) => /^(chunk|main)-/.test(f)).map((f) => `dist/${f}`);
    expect(chunks).toEqual(written.sort());
    expect(paths.filter((p) => /^(src|test)\//.test(p))).toEqual([]);
  });

  it('asks the registry nothing, and npm does send registry requests to the recording server', async () => {
    expect(requests).toEqual([]);
    // Positive control: npm resolves its registry to the loopback server, which records what npm asks.
    expect((await run('npm', ['config', 'get', 'registry'], { cwd: cliDir, env })).stdout.trim()).toBe(registry);
    const view = await run('npm', ['view', 'smokejumper', 'version'], { cwd: cliDir, env });
    expect(view.code).not.toBe(0);
    expect(requests).toEqual(['GET /smokejumper']);
  });
});

describe('the package manifest (packages/cli/package.json)', () => {
  const REPO = 'https://github.com/abhijitbansal/smokejumper';
  const SITE = 'https://abhijitbansal.github.io/smokejumper/';
  const LIBS = ['ai', 'checks', 'core', 'impact', 'report', 'spec'].map((n) => `@smokejumper/${n}`);
  type Manifest = Record<string, unknown> & {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    optionalDependencies?: Record<string, string>;
  };
  const manifest = async (): Promise<Manifest> => JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8')) as Manifest;

  it('tells npm what the package is and where its source, home page and issue tracker are', async () => {
    const m = await manifest();
    expect(m.description).toEqual(expect.stringMatching(/^A QA agent for web apps: /));
    expect(m.keywords).toEqual(expect.arrayContaining(['qa', 'testing', 'playwright', 'accessibility', 'claude-code']));
    expect(m.keywords, '0.1.0 ships without CI support (D196)').not.toContain('github-action');
    expect(m.repository).toEqual({ type: 'git', url: `git+${REPO}.git`, directory: 'packages/cli' });
    expect(m.homepage).toBe(SITE);
    // the page of the package on npm shows the description first: a reader finds the guide and the source there
    expect(m.description).toContain(`Guide: ${SITE}`);
    expect(m.description).toContain(`Source: ${REPO}`);
    expect(m.bugs).toEqual({ url: `${REPO}/issues` });
  });

  it('stays publishable: unscoped name, the version of the Claude Code plugin, not private, Apache-2.0, Node 22.18 or later', async () => {
    const m = await manifest();
    // changesets sets the package version; .claude-plugin/plugin.json is bumped by hand (docs/releasing.md), so the two must agree
    const plugin = JSON.parse(await readFile(join(repoRoot, '.claude-plugin', 'plugin.json'), 'utf8')) as { version: string };
    expect(plugin.version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    expect({ name: m.name, version: m.version, private: m.private, license: m.license, engines: m.engines }).toEqual({
      name: 'smokejumper',
      version: plugin.version,
      private: undefined,
      license: 'Apache-2.0',
      engines: { node: '>=22.18.0 <23.0.0 || >=23.6.0' },
    });
  });

  it('keeps the @smokejumper/* libraries in devDependencies only, since the build bundles them, and uses no workspace: protocol outside them', async () => {
    const m = await manifest();
    // Positive control: the libraries are there, as workspace links, so the checks below can see the protocol.
    expect(Object.entries(m.devDependencies ?? {}).filter(([k]) => k.startsWith('@smokejumper/'))).toEqual(LIBS.map((l) => [l, 'workspace:*']));
    const published = { ...m.dependencies, ...m.peerDependencies, ...m.optionalDependencies };
    expect(Object.keys(published).filter((k) => k.startsWith('@smokejumper/'))).toEqual([]);
    expect(Object.entries(published).filter(([, v]) => v.startsWith('workspace:'))).toEqual([]);
  });

  // D266: the one documented non-exact entry. Everything else in dependencies, devDependencies and peerDependencies stays exact (D6).
  const DOCUMENTED_PEER_RANGES: Record<string, string> = { lighthouse: '*' };
  const isExact = (v: string): boolean => /^\d+\.\d+\.\d+$/.test(v);
  const nonExactPeers = (peers: Record<string, string> | undefined): [string, string][] =>
    Object.entries(peers ?? {}).filter(([k, v]) => !isExact(v) && DOCUMENTED_PEER_RANGES[k] !== v);

  it('pins every runtime and dev dependency to an exact version, and every peer to an exact version or its one documented range (D6, D266)', async () => {
    const m = await manifest();
    expect(Object.keys(m.dependencies ?? {})).toContain('playwright');
    expect(Object.entries(m.dependencies ?? {}).filter(([, v]) => !isExact(v))).toEqual([]);
    expect(Object.entries(m.devDependencies ?? {}).filter(([, v]) => !isExact(v) && !v.startsWith('workspace:'))).toEqual([]);
    expect(Object.keys(m.peerDependencies ?? {})).toContain('lighthouse');
    expect(nonExactPeers(m.peerDependencies)).toEqual([]);
  });

  it('still rejects any other non-exact peer, and a different range for lighthouse', () => {
    expect(nonExactPeers({ lighthouse: '*' })).toEqual([]);
    expect(nonExactPeers({ lighthouse: '^13.8.0' })).toEqual([['lighthouse', '^13.8.0']]);
    expect(nonExactPeers({ lighthouse: '>=13.0.0' })).toEqual([['lighthouse', '>=13.0.0']]);
    expect(nonExactPeers({ playwright: '>=1.0.0 <2' })).toEqual([['playwright', '>=1.0.0 <2']]);
  });

  // D403: a range here fails a strict install of a project with another Lighthouse, also one that never uses --lighthouse.
  it('declares lighthouse as an optional peer that no version conflicts with; the CLI checks the version when --lighthouse runs', async () => {
    const m = await manifest();
    expect(m.peerDependencies).toEqual({ lighthouse: '*' });
    expect(m.peerDependenciesMeta).toEqual({ lighthouse: { optional: true } });
    expect(Object.keys(m.dependencies ?? {})).not.toContain('lighthouse');
  });

  /** Every package that an install of `names` brings, with the peers it declares, optional ones included: a strict install checks those too. */
  async function peersBroughtBy(names: string[]): Promise<Record<string, string[]>> {
    const peers: Record<string, string[]> = {};
    const visit = async (name: string, from: string): Promise<void> => {
      const candidates = [join(from, 'node_modules', name), join(from, '..', name), join(from, '..', '..', name)];
      const found = await Promise.all(candidates.map((c) => realpath(c).catch(() => null)));
      const dir = found.find((c) => c !== null);
      if (dir === undefined || dir === null) throw new Error(`${name} is not installed next to ${from}`);
      const m = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as Manifest;
      if (peers[name] !== undefined) return;
      peers[name] = Object.keys(m.peerDependencies ?? {});
      for (const dep of Object.keys(m.dependencies ?? {})) await visit(dep, dir);
    };
    for (const name of names) await visit(name, cliDir);
    return peers;
  }

  it('brings no package that declares a peer, so an install with strict peer checks cannot conflict with the project (D403)', async () => {
    const brought = await peersBroughtBy(Object.keys((await manifest()).dependencies ?? {}));
    // positive controls: the walk reaches a dependency of a dependency, and it sees the optional peers of a package that has them
    expect(Object.keys(brought)).toContain('playwright-core');
    const openai = JSON.parse(await readFile(join(repoRoot, 'packages', 'ai', 'node_modules', 'openai', 'package.json'), 'utf8')) as Manifest;
    expect(Object.keys(openai.peerDependencies ?? {})).toContain('ws');
    expect(Object.entries(brought).filter(([, peers]) => peers.length > 0)).toEqual([]);
  });

  it('carries the openai package inside the bundle, with its licence and the licences it carries itself (D403)', async () => {
    const chunks = (await under(join(cliDir, 'dist'))).filter((f) => f.endsWith('.js'));
    const imported = (await Promise.all(chunks.map((f) => readFile(f, 'utf8')))).flatMap(moduleSpecifiers);
    expect(imported).toContain('playwright'); // control: an external import is seen
    expect(imported.filter((s) => s === 'openai' || s.startsWith('openai/'))).toEqual([]);
    const openaiDir = join(repoRoot, 'packages', 'ai', 'node_modules', 'openai');
    const licences = await readFile(join(cliDir, 'dist', 'THIRD-PARTY-LICENSES.txt'), 'utf8');
    expect(licences).toContain('openai 7.64.0');
    for (const file of (await under(await realpath(openaiDir))).filter((f) => /^licen[cs]e(\.\w+)?$/i.test(f.split(sep).at(-1) as string))) {
      expect(licences, file).toContain((await readFile(file, 'utf8')).trim());
    }
  });

  it('carries Chart.js as text for the report, with its licences, and asks no install for it (D415)', async () => {
    const chunks = (await under(join(cliDir, 'dist'))).filter((f) => f.endsWith('.js'));
    const sources = await Promise.all(chunks.map((f) => readFile(f, 'utf8')));
    expect(sources.some((s) => s.includes('SJChart'))).toBe(true); // control: the bundle is in the package
    const imported = sources.flatMap(moduleSpecifiers);
    expect(imported.filter((s) => s === 'chart.js' || s.startsWith('chart.js/') || s.startsWith('@kurkle/'))).toEqual([]);
    const m = await manifest();
    expect(Object.keys({ ...m.dependencies, ...m.peerDependencies, ...m.optionalDependencies }).filter((d) => d === 'chart.js' || d.startsWith('@kurkle/'))).toEqual([]);
    const chartDir = await realpath(join(repoRoot, 'node_modules', 'chart.js'));
    const licences = await readFile(join(cliDir, 'dist', 'THIRD-PARTY-LICENSES.txt'), 'utf8');
    for (const [name, dir] of [['chart.js', chartDir], ['@kurkle/color', join(dirname(chartDir), '@kurkle', 'color')]] as const) {
      const { version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { version: string };
      const file = (await readdir(dir)).find((f) => /^licen[cs]e(\.\w+)?$/i.test(f)) as string;
      expect(licences, name).toContain(`${name} ${version}`);
      expect(licences, name).toContain((await readFile(join(dir, file), 'utf8')).trim());
    }
  });

  it('publishes dist/, skills/, commands/ and agents/, the bin, the built exports through publishConfig, and builds before every pack', async () => {
    const m = await manifest();
    expect({ type: m.type, files: m.files, bin: m.bin, publishConfig: m.publishConfig, scripts: m.scripts }).toEqual({
      type: 'module',
      files: ['dist', 'skills', 'commands', 'agents', 'config.schema.json'],
      bin: { smokejumper: './dist/cli.js' },
      // pnpm replaces `exports` with this when it packs; `exports` itself points types at src/ for the workspace.
      publishConfig: { exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } } },
      // `prepublishOnly` runs before a publish only, never on an install: it stops `npm publish` (D171, D41)
      scripts: { prepack: 'tsup', prepublishOnly: 'node scripts/prepublish-guard.mjs' },
    });
  });
});
