import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { register, runImpact, type ImpactOptions } from '../src/commands/impact';
import { prepareRun, register as registerRun, type RunOptions } from '../src/commands/run';
import type { ExecuteArgs } from '../src/commands/shared';
import { fakeIo, programWith } from './fake-io';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';

scrubGitEnv();

const CONFIG = "export default { baseURL: 'http://localhost:3000', framework: 'nextjs-app' };\n";

/** A two-route Next.js app with one approved spec per route, committed on main. */
const BASE: Record<string, string> = {
  'smokejumper.config.mjs': CONFIG,
  'app/layout.tsx': 'export default function RootLayout({ children }: { children: unknown }) {\n  return children;\n}\n',
  'app/page.tsx': "import { Header } from '../components/Header';\n\nexport default function Home() {\n  return Header();\n}\n",
  'app/cart/page.tsx': "import { Cart } from '../../components/Cart';\n\nexport default function CartPage() {\n  return Cart();\n}\n",
  'components/Header.tsx': "export function Header() {\n  return 'header';\n}\n",
  'components/Cart.tsx': "export function Cart() {\n  return 'cart';\n}\n",
  'lib/orphan.ts': 'export const unused = 1;\n',
  'README.md': '# shop\n',
  'smokejumper/specs/index.md': '---\nroute: /\npurpose: The home page.\nstatus: approved\n---\n',
  'smokejumper/specs/cart.md': '---\nroute: /cart\npurpose: Show what is in the cart.\nstatus: approved\n---\n',
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(over: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'sj-impact-'));
  dirs.push(dir);
  writeFiles(dir, { ...BASE, ...over });
  git(dir, 'init', '-q', '-b', 'main');
  commitAll(dir, 'base');
  return dir;
}

/** On a new branch `feature`: one committed edit to the cart component, then an uncommitted edit to the header. */
function featureBranch(): string {
  const dir = repo();
  git(dir, 'checkout', '-q', '-b', 'feature');
  writeFiles(dir, { 'components/Cart.tsx': "export function Cart() {\n  return 'cart v2';\n}\n" });
  commitAll(dir, 'cart v2');
  writeFiles(dir, { 'components/Header.tsx': "export function Header() {\n  return 'header v2';\n}\n" });
  return dir;
}

