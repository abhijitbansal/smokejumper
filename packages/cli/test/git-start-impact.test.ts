// The git that `impact`, `routes` and `run --changed` start, through @smokejumper/impact (D346 (5a), (11)): by the absolute path of the
// git on PATH, never a program named git in the project folder, and with no command from the repository's config. Real git in temp
// repositories; POSIX only (the planted program and the monitor are shell scripts).
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runImpact } from '../src/commands/impact';
import { prepareRun } from '../src/commands/run';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';
import { configYaml } from './helpers';

scrubGitEnv();

const POSIX = process.platform !== 'win32';

afterEach(() => {
  vi.unstubAllEnvs();
});

const FILES: Record<string, string> = {
  'smokejumper.config.yaml': configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'nextjs-app' }),
  '.gitignore': 'app/hidden/\n',
  'app/layout.tsx': 'export default function RootLayout({ children }: { children: unknown }) {\n  return children;\n}\n',
  'app/page.tsx': "export default function Home() {\n  return 'home';\n}\n",
  'app/cart/page.tsx': "import { Cart } from '../../components/Cart';\n\nexport default function CartPage() {\n  return Cart();\n}\n",
  'components/Cart.tsx': "export function Cart() {\n  return 'cart';\n}\n",
  'smokejumper/specs/index.md': '---\nroute: /\npurpose: The home page.\nstatus: approved\n---\n',
  'smokejumper/specs/cart.md': '---\nroute: /cart\npurpose: Show what is in the cart.\nstatus: approved\n---\n',
  // a hostile clone commits a program named git
  git: '#!/bin/sh\ntouch "$(dirname "$0")/ran"\nexit 1\n',
};

/** A committed project on main with a program named `git` in it, a cart edit not committed, and a route git ignores. */
async function plantedProject(): Promise<string> {
  const dir = await makeTempDir('sj-impact-git-');
  git(dir, 'init', '-q', '-b', 'main');
  writeFiles(dir, FILES);
  chmodSync(join(dir, 'git'), 0o755);
  commitAll(dir, 'base');
  writeFiles(dir, { 'components/Cart.tsx': "export function Cart() {\n  return 'cart v2';\n}\n", 'app/hidden/page.tsx': 'export default function Hidden() {\n  return null;\n}\n' });
  return dir;
}

const realGitDir = (): string => {
  const dir = (process.env.PATH ?? '').split(delimiter).filter((d) => d !== '' && d !== '.').find((d) => existsSync(join(d, 'git')));
  if (!dir) throw new Error('no git on PATH');
  return dir;
};

