import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { register, runImpact, type ImpactOptions } from '../src/commands/impact';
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
        'changed: 3 files, 1 ignored',
        'affected: 2 specs',
        '  cart   components/Cart.tsx',
        '  index  components/Header.tsx',
        '',
      ].join('\n'),
    );
  });

  it('shows escalations, new routes and warnings in the table', async () => {
    const dir = repo();
    writeFiles(dir, { 'lib/orphan.ts': 'export const unused = 2;\n', 'app/promo/page.tsx': 'export default function Promo() {\n  return null;\n}\n' });
    const lines = (await impact(dir, { base: 'main', head: 'HEAD' })).stdout.split('\n');
    expect(lines.slice(0, 3)).toEqual(['impact of main...HEAD (working tree included)', 'changed: 2 files, 0 ignored', 'escalated: every spec runs']);
    expect(lines[3]).toMatch(/^ {2}unmapped {2}lib\/orphan\.ts {2}\S/);
    expect(lines.slice(4, 7)).toEqual(['affected: 2 specs (all)', '  cart   lib/orphan.ts', '  index  lib/orphan.ts']);
    expect(lines.slice(7, 9)).toEqual(['new routes without a spec: 1', '  /promo']);
    expect(lines[9]).toBe('warnings: 1');
    expect(lines[10]).toMatch(/^ {2}.*lib\/orphan\.ts/);
    expect(lines.slice(11)).toEqual(['']);
  });

  it('says when no spec is affected, and names the git error in the table', async () => {
    const dir = repo();
    writeFiles(dir, { 'README.md': '# shop v2\n' });
    expect((await impact(dir, { base: 'main', workingTree: false })).stdout).toBe(
      ['impact of main...HEAD (committed changes only)', 'changed: 0 files, 0 ignored', 'affected: none', ''].join('\n'),
    );
    const broken = (await impact(dir, { base: 'nope' })).stdout.split('\n');
    expect(broken[2]).toBe('escalated: every spec runs');
    expect(broken[3]).toMatch(/^ {2}git-error {2}\(git\) {2}git .*nope/);
    expect(broken.slice(4)).toEqual(['affected: 2 specs (all)', '  cart', '  index', '']);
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