async function impact(cwd: string, options: ImpactOptions) {
  const f = fakeIo(cwd);
  const code = await runImpact(options, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const affectedOf = (stdout: string): string[] => (JSON.parse(stdout) as { affected: string[] }).affected;

describe('smokejumper impact', () => {
  it('prints the result as JSON with exactly the documented keys, in order', async () => {
    const dir = repo();
    writeFiles(dir, { 'components/Cart.tsx': "export function Cart() {\n  return 'cart v2';\n}\n" });
    const r = await impact(dir, { base: 'main', json: true });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    const expected = {
      affected: ['cart'],
      reason: { cart: ['components/Cart.tsx'] },
      escalated: false,
      escalations: [],
      changedFiles: [{ path: 'components/Cart.tsx', status: 'M' }],
      ignoredFiles: [],
      newRoutes: [],
      warnings: [],
    };
    expect(r.stdout).toBe(`${JSON.stringify(expected, null, 2)}\n`);
  });

  it('counts committed changes on the branch and working-tree changes when there is no --head', async () => {
    const dir = featureBranch();
    const r = await impact(dir, { base: 'main', json: true });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      affected: ['cart', 'index'],
      reason: { cart: ['components/Cart.tsx'], index: ['components/Header.tsx'] },
      escalated: false,
    });
  });

  it('leaves the working tree out when --head names another ref (D95)', async () => {
    const dir = featureBranch();
    const withHead = await impact(dir, { base: 'main', head: 'feature', json: true });
    expect(withHead.code).toBe(0);
    expect(JSON.parse(withHead.stdout)).toMatchObject({ affected: ['cart'], changedFiles: [{ path: 'components/Cart.tsx', status: 'M' }] });
    expect(affectedOf((await impact(dir, { base: 'main', json: true })).stdout)).toEqual(['cart', 'index']);
  });

  it('leaves uncommitted changes out with --no-working-tree', async () => {
    const dir = repo();
    writeFiles(dir, { 'components/Header.tsx': "export function Header() {\n  return 'header v2';\n}\n" });
    const without = await impact(dir, { base: 'main', workingTree: false, json: true });
    expect(JSON.parse(without.stdout)).toMatchObject({ affected: [], changedFiles: [] });
    expect(affectedOf((await impact(dir, { base: 'main', json: true })).stdout)).toEqual(['index']);
  });

  it('escalates to every spec for a change that reaches no route, and warns with the file name', async () => {
    const dir = repo();
    writeFiles(dir, { 'lib/orphan.ts': 'export const unused = 2;\n' });
    const r = await impact(dir, { base: 'main', json: true });
    expect(r.code).toBe(0);
    const result = JSON.parse(r.stdout);
    expect(result).toMatchObject({ affected: ['cart', 'index'], escalated: true, escalations: [{ file: 'lib/orphan.ts', rule: 'unmapped' }] });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('lib/orphan.ts');
  });

  it('lists a new page that has no spec under newRoutes', async () => {
    const dir = repo();
    writeFiles(dir, { 'app/promo/page.tsx': 'export default function Promo() {\n  return null;\n}\n' });
    const r = await impact(dir, { base: 'main', json: true });
    expect(JSON.parse(r.stdout)).toMatchObject({ affected: [], escalated: false, newRoutes: ['/promo'], changedFiles: [{ path: 'app/promo/page.tsx', status: 'A' }] });
  });

  it('turns a git failure into a git-error escalation of every spec and still exits 0', async () => {
    const dir = repo();
    const r = await impact(dir, { base: 'no-such-branch', json: true });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ affected: ['cart', 'index'], escalated: true, escalations: [{ file: '', rule: 'git-error' }], changedFiles: [] });
  });

  it('prints a readable table without --json', async () => {
    const dir = featureBranch();
    writeFiles(dir, { 'README.md': '# shop, now with a cart\n' });
    const r = await impact(dir, { base: 'main' });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(
      [
        'impact of main...HEAD (working tree included)',
        'framework: nextjs-app',
        'changed: 3 files, 1 ignored',
        'affected: 2 specs',
        '  cart   components/Cart.tsx',
        '  index  components/Header.tsx',
        '',
      ].join('\n'),
    );
  });

  // Final review Minor: the table never said which adapter decided, so a generic project (which escalates or ignores
  // differently) had no hint. The framework is the second line; JSON output is unchanged.
  it.each(['generic', 'vite'])('names the %s framework on the second line of the table, and not in the JSON', async (framework) => {
    const dir = repo({ 'smokejumper.config.mjs': `export default { baseURL: 'http://localhost:3000', framework: '${framework}' };\n` });
    writeFiles(dir, { 'README.md': '# shop v2\n' });
    const table = (await impact(dir, { base: 'main' })).stdout.split('\n');
    expect(table.slice(0, 2)).toEqual(['impact of main...HEAD (working tree included)', `framework: ${framework}`]);
    const json = JSON.parse((await impact(dir, { base: 'main', json: true })).stdout) as Record<string, unknown>;
    expect(Object.keys(json)).toEqual(['affected', 'reason', 'escalated', 'escalations', 'changedFiles', 'ignoredFiles', 'newRoutes', 'warnings']);
  });

  it('shows escalations, new routes and warnings in the table', async () => {
    const dir = repo();
    writeFiles(dir, { 'lib/orphan.ts': 'export const unused = 2;\n', 'app/promo/page.tsx': 'export default function Promo() {\n  return null;\n}\n' });
    const lines = (await impact(dir, { base: 'main', head: 'HEAD' })).stdout.split('\n');
    expect(lines.slice(0, 4)).toEqual(['impact of main...HEAD (working tree included)', 'framework: nextjs-app', 'changed: 2 files, 0 ignored', 'escalated: every spec runs']);
    expect(lines[4]).toMatch(/^ {2}unmapped {2}lib\/orphan\.ts {2}\S/);
    expect(lines.slice(5, 8)).toEqual(['affected: 2 specs (all)', '  cart   lib/orphan.ts', '  index  lib/orphan.ts']);
    expect(lines.slice(8, 10)).toEqual(['new routes without a spec: 1', '  /promo']);
    expect(lines[10]).toBe('warnings: 1');
    expect(lines[11]).toMatch(/^ {2}.*lib\/orphan\.ts/);
    expect(lines.slice(12)).toEqual(['']);
  });

  it('says when no spec is affected, and names the git error in the table', async () => {
    const dir = repo();
    writeFiles(dir, { 'README.md': '# shop v2\n' });
    expect((await impact(dir, { base: 'main', workingTree: false })).stdout).toBe(
      ['impact of main...HEAD (committed changes only)', 'framework: nextjs-app', 'changed: 0 files, 0 ignored', 'affected: none', ''].join('\n'),
    );
    const broken = (await impact(dir, { base: 'nope' })).stdout.split('\n');
    expect(broken[3]).toBe('escalated: every spec runs');
    expect(broken[4]).toMatch(/^ {2}git-error {2}\(git\) {2}git .*nope/);
    expect(broken.slice(5)).toEqual(['affected: 2 specs (all)', '  cart', '  index', '']);
  });

  it('resolves --cwd against the working directory', async () => {
    const dir = repo();
    writeFiles(dir, { 'components/Cart.tsx': "export function Cart() {\n  return 'cart v2';\n}\n" });
    const r = await impact(dirname(dir), { base: 'main', cwd: basename(dir), json: true });
    expect(r.code).toBe(0);
    expect(affectedOf(r.stdout)).toEqual(['cart']);
  });

  it('exits 2 naming smokejumper init when there is no config', async () => {
    const dir = repo();
    rmSync(join(dir, 'smokejumper.config.mjs'));
    expect(await impact(dir, { base: 'main' })).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: no smokejumper.config.{ts,mts,mjs,js} found in ${dir}. Create one with: smokejumper init\n`,
    });
  });

  it('exits 2 for an unknown framework in the config, listing the accepted values', async () => {
    const dir = repo({ 'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:3000', framework: 'nextjs' };\n" });
    const r = await impact(dir, { base: 'main', json: true });
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(
      `error: ${join(dir, 'smokejumper.config.mjs')}: invalid config key "framework": must be one of nextjs-app, nextjs-pages, remix, react-router, generic, astro, vite (got "nextjs")\n`,
    );
  });

  it('exits 2 listing every spec file that does not parse', async () => {
    const dir = repo({ 'smokejumper/specs/broken.md': '---\npurpose: no route here\n---\n' });
    const r = await impact(dir, { base: 'main', json: true });
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/^error: 1 spec file\(s\) are invalid:\n {2}smokejumper\/specs\/broken\.md(:\d+)?: .*route/);
  });

  it('prints config warnings on stderr and keeps stdout pure JSON', async () => {
    const dir = repo({ 'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:3000', framework: 'remix' };\n" });
    writeFiles(dir, { 'components/Cart.tsx': "export function Cart() {\n  return 'cart v2';\n}\n" });
    const r = await impact(dir, { base: 'main', json: true });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('warning: framework "remix" has no dedicated adapter in v0.1; the generic adapter is used (coarser, still correct)\n');
    expect(JSON.parse(r.stdout)).toMatchObject({ escalated: true, escalations: [{ file: 'components/Cart.tsx', rule: 'unmapped' }] });
  });

  it.each([
    ['no --base', {}, 'error: missing --base <ref>\n'],
    ['an empty --base', { base: '' }, 'error: missing --base <ref>\n'],
    ['an empty --head', { base: 'main', head: '' }, 'error: --head must not be empty\n'],
  ])('exits 2 for %s', async (_label, options, message) => {
    const dir = repo();
    expect(await impact(dir, options)).toEqual({ code: 2, stdout: '', stderr: message });
  });

  it('registers impact so that --head alone leaves the working tree out and --no-working-tree is passed through', async () => {
    const dir = featureBranch();
    const withHead = fakeIo(dir);
    expect(await programWith(register, withHead.io).run(['impact', '--base', 'main', '--head', 'feature', '--json'])).toBe(0);
    expect(affectedOf(withHead.stdout())).toEqual(['cart']);
    const noTree = fakeIo(dir);
    expect(await programWith(register, noTree.io).run(['impact', '--base', 'main', '--no-working-tree', '--json'])).toBe(0);
    expect(affectedOf(noTree.stdout())).toEqual(['cart']);
    const plain = fakeIo(dir);
    expect(await programWith(register, plain.io).run(['impact', '--base', 'main', '--json'])).toBe(0);
    expect(affectedOf(plain.stdout())).toEqual(['cart', 'index']);
  });

  it('registers impact with a required --base and rejects unknown flags', async () => {
    const dir = repo();
    const cli = programWith(register, fakeIo(dir).io);
    await expect(cli.run(['impact'])).rejects.toMatchObject({ code: 'commander.missingMandatoryOptionValue' });
    await expect(cli.run(['impact', '--base', 'main', '--bogus'])).rejects.toMatchObject({ code: 'commander.unknownOption' });
  });
});

const ABOUT: Record<string, string> = {
  'app/about/page.tsx': 'export default function About() {\n  return null;\n}\n',
  'smokejumper/specs/about.md': '---\nroute: /about\npurpose: Say who we are.\nstatus: approved\n---\n',
};
const EDIT_CART = { 'components/Cart.tsx': "export function Cart() {\n  return 'cart v2';\n}\n" };
const EDIT_HEADER = { 'components/Header.tsx': "export function Header() {\n  return 'header v2';\n}\n" };

/** `run --changed` up to the point where it would start a browser: prepareRun returns what to execute, or an exit code. */
async function prepare(cwd: string, options: RunOptions) {
  const f = fakeIo(cwd);
  const result = await prepareRun({ changed: true, base: 'main', ...options }, f.io);
  return { result, stderr: f.stderr() };
}

const targetIds = (result: ExecuteArgs | number): string[] =>
  typeof result === 'number' ? [`exit ${result}`] : result.targets.map((t) => t.spec.id);

describe('run --changed with no spec at all names the specs folder as one plain line (D424)', () => {
  it('writes no control character of specsDir to the terminal', async () => {
    const dir = repo({ 'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:3000', framework: 'nextjs-app', specsDir: 'none\\u001b[2K\\nfake' };\n" });
    git(dir, 'checkout', '-q', '-b', 'feature');
    writeFiles(dir, { 'README.md': '# shop, again\n' });

    const { result, stderr } = await prepare(dir, {});

    expect(result).toBe(0);
    expect(stderr).toContain('there is no spec in none [2K fake\n');
    expect(stderr).not.toContain('\u001b');
  });
});

describe('run --changed says what the impact map decided', () => {
  it('run --changed prints affected ids and escalation reasons', async () => {
    const dir = repo(ABOUT);
    writeFiles(dir, EDIT_CART);
    const narrow = await prepare(dir, {});
    expect(narrow.stderr).toBe('impact: 1 of 3 specs affected (cart); framework nextjs-app\n');
    expect(targetIds(narrow.result)).toEqual(['cart']);

    writeFiles(dir, { 'lib/orphan.ts': 'export const unused = 2;\n' });
    const wide = await prepare(dir, {});
    expect(wide.stderr.split('\n')).toEqual([
      'impact: 3 of 3 specs affected (about, cart, index); framework nextjs-app',
      "impact: escalation unmapped lib/orphan.ts: reaches no route and no spec's sources glob matches it",
      "warning: unmapped change: lib/orphan.ts (reaches no route and no spec's sources glob matches it); running all specs",
      '',
    ]);
    expect(targetIds(wide.result)).toEqual(['about', 'cart', 'index']);
  });

  it('names a git failure as an escalation without a file', async () => {
    const r = await prepare(repo(), { base: 'no-such-branch' });
    const lines = r.stderr.split('\n');
    expect(lines[0]).toBe('impact: 2 of 2 specs affected (cart, index); framework nextjs-app');
    expect(lines[1]).toMatch(/^impact: escalation git-error: git .*no-such-branch/);
    expect(lines).toHaveLength(3);
  });

  it('says so when nothing is affected', async () => {
    const dir = repo();
    writeFiles(dir, { 'README.md': '# shop v2\n' });
    const r = await prepare(dir, {});
    expect(r.stderr).toBe('impact: 0 of 2 specs affected; framework nextjs-app\n');
    expect(targetIds(r.result)).toEqual([]);
  });

  // Final review Minor: the line never said which adapter decided; a generic project escalates and ignores differently.
  it.each(['generic', 'vite'])('names the %s framework that decided on the first impact line', async (framework) => {
    const dir = repo({ 'smokejumper.config.mjs': `export default { baseURL: 'http://localhost:3000', framework: '${framework}' };\n` });
    writeFiles(dir, { 'README.md': '# shop v2\n' });
    const r = await prepare(dir, {});
    expect(r.stderr.split('\n')[0]).toBe(`impact: 0 of 2 specs affected; framework ${framework}`);
  });

  it('prints nothing about the impact with --quiet', async () => {
    const dir = repo();
    writeFiles(dir, { 'lib/orphan.ts': 'export const unused = 2;\n' });
    const r = await prepare(dir, { quiet: true });
    expect(r.stderr).toBe('');
    expect(targetIds(r.result)).toEqual(['cart', 'index']);
  });

  it('prints no impact line without --changed (positive control)', async () => {
    const dir = repo();
    writeFiles(dir, EDIT_CART);
    const f = fakeIo(dir);
    const result = await prepareRun({}, f.io);
    expect(f.stderr()).toBe('');
    expect(targetIds(result)).toEqual(['cart', 'index']);
  });

  it('--spec that excludes every affected spec is exit 2', async () => {
    const dir = repo(ABOUT);
    writeFiles(dir, { ...EDIT_CART, ...EDIT_HEADER });
    const r = await prepare(dir, { spec: 'about' });
    expect(r.result).toBe(2);
    expect(r.stderr.split('\n')).toEqual([
      'impact: 2 specs affected, none selected by --spec about',
      'error: nothing to run. Pass --allow-empty to exit 0 when the diff affects specs that --spec leaves out, or change --spec',
      '',
    ]);
  });

  it('--spec that excludes every affected spec exits 0 with --allow-empty, and --quiet keeps the line off stderr', async () => {
    const dir = repo(ABOUT);
    writeFiles(dir, { ...EDIT_CART, ...EDIT_HEADER });
    const loud = await prepare(dir, { spec: 'about', allowEmpty: true });
    expect(loud.result).toBe(0);
    expect(loud.stderr).toBe('impact: 2 specs affected, none selected by --spec about\n');
    const quiet = await prepare(dir, { spec: 'about', allowEmpty: true, quiet: true });
    expect(quiet.result).toBe(0);
    expect(quiet.stderr).toBe('');
  });

  it('--spec that keeps an affected spec runs it (positive control)', async () => {
    const dir = repo(ABOUT);
    writeFiles(dir, { ...EDIT_CART, ...EDIT_HEADER });
    const r = await prepare(dir, { spec: 'cart' });
    expect(r.stderr).toBe('impact: 2 of 3 specs affected (cart, index); framework nextjs-app\n');
    expect(targetIds(r.result)).toEqual(['cart']);
  });

  it('--spec with nothing affected still runs the usual no-browser path, not exit 2 (positive control)', async () => {
    const dir = repo(ABOUT);
    writeFiles(dir, { 'README.md': '# shop v2\n' });
    const r = await prepare(dir, { spec: 'about' });
    expect(r.stderr).toBe('impact: 0 of 3 specs affected; framework nextjs-app\n');
    expect(targetIds(r.result)).toEqual([]);
  });

  it('--allow-empty without --changed exits 2', async () => {
    const f = fakeIo(repo());
    expect(await prepareRun({ allowEmpty: true }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --allow-empty only applies together with --changed\n');
  });

  describe('with no spec at all (a project that has just run init)', () => {
    const NO_SPECS: Record<string, string> = Object.fromEntries(
      Object.entries(BASE).filter(([file]) => !file.startsWith('smokejumper/specs/')).concat([['smokejumper/specs/.gitkeep', '']]),
    );
    /** A committed project with no spec; `repo` merges over BASE, so build it directly. */
    function noSpecRepo(opts: { specsFolder?: boolean } = {}): string {
      const dir = mkdtempSync(join(tmpdir(), 'sj-nospec-'));
      dirs.push(dir);
      const files = opts.specsFolder === false ? Object.fromEntries(Object.entries(NO_SPECS).filter(([file]) => !file.startsWith('smokejumper/specs/'))) : NO_SPECS;
      writeFiles(dir, files);
      git(dir, 'init', '-q', '-b', 'main');
      commitAll(dir, 'base');
      return dir;
    }

    // Final review A15 (D180): exit 0 stays (a fresh project's first pull request passes), but the run says, loudly,
    // that nothing was tested and why, so a misnamed specsDir is not a green check nobody can explain.
    const EMPTY_WARNING =
      'warning: no specs found in smokejumper/specs (the folder has no spec file): nothing was tested. If specsDir in the config names the wrong folder, correct it; otherwise draft specs with: smokejumper plan <url>\n' +
      'smokejumper PASS (exit 0) with a warning: nothing was tested, because there is no spec in smokejumper/specs\n';
    const MISSING_WARNING =
      'warning: no specs found in smokejumper/specs (the folder does not exist): nothing was tested. If specsDir in the config names the wrong folder, correct it; otherwise draft specs with: smokejumper plan <url>\n' +
      'smokejumper PASS (exit 0) with a warning: nothing was tested, because there is no spec in smokejumper/specs\n';

    it('run --changed exits 0 and warns that nothing was tested when the specs folder is empty and the diff touches no route', async () => {
      const dir = noSpecRepo();
      writeFiles(dir, { 'README.md': '# shop v2\n' });
      const r = await prepare(dir, {});
      expect(r.result).toBe(0);
      expect(r.stderr).toBe(EMPTY_WARNING);
    });

    it('names a specs folder that does not exist as missing, and still exits 0', async () => {
      const dir = noSpecRepo({ specsFolder: false });
      writeFiles(dir, { 'README.md': '# shop v2\n' });
      const r = await prepare(dir, {});
      expect(r.result).toBe(0);
      expect(r.stderr).toBe(MISSING_WARNING);
    });

    it('names the configured folder when specsDir is not the default', async () => {
      const dir = noSpecRepo({ specsFolder: false });
      writeFiles(dir, { 'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:3000', framework: 'nextjs-app', specsDir: 'qa/specs' };\n", 'README.md': '# shop v2\n' });
      const r = await prepare(dir, {});
      expect(r.result).toBe(0);
      expect(r.stderr).toContain('warning: no specs found in qa/specs (the folder does not exist)');
      expect(r.stderr).toContain('because there is no spec in qa/specs');
    });

    it('says it also with --quiet, since it is the only reason nothing ran', async () => {
      const dir = noSpecRepo();
      writeFiles(dir, { 'README.md': '# shop v2\n' });
      const r = await prepare(dir, { quiet: true });
      expect(r.result).toBe(0);
      expect(r.stderr).toBe(EMPTY_WARNING);
    });

    it('run without --changed still exits 2 for a project with no spec (positive control)', async () => {
      const f = fakeIo(noSpecRepo());
      expect(await prepareRun({}, f.io)).toBe(2);
      expect(f.stderr()).toBe('error: no specs found in smokejumper/specs. Add spec files there (see the README).\n');
    });

    it('run --changed with a new page and no spec goes on to the drafting path instead of the no-specs exit', async () => {
      const dir = noSpecRepo();
      writeFiles(dir, { 'app/pricing/page.tsx': "export default function Pricing() {\n  return 'pricing';\n}\n" });
      const r = await prepare(dir, {});
      expect(r.stderr).toBe('impact: 0 of 0 specs affected; framework nextjs-app\n');
      if (typeof r.result === 'number') throw new Error(`expected something to execute, got exit ${r.result}`);
      expect(r.result.targets).toEqual([]);
      expect(r.result.changed?.impact.newRoutes).toEqual(['/pricing']);
    });

    it('run --changed --spec still exits 2 when no spec exists to match', async () => {
      const dir = noSpecRepo();
      writeFiles(dir, { 'README.md': '# shop v2\n' });
      const r = await prepare(dir, { spec: 'cart' });
      expect(r.result).toBe(2);
      expect(r.stderr).toBe('error: --spec "cart" matches no spec. Spec ids: (none found in smokejumper/specs)\n');
    });
  });

  it('registers --allow-empty on run', async () => {
    const dir = repo();
    await expect(programWith(registerRun, fakeIo(dir).io).run(['run', '--allow-empty', '--bogus'])).rejects.toMatchObject({ code: 'commander.unknownOption' });
    const f = fakeIo(dir);
    expect(await programWith(registerRun, f.io).run(['run', '--allow-empty'])).toBe(2);
    expect(f.stderr()).toBe('error: --allow-empty only applies together with --changed\n');
  });
});

describe('exclude with the diff (D412)', () => {
  const config = (extra: string) => ({ 'smokejumper.config.mjs': `export default { baseURL: 'http://localhost:3000', framework: 'nextjs-app'${extra} };\n` });
  const PROMO = { 'app/promo/page.tsx': 'export default function Promo() {\n  return null;\n}\n' };

  it('lists an excluded route neither as affected nor as new, and says why', async () => {
    const dir = repo(config(", exclude: ['/cart', '/promo']"));
    writeFiles(dir, { ...EDIT_CART, ...EDIT_HEADER, ...PROMO });
    const r = await impact(dir, { base: 'main', json: true });
    expect(r.code).toBe(0);
    const result = JSON.parse(r.stdout);
    expect([result.affected, Object.keys(result.reason), result.newRoutes]).toEqual([['index'], ['index'], []]);
    expect(result.warnings).toEqual(['left out by exclude: cart, /promo']);
  });

  it('lists both without the exclude (positive control)', async () => {
    const dir = repo(config(''));
    writeFiles(dir, { ...EDIT_CART, ...EDIT_HEADER, ...PROMO });
    const result = JSON.parse((await impact(dir, { base: 'main', json: true })).stdout);
    expect([result.affected, result.newRoutes, result.warnings]).toEqual([['cart', 'index'], ['/promo'], []]);
  });

  it('run --changed does not target an excluded spec, and keeps no excluded new route to draft', async () => {
    const dir = repo();
    writeFiles(dir, { ...EDIT_CART, ...EDIT_HEADER, ...PROMO });
    const r = await prepare(dir, { exclude: ['/cart', '/promo'] });
    expect(targetIds(r.result)).toEqual(['index']);
    expect((r.result as ExecuteArgs).changed?.impact.newRoutes).toEqual([]);
    expect(r.stderr).toContain('warning: new route /promo is left out by exclude; no draft\n');
  });

  it('run --changed exits 2 when every affected spec is left out, and 0 with --allow-empty', async () => {
    const dir = repo();
    writeFiles(dir, EDIT_CART);
    const refused = await prepare(dir, { exclude: ['/cart'] });
    expect(refused.result).toBe(2);
    expect(refused.stderr).toContain('error: every selected spec is left out by --exclude: nothing to run\n');
    const allowed = await prepare(dir, { exclude: ['/cart'], allowEmpty: true });
    expect(allowed.result).toBe(0);
    expect(allowed.stderr).toContain('impact: every selected spec is left out by --exclude: nothing to run\n');
  });
});

describe('a custom runsDir does not escalate', () => {
  const untrackedRuns = { 'qa-runs/20261205-100000-ab12/report.json': '{}\n', 'qa-runs/latest.txt': '20261205-100000-ab12\n' };
  const config = (extra: string) => ({ 'smokejumper.config.mjs': `export default { baseURL: 'http://localhost:3000', framework: 'nextjs-app'${extra} };\n` });

  it('a custom runsDir does not escalate', async () => {
    const dir = repo(config(", runsDir: 'qa-runs'"));
    writeFiles(dir, { ...untrackedRuns, ...EDIT_CART });
    const r = await prepare(dir, {});
    expect(r.stderr).toBe('impact: 1 of 2 specs affected (cart); framework nextjs-app\n');
    expect(targetIds(r.result)).toEqual(['cart']);
  });

  it('the same untracked files escalate when runsDir is the default (control)', async () => {
    const dir = repo();
    writeFiles(dir, { ...untrackedRuns, ...EDIT_CART });
    const r = await prepare(dir, {});
    expect(r.stderr.split('\n')[0]).toBe('impact: 2 of 2 specs affected (cart, index); framework nextjs-app');
    expect(r.stderr).toContain('impact: escalation unmapped qa-runs/20261205-100000-ab12/report.json:');
  });

  it('smokejumper impact reads runsDir too, so it agrees with run --changed', async () => {
    const dir = repo(config(", runsDir: 'qa-runs'"));
    writeFiles(dir, { ...untrackedRuns, ...EDIT_CART });
    const r = await impact(dir, { base: 'main', json: true });
    expect(JSON.parse(r.stdout)).toMatchObject({ affected: ['cart'], escalated: false });
  });
});