describe.skipIf(!POSIX)('a program named git in the project folder', () => {
  it('is what a bare `git` started there runs under this PATH (control for the rows below)', async () => {
    const dir = await plantedProject();
    try {
      execFileSync('git', ['--version'], { cwd: dir, env: { PATH: `.${delimiter}${realGitDir()}` }, stdio: 'ignore' });
    } catch {
      // the planted program exits 1: what the control looks at is the file it leaves
    }
    expect(existsSync(join(dir, 'ran'))).toBe(true);
  });

  it('is never run by `impact`, which answers from the real git', async () => {
    const dir = await plantedProject();
    vi.stubEnv('PATH', `.${delimiter}${realGitDir()}`);
    const f = fakeIo(dir);

    expect(await runImpact({ base: 'main', json: true }, f.io)).toBe(0);
    expect((JSON.parse(f.stdout()) as { affected: string[] }).affected).toEqual(['cart']);
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });

  it('is not a git to fall back to: with no git in an absolute PATH entry `impact` escalates on a git error, and `routes` still lists the routes', async () => {
    const dir = await plantedProject();
    vi.stubEnv('PATH', '.');
    const f = fakeIo(dir);

    expect(await runImpact({ base: 'main', json: true }, f.io)).toBe(0);
    const result = JSON.parse(f.stdout()) as { affected: string[]; escalated: boolean; escalations: Array<{ rule: string; detail: string }> };
    expect(result.affected).toEqual(['cart', 'index']);
    expect(result.escalated).toBe(true);
    expect(result.escalations.map((e) => e.rule)).toEqual(['git-error']);
    expect(result.escalations[0]?.detail).toContain('no git program found in an absolute entry of PATH');

    const g = fakeIo(dir);
    expect(await runCli(['routes', '--json'], g.io)).toBe(0);
    // the folder walk lists the route that git ignores
    expect((JSON.parse(g.stdout()) as { routes: Array<{ route: string }> }).routes.map((r) => r.route)).toEqual(['/', '/cart', '/hidden']);
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });

  it('is never run by `run --changed`, which answers from the real git', async () => {
    const dir = await plantedProject();
    vi.stubEnv('PATH', `.${delimiter}${realGitDir()}`);
    const f = fakeIo(dir);

    const result = await prepareRun({ changed: true, base: 'main' }, f.io);
    if (typeof result === 'number') throw new Error(`expected something to execute, got exit ${result}: ${f.stderr()}`);
    expect(result.targets.map((t) => t.spec.id)).toEqual(['cart']);
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });

  it('is not a git to fall back to: with no git in an absolute PATH entry `run --changed` escalates to every spec and says why on stderr', async () => {
    const dir = await plantedProject();
    const f = fakeIo(dir);
    const control = await prepareRun({ changed: true, base: 'main' }, f.io);
    if (typeof control === 'number') throw new Error(`expected something to execute, got exit ${control}: ${f.stderr()}`);
    // control: with the real git on PATH only the edited cart spec is affected
    expect(control.targets.map((t) => t.spec.id)).toEqual(['cart']);

    vi.stubEnv('PATH', '.');
    const g = fakeIo(dir);
    const result = await prepareRun({ changed: true, base: 'main' }, g.io);
    if (typeof result === 'number') throw new Error(`expected something to execute, got exit ${result}: ${g.stderr()}`);
    expect(result.targets.map((t) => t.spec.id)).toEqual(['cart', 'index']);
    expect(g.stderr()).toContain('impact: escalation git-error');
    expect(g.stderr()).toContain('no git program found in an absolute entry of PATH');
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });

  it('is never run by `routes`, which lists the files the real git lists: the ignored route is not one', async () => {
    const dir = await plantedProject();
    vi.stubEnv('PATH', `.${delimiter}${realGitDir()}`);
    const f = fakeIo(dir);

    expect(await runCli(['routes', '--json'], f.io)).toBe(0);
    expect((JSON.parse(f.stdout()) as { routes: Array<{ route: string }> }).routes.map((r) => r.route)).toEqual(['/', '/cart']);
    expect(existsSync(join(dir, 'ran'))).toBe(false);
  });
});

describe.skipIf(!POSIX)('a command named in the config of the repository', () => {
  it('is not run by `impact` (control: a plain `git diff HEAD` runs it)', async () => {
    const dir = await plantedProject();
    const side = await makeTempDir('sj-impact-git-side-');
    const marker = join(side, 'ran');
    writeFiles(side, { 'monitor.sh': `#!/bin/sh\ntouch "${marker}"\n` });
    chmodSync(join(side, 'monitor.sh'), 0o755);
    git(dir, 'config', 'core.fsmonitor', join(side, 'monitor.sh'));
    execFileSync('git', ['diff', 'HEAD'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    const f = fakeIo(dir);

    expect(await runImpact({ base: 'main', json: true }, f.io)).toBe(0);
    expect((JSON.parse(f.stdout()) as { affected: string[] }).affected).toEqual(['cart']);
    expect(existsSync(marker)).toBe(false);
  });

  it.each([
    [
      '`impact`',
      async (dir: string): Promise<string[]> => {
        const f = fakeIo(dir);
        expect(await runImpact({ base: 'main', json: true }, f.io)).toBe(0);
        return (JSON.parse(f.stdout()) as { affected: string[] }).affected;
      },
    ],
    [
      '`run --changed`',
      async (dir: string): Promise<string[]> => {
        const f = fakeIo(dir);
        const result = await prepareRun({ changed: true, base: 'main' }, f.io);
        if (typeof result === 'number') throw new Error(`expected something to execute, got exit ${result}: ${f.stderr()}`);
        return result.targets.map((t) => t.spec.id);
      },
    ],
  ])('is not run by %s when it is a filter (control: a plain `git diff HEAD` hashes the touched file through it)', async (_name, affected) => {
    const dir = await plantedProject();
    const side = await makeTempDir('sj-impact-git-filter-');
    const marker = join(side, 'ran');
    writeFiles(side, { 'clean.sh': `#!/bin/sh\ntouch "${marker}"\ncat\n` });
    chmodSync(join(side, 'clean.sh'), 0o755);
    // the attribute is in .git/info, so no change of the work tree is added to the diff; it covers app/page.tsx only, which gets a new
    // time stamp, so the cart edit beside it is still compared
    writeFiles(dir, { '.git/info/attributes': 'app/page.tsx filter=probe\n' });
    git(dir, 'config', 'filter.probe.clean', join(side, 'clean.sh'));
    touch(join(dir, 'app/page.tsx'));
    execFileSync('git', ['diff', 'HEAD'], { cwd: dir, stdio: 'ignore' });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    touch(join(dir, 'app/page.tsx'));

    expect(await affected(dir)).toEqual(['cart']);
    expect(existsSync(marker)).toBe(false);
  });
});

/** A new time stamp on a file, with the content unchanged. */
let stamp = 0;
function touch(file: string): void {
  stamp += 1;
  const time = new Date(1_900_000_000_000 + stamp * 60_000);
  utimesSync(file, time, time);
}

describe.skipIf(!POSIX)('a file that git-lfs covers, in a checkout like the one `actions/checkout` with `lfs: true` makes', () => {
  const FILTER_OFF = ['clean', 'smudge', 'process'].flatMap((key) => ['-c', `filter.lfs.${key}=`]);
  // each command words the warning for itself (R4-m3): `impact` has no --changed flag, so only `run --changed` names it
  const TEXT = '1 file uses git-lfs (filter=lfs) and was not compared; only a staged or committed edit of such a file is compared';
  const RUN_TEXT = `${TEXT}; run without --changed to test every spec`;

  /** The planted project with `assets/logo.bin` committed through a filter of the repository config, then given a new time stamp. */
  async function lfsProject(): Promise<string> {
    const dir = await plantedProject();
    // `git lfs install --local` writes the filter to the repository config; `tr` stands for git-lfs. `git` reads no global or system
    // config, so a git-lfs installed on the machine does not change what the controls see.
    git(dir, 'config', 'filter.lfs.clean', 'tr a-z A-Z');
    git(dir, 'config', 'filter.lfs.smudge', 'tr A-Z a-z');
    writeFiles(dir, { '.gitattributes': '*.bin filter=lfs\n', 'assets/logo.bin': 'logo\n' });
    git(dir, 'add', '.gitattributes', 'assets/logo.bin');
    git(dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'logo');
    // controls: plain git reads the touched file as unchanged, and with the filter off as changed, which alone would escalate
    touch(join(dir, 'assets/logo.bin'));
    expect(git(dir, '--no-optional-locks', 'diff', '--name-only', 'HEAD', '--', 'assets')).toBe('');
    expect(git(dir, '--no-optional-locks', ...FILTER_OFF, 'diff', '--name-only', 'HEAD', '--', 'assets')).toBe('assets/logo.bin\n');
    touch(join(dir, 'assets/logo.bin'));
    return dir;
  }

  it('`run --changed` leaves it out of the change set, runs what the real edit affects, and prints one warning line instead of escalating', async () => {
    const dir = await lfsProject();
    const f = fakeIo(dir);

    const result = await prepareRun({ changed: true, base: 'main' }, f.io);
    if (typeof result === 'number') throw new Error(`expected something to execute, got exit ${result}: ${f.stderr()}`);

    expect(result.targets.map((t) => t.spec.id)).toEqual(['cart']);
    expect(f.stderr()).not.toContain('impact: escalation');
    expect(f.stderr().split(`warning: ${RUN_TEXT}\n`).length - 1).toBe(1);
  });

  it('`impact --json` leaves it out of changedFiles and lists the warning', async () => {
    const dir = await lfsProject();
    const f = fakeIo(dir);

    expect(await runImpact({ base: 'main', json: true }, f.io)).toBe(0);
    const result = JSON.parse(f.stdout()) as { affected: string[]; escalated: boolean; changedFiles: Array<{ path: string }>; warnings: string[] };
    expect(result.affected).toEqual(['cart']);
    expect(result.escalated).toBe(false);
    expect(result.changedFiles.map((c) => c.path)).toEqual(['components/Cart.tsx']);
    expect(result.warnings).toEqual([TEXT]);
  });

  it('`impact` without --json lists the same text once among its warnings, and names no flag `impact` lacks', async () => {
    const dir = await lfsProject();
    const f = fakeIo(dir);

    expect(await runImpact({ base: 'main' }, f.io)).toBe(0);
    expect(f.stdout()).toContain('warnings: 1\n');
    expect(f.stdout().split(TEXT).length - 1).toBe(1);
    expect(f.stdout()).not.toContain('--changed');
  });
});
