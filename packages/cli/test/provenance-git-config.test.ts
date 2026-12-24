// What a run records of its git working tree (D346): the commit, the branch, and how many files are not committed. Real
// git in temp folders; a repository whose config names commands must not get one of them run.

import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { chmod, mkdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { devNull } from 'node:os';
import { delimiter, join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { GIT_GUARDS, GIT_PROTOCOLS, gitEnvFor } from '@smokejumper/spec';
import { type GitRead } from '../src/provenance/git';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';
// the counts and flags are pinned here; the names of the files (v0.4) are pinned in provenance-git-files.test.ts
import { readRunGitCounts as readRunGit } from './read-git-counts';
import { tracked, cleanRepo, plainGit, script, realGit, binWith } from './provenance-git-shared';

scrubGitEnv();

/** The environment every case gives, so the developer's own git config is not read (`gitEnvFor` removes GIT_CONFIG_GLOBAL). */
let env: Record<string, string | undefined>;

beforeAll(async () => {
  const home = await realpath(await makeTempDir('sj-prov-home-'));
  env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home };
});

describe('a repository whose config names commands', () => {
  let tick = 0;
  interface Trap {
    repo: string;
    head: string;
    marker: string;
    /** a script that makes the marker file */
    touch: string;
    /** a clean/smudge filter that makes the marker file and passes its input through */
    filter: string;
  }

  async function trapRepo(): Promise<Trap> {
    const { repo, head } = await cleanRepo();
    const marker = join(await realpath(await makeTempDir('sj-prov-marker-')), 'ran');
    return { repo, head, marker, touch: await script(`touch "${marker}"`), filter: await script(`touch "${marker}"\ncat`) };
  }

  const nextStamp = (): Date => {
    tick += 1;
    return new Date(1_900_000_000_000 + tick * 60_000);
  };

  /**
   * A tracked file with other content of the SAME length and a time stamp git has not seen: git runs a clean filter only
   * when it must hash the file again.
   */
  async function rearm(repo: string): Promise<void> {
    await writeFile(tracked(repo), 'two\n');
    const stamp = nextStamp();
    await utimes(tracked(repo), stamp, stamp);
  }

  /**
   * A new time stamp on a tracked file whose content is unchanged, and one untracked file (the change the read counts). A plain
   * `git status` finds the entry stale, looks, finds the same content and must write the refreshed index: that write fires
   * post-index-change, whatever second of the clock it is (a file with other content is left alone by git, and writes the index
   * only when its stamp falls in the second of the index file: a dependency on the clock).
   */
  async function restamp(repo: string): Promise<void> {
    writeFiles(repo, { 'extra.txt': 'e\n' });
    const stamp = nextStamp();
    await utimes(tracked(repo), stamp, stamp);
  }

  // A filter row counts the untracked .gitattributes and tracked.txt, which `* filter=...` covers and which reads modified in the work
  // tree: with every filter off git hashes it raw, and a filter not named lfs is compared that way, so a planted filter only widens
  // the count (the owner's ruling of 2026-12-20, D346 (6)).
  it.each([
    ['core.fsmonitor', { changedFiles: 1 }, rearm, async (t: Trap) => void git(t.repo, 'config', 'core.fsmonitor', t.touch)],
    [
      'core.hooksPath with a post-index-change hook',
      { changedFiles: 1 },
      restamp,
      async (t: Trap) => {
        const hooks = await realpath(await makeTempDir('sj-prov-hooks-'));
        await writeFile(join(hooks, 'post-index-change'), `#!/bin/sh\ntouch "${t.marker}"\n`);
        await chmod(join(hooks, 'post-index-change'), 0o755);
        git(t.repo, 'config', 'core.hooksPath', hooks);
      },
    ],
    [
      'filter.evil.clean, with `* filter=evil` in .gitattributes and a modified file',
      { changedFiles: 2 },
      rearm,
      async (t: Trap) => {
        writeFiles(t.repo, { '.gitattributes': '* filter=evil\n' });
        git(t.repo, 'config', 'filter.evil.clean', t.filter);
      },
    ],
    [
      'filter.evil.process (a long-running filter) with the same attribute',
      { changedFiles: 2 },
      rearm,
      async (t: Trap) => {
        writeFiles(t.repo, { '.gitattributes': '* filter=evil\n' });
        git(t.repo, 'config', 'filter.evil.process', t.touch);
      },
    ],
    [
      'the clean filter with filter.evil.required = true',
      { changedFiles: 2 },
      rearm,
      async (t: Trap) => {
        writeFiles(t.repo, { '.gitattributes': '* filter=evil\n' });
        git(t.repo, 'config', 'filter.evil.clean', t.filter);
        git(t.repo, 'config', 'filter.evil.smudge', t.filter);
        git(t.repo, 'config', 'filter.evil.required', 'true');
      },
    ],
    [
      'a clean filter whose name holds a double quote and a backslash: [filter "a\\"b\\\\c"]',
      { changedFiles: 2 },
      rearm,
      async (t: Trap) => {
        writeFiles(t.repo, { '.gitattributes': '* filter=a"b\\c\n' });
        appendFileSync(join(t.repo, '.git', 'config'), `[filter "a\\"b\\\\c"]\n\tclean = ${t.filter}\n`);
      },
    ],
  ])('%s is not run by readRunGit', async (_name, counts, rearmWith, arm) => {
    const t = await trapRepo();
    await arm(t);
    await rearmWith(t.repo);
    // positive control: plain `git status` runs the trap
    plainGit(t.repo, ['status']);
    expect(existsSync(t.marker)).toBe(true);
    await rm(t.marker);
    await rearmWith(t.repo);

    const read = await readRunGit(t.repo, { env });

    expect(existsSync(t.marker)).toBe(false);
    expect(read).toEqual({ git: { commit: t.head, branch: 'main', dirty: true, ...counts } });
  });

  describe('a post-index-change hook, each guard against it on its own', () => {
    // the hook fires when status writes the index; `--no-optional-locks` with GIT_OPTIONAL_LOCKS=0 stop the write and
    // `core.hooksPath` stops the hook, so each alone is enough, and a row that only runs readRunGit proves neither
    const HOOKS_PATH = `core.hooksPath=${devNull}`;
    /** GIT_GUARDS without the named guards (a `-c` flag goes with its value). */
    const guardsWithout = (...dropped: string[]): string[] =>
      GIT_GUARDS.filter((arg, i) => !dropped.includes(arg) && !(arg === '-c' && dropped.includes(GIT_GUARDS[i + 1] ?? '')));

    it.each([
      ['neither guard (the control: the hook runs)', [HOOKS_PATH, '--no-optional-locks'], false, true],
      ['core.hooksPath alone', ['--no-optional-locks'], false, false],
      ['the index-write guard alone', [HOOKS_PATH], true, false],
    ])('%s', async (_name, dropped, keepsLockEnv, expectedMarker) => {
      const t = await trapRepo();
      const hooks = await realpath(await makeTempDir('sj-prov-hooks-'));
      await writeFile(join(hooks, 'post-index-change'), `#!/bin/sh\ntouch "${t.marker}"\n`);
      await chmod(join(hooks, 'post-index-change'), 0o755);
      git(t.repo, 'config', 'core.hooksPath', hooks);
      await restamp(t.repo);
      const guarded = gitEnvFor(env, t.repo);
      if (!keepsLockEnv) delete guarded.GIT_OPTIONAL_LOCKS;

      try {
        execFileSync('git', [...guardsWithout(...dropped), 'status'], { cwd: t.repo, stdio: 'ignore', env: guarded });
      } catch {
        // the exit code is not what this looks at
      }

      expect(existsSync(t.marker)).toBe(expectedMarker);
    });
  });

  it('a filter whose name cannot be passed with -c keeps the commit, runs no status and gives reason error', async () => {
    const t = await trapRepo();
    writeFiles(t.repo, { '.gitattributes': '* filter=a=b\n' });
    appendFileSync(join(t.repo, '.git', 'config'), `[filter "a=b"]\n\tclean = ${t.filter}\n`);
    await rearm(t.repo);
    // positive control: plain `git status` runs this filter
    plainGit(t.repo, ['status']);
    expect(existsSync(t.marker)).toBe(true);
    await rm(t.marker);
    await rearm(t.repo);

    const read = await readRunGit(t.repo, { env });

    expect(existsSync(t.marker)).toBe(false);
    expect(read).toEqual({ git: { commit: t.head, branch: 'main', dirty: null, changedFiles: null }, reason: 'error' });
  });

  /**
   * origin: a bare repository with one commit and uploadpack.allowFilter. `partialClone(name)`: a clone with no checkout and no
   * trees (the commit is there, its tree is not) whose config names a command for the transport; the command makes `marker`.
   * A clone of its own for each call: a fetch that the first one makes would leave the tree in the second.
   */
  async function partialCloneFixture(): Promise<{ head: string; marker: string; partialClone: (name: string) => string }> {
    const source = await cleanRepo();
    const parent = await realpath(await makeTempDir('sj-prov-clone-'));
    const origin = join(parent, 'origin.git');
    git(parent, 'clone', '-q', '--bare', source.repo, origin);
    git(origin, 'config', 'uploadpack.allowFilter', 'true');
    const marker = join(parent, 'ran');
    const uploadpack = await script(`touch "${marker}"\nexec git upload-pack "$@"`);
    const partialClone = (name: string): string => {
      const clone = join(parent, name);
      git(parent, 'clone', '-q', '--no-checkout', '--filter=tree:0', `file://${origin}`, clone);
      git(clone, 'config', 'remote.origin.uploadpack', uploadpack);
      git(clone, 'config', 'protocol.file.allow', 'always');
      return clone;
    };
    return { head: source.head, marker, partialClone };
  }

  it('a partial clone does not fetch: no transport command of the repository runs', async () => {
    const { head, marker, partialClone } = await partialCloneFixture();

    // positive control: plain `git status` fetches the missing tree and runs the command
    plainGit(partialClone('control'), ['status']);
    expect(existsSync(marker)).toBe(true);
    await rm(marker);

    const read = await readRunGit(partialClone('repo'), { env });

    expect(existsSync(marker)).toBe(false);
    expect(read).toMatchObject({ git: { commit: head, dirty: null }, reason: 'error' });
  });

  // GIT_NO_LAZY_FETCH exists from git 2.45.1: this git stands for an older one, which ignores it, so only the `protocol` guards
  // stand between the repository's transport command and `status`
  it.skipIf(process.platform === 'win32').each([
    ['with nothing in the environment of the caller', {}, ['status'], {}],
    [
      'with GIT_ALLOW_PROTOCOL=file in the environment of the caller (it overrides every protocol guard of git)',
      { GIT_ALLOW_PROTOCOL: 'file' },
      [...GIT_GUARDS, 'status'],
      { GIT_ALLOW_PROTOCOL: 'file' },
    ],
  ])('on a git that ignores GIT_NO_LAZY_FETCH, a partial clone does not fetch %s', async (_name, caller, controlArgs, controlEnv) => {
    const { head, marker, partialClone } = await partialCloneFixture();
    const old = await binWith(`unset GIT_NO_LAZY_FETCH\nexec "${realGit()}" "$@"`);

    // positive control: git with its guards (none, for the first row) and the same caller fetches the missing tree and runs the command
    plainGit(partialClone('control'), controlArgs, { ...process.env, ...controlEnv });
    expect(existsSync(marker)).toBe(true);
    await rm(marker);

    // the folder of the old git comes first, and the rest of PATH stays: the transport command of the repository needs `touch`
    const read = await readRunGit(partialClone('repo'), { env: { ...env, PATH: `${old}${delimiter}${process.env.PATH}`, ...caller } });

    expect(existsSync(marker)).toBe(false);
    expect(read).toMatchObject({ git: { commit: head, dirty: null }, reason: 'error' });
  });

  /**
   * A loopback server that records each connection and closes it at once. `connections()` waits until a connection of its
   * own has been accepted: the kernel hands them over in order, so every connection made before this call has been seen.
   */
  async function listener(): Promise<{ port: number; connections: () => Promise<number>; close: () => void }> {
    const seen: number[] = [];
    const sentinels = new Set<number>();
    const server = createServer((socket) => {
      if (socket.remotePort !== undefined) seen.push(socket.remotePort);
      socket.on('error', () => undefined);
      socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const connections = async (): Promise<number> => {
      const sentinel = createConnection({ port, host: '127.0.0.1' });
      sentinel.on('error', () => undefined);
      await new Promise<void>((resolve) => sentinel.once('connect', resolve));
      const own = sentinel.localPort as number;
      sentinels.add(own);
      while (!seen.includes(own)) await new Promise((resolve) => setImmediate(resolve));
      sentinel.destroy();
      return seen.filter((remotePort) => !sentinels.has(remotePort)).length;
    };
    return { port, connections, close: () => server.close() };
  }

  /** Runs git (async: the listener is served by this process) and lets it fail. */
  async function gitAsync(repo: string, args: string[], withEnv: NodeJS.ProcessEnv): Promise<void> {
    await new Promise<void>((resolve) => {
      execFile('git', args, { cwd: repo, env: { ...withEnv, GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: '0' }, timeout: 30_000 }, () => resolve());
    });
  }

  // `protocol.allow=never` loses to the repository's own `protocol.<name>.allow`, so every helper git ships is named; the ones
  // with a network transport are seen here as a connection to a port the test owns (the helper `fd` takes no host)
  it.skipIf(process.platform === 'win32').each([['ftp'], ['ftps']])(
    'on a git that ignores GIT_NO_LAZY_FETCH, a partial clone whose config allows %s does not open a connection',
    async (protocol) => {
      const { head, partialClone } = await partialCloneFixture();
      const server = await listener();
      try {
        const old = await binWith(`unset GIT_NO_LAZY_FETCH\nexec "${realGit()}" "$@"`);
        const oldPath = `${old}${delimiter}${process.env.PATH}`;
        const armed = (name: string): string => {
          const clone = partialClone(name);
          git(clone, 'config', 'remote.origin.url', `${protocol}://127.0.0.1:${server.port}/repo.git`);
          git(clone, 'config', `protocol.${protocol}.allow`, 'always');
          return clone;
        };

        // positive control: git with no guard, in the same partial clone, connects to fetch the missing tree
        await gitAsync(armed('control'), ['status'], { ...process.env, PATH: oldPath });
        expect(await server.connections()).toBeGreaterThan(0);
        const before = await server.connections();

        const read = await readRunGit(armed('repo'), { env: { ...env, PATH: oldPath } });

        expect(await server.connections()).toBe(before);
        expect(read).toMatchObject({ git: { commit: head, dirty: null }, reason: 'error' });
      } finally {
        server.close();
      }
    },
  );

  it('names every transport helper git ships, so each repository value of protocol.<name>.allow is overridden', () => {
    expect(GIT_PROTOCOLS).toEqual(expect.arrayContaining(['file', 'ext', 'ssh', 'git', 'http', 'https', 'ftp', 'ftps', 'fd']));
    for (const protocol of GIT_PROTOCOLS) expect(GIT_GUARDS).toContain(`protocol.${protocol}.allow=never`);
  });
});

describe.skipIf(process.platform === 'win32')('a filter of any config', () => {
  // `tr` stands for git-lfs: the clean filter turns the file into what the repository stores, so an unedited file whose time stamp
  // changed hashes to the stored blob only through the filter. Every filter is switched off, so git hashes such a file raw. The
  // owner's ruling of 2026-12-20 (D346 (6)): a file whose filter is named `lfs` is not counted, and `notCompared` says how many
  // there are; a file of any other filter counts, so a filter a repository plants can only make the count larger. The bare name `tr`
  // is looked up on PATH, as `git-lfs` is. A control reads no system config (`GIT_CONFIG_NOSYSTEM`) and a global config of its own,
  // so a git-lfs installed on the machine (whose `filter.lfs.process` would win over `clean`) does not change what it sees.
  const driver = (name: string): string => `[filter "${name}"]\n\tclean = tr a-z A-Z\n\tsmudge = tr A-Z a-z\n`;
  const filterOff = (name: string): string[] => ['clean', 'smudge', 'process'].flatMap((key) => ['-c', `filter.${name}.${key}=`]);
  let stamp = 0;

  /** A new time stamp on a file, with the content unchanged. */
  /** A time stamp long before any commit of these tests: a file given it differs in stat from its index entry and is never racily clean. */
  const OLD_TIME = new Date(1_000_000_000_000);

  async function touch(file: string): Promise<void> {
    stamp += 1;
    const time = new Date(1_900_000_000_000 + stamp * 60_000);
    await utimes(file, time, time);
  }

  /** The environment of a git that reads the global config of `home`, and nothing else the developer has. */
  function homeEnv(home: string, path = process.env.PATH): NodeJS.ProcessEnv {
    const withHome: NodeJS.ProcessEnv = { ...process.env, PATH: path, HOME: home, XDG_CONFIG_HOME: join(home, 'xdg'), GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
    delete withHome.GIT_CONFIG_GLOBAL;
    return withHome;
  }

  /** A plain git under `withEnv` (no guards); '' when it fails, whose exit code is not what a control looks at. */
  function gitUnder(withEnv: NodeJS.ProcessEnv, cwd: string, ...args: string[]): string {
    try {
      return execFileSync('git', args, { cwd, env: withEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return '';
    }
  }

  /**
   * A repository committed with the filter `name` (`lfs` unless given) in the global config, or in the repository's own config when
   * `local` is set: `a.bin` goes through the filter; `extra` is what else is committed (a planted program of a hostile clone is
   * committed too). `readEnv` is what `readRunGit` is given.
   */
  async function filteredRepo(
    extra: Record<string, string> = {},
    local = false,
    name = 'lfs',
  ): Promise<{ home: string; repo: string; head: string; readEnv: Record<string, string | undefined> }> {
    const home = await realpath(await makeTempDir('sj-prov-filter-home-'));
    await writeFile(join(home, '.gitconfig'), local ? '' : driver(name));
    const repo = await realpath(await makeTempDir('sj-prov-filter-'));
    gitUnder(homeEnv(home), repo, 'init', '-q', '-b', 'main');
    if (local) {
      git(repo, 'config', `filter.${name}.clean`, 'tr a-z A-Z');
      git(repo, 'config', `filter.${name}.smudge`, 'tr A-Z a-z');
    }
    writeFiles(repo, { '.gitattributes': `*.bin filter=${name}\n`, 'a.bin': 'hello\n', ...extra });
    for (const rel of Object.keys(extra)) if (rel.endsWith('tr')) await chmod(join(repo, rel), 0o755);
    gitUnder(homeEnv(home), repo, 'add', '-A');
    gitUnder(homeEnv(home), repo, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'base');
    return { home, repo, head: gitUnder(homeEnv(home), repo, 'rev-parse', 'HEAD').trim(), readEnv: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, 'xdg') } };
  }

  // the count is part of `git`, so it reaches report.json (R4-B3)
  const notCompared = (head: string, count: number): GitRead => ({ git: { commit: head, branch: 'main', dirty: null, changedFiles: null, notCompared: count }, reason: 'filters' });

  /** A program named `tr` that leaves `marker` and then runs the real one. */
  const plantedTr = (marker: string): string => `#!/bin/sh\ntouch "${marker}"\nexec /usr/bin/tr "$@"\n`;

  it.each([
    ['`.`', 'tr', (_repo: string) => '.'],
    ['a relative entry `bin`', 'bin/tr', (_repo: string) => 'bin'],
    ['the absolute entry node_modules/.bin of the project (npx, pnpm exec)', 'node_modules/.bin/tr', (repo: string) => join(repo, 'node_modules', '.bin')],
  ])(
    'a global filter named by a bare program name never runs a program the project plants on the PATH entry %s (controls: plain git runs it; under the PATH gitEnvFor gives, plain git with the filter on does not)',
    async (_name, plantAt, entryOf) => {
      const marker = join(await realpath(await makeTempDir('sj-prov-planted-')), 'ran');
      const { home, repo, head, readEnv } = await filteredRepo({ [plantAt]: plantedTr(marker) }, false, 'upper');
      const path = `${entryOf(repo)}${delimiter}${process.env.PATH ?? ''}`;
      await touch(join(repo, 'a.bin'));
      gitUnder(homeEnv(home, path), repo, '--no-optional-locks', 'status', '--porcelain');
      expect(existsSync(marker)).toBe(true);
      await rm(marker);
      await touch(join(repo, 'a.bin'));
      // this call throws rather than read as '' when git does not start, so the control cannot pass on a git that never ran
      const guarded = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain'], { cwd: repo, env: gitEnvFor(homeEnv(home, path), repo), encoding: 'utf8' });
      expect(guarded).toBe('');
      expect(existsSync(marker)).toBe(false);
      await touch(join(repo, 'a.bin'));

      // `upper` is not lfs: the touched file, hashed raw, counts
      expect(await readRunGit(repo, { env: { ...readEnv, PATH: path } })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 1 } });
      expect(existsSync(marker)).toBe(false);
    },
  );

  it('a global git-lfs filter is never started, so an lfs.extension command of the repository config never runs (control: plain git starts both)', async () => {
    // a stand-in for git-lfs (the real one is not installed here): its clean runs what lfs.extension.probe.clean of the config names,
    // as git-lfs runs its extensions, and leaves a marker of its own. It lives outside the project, as an installed git-lfs does.
    const side = await realpath(await makeTempDir('sj-prov-lfs-'));
    const lfsRan = join(side, 'lfs-ran');
    const extensionRan = join(side, 'extension-ran');
    await mkdir(join(side, 'bin'));
    await writeFile(join(side, 'bin', 'git-lfs'), `#!/bin/sh\ntouch "${lfsRan}"\next=$(git config --get lfs.extension.probe.clean)\nif [ -n "$ext" ]; then sh -c "$ext"; fi\nexec tr a-z A-Z\n`);
    await chmod(join(side, 'bin', 'git-lfs'), 0o755);
    const path = `${join(side, 'bin')}${delimiter}${process.env.PATH ?? ''}`;
    const home = await realpath(await makeTempDir('sj-prov-lfs-home-'));
    await writeFile(join(home, '.gitconfig'), '[filter "sjlfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\trequired = true\n');
    const repo = await realpath(await makeTempDir('sj-prov-lfs-repo-'));
    gitUnder(homeEnv(home, path), repo, 'init', '-q', '-b', 'main');
    writeFiles(repo, { '.gitattributes': '*.bin filter=sjlfs\n', 'a.bin': 'hello\n' });
    gitUnder(homeEnv(home, path), repo, 'add', '-A');
    gitUnder(homeEnv(home, path), repo, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'base');
    const head = gitUnder(homeEnv(home, path), repo, 'rev-parse', 'HEAD').trim();
    git(repo, 'config', 'lfs.extension.probe.clean', `touch "${extensionRan}"`);
    git(repo, 'config', 'lfs.extension.probe.priority', '0');
    await rm(lfsRan, { force: true });
    await touch(join(repo, 'a.bin'));
    gitUnder(homeEnv(home, path), repo, '--no-optional-locks', 'status', '--porcelain');
    expect([existsSync(lfsRan), existsSync(extensionRan)]).toEqual([true, true]);
    await rm(lfsRan);
    await rm(extensionRan);
    await touch(join(repo, 'a.bin'));

    // the stand-in's driver is not named lfs (an installed git-lfs would define that name): the touched file counts
    expect(await readRunGit(repo, { env: { PATH: path, HOME: home, XDG_CONFIG_HOME: join(home, 'xdg') } })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 1 } });
    expect([existsSync(lfsRan), existsSync(extensionRan)]).toEqual([false, false]);
  });

  it('lfs only: a fresh checkout whose filter named lfs is in the repository config (the local scope `git lfs install --local` writes) reads dirty null with reason filters (controls: plain git reads it clean, and with the filter off changed)', async () => {
    const { home, repo, head, readEnv } = await filteredRepo({}, true);
    await touch(join(repo, 'a.bin'));
    expect(gitUnder(homeEnv(home), repo, '--no-optional-locks', 'status', '--porcelain')).toBe('');
    expect(gitUnder(homeEnv(home), repo, '--no-optional-locks', ...filterOff('lfs'), 'status', '--porcelain')).toBe(' M a.bin\n');

    expect(await readRunGit(repo, { env: readEnv })).toEqual(notCompared(head, 1));
  });

  it('another filter: the same fresh checkout with a filter not named lfs reads dirty, with the file counted (controls as above)', async () => {
    const { home, repo, head, readEnv } = await filteredRepo({}, true, 'upper');
    await touch(join(repo, 'a.bin'));
    expect(gitUnder(homeEnv(home), repo, '--no-optional-locks', 'status', '--porcelain')).toBe('');
    expect(gitUnder(homeEnv(home), repo, '--no-optional-locks', ...filterOff('upper'), 'status', '--porcelain')).toBe(' M a.bin\n');

    expect(await readRunGit(repo, { env: readEnv })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 1 } });
  });

  it('mixed: an lfs file is not counted and is said not compared, and a file of another filter and a plain edit beside it count', async () => {
    const { repo, head, readEnv } = await filteredRepo({ 'b.txt': 'one\n', 'c.dat': 'other\n', '.gitattributes': '*.bin filter=lfs\n*.dat filter=other\n' });
    writeFiles(repo, { 'a.bin': 'edited, and longer\n', 'b.txt': 'edited, and longer\n', 'c.dat': 'edited, and longer\n' });

    expect(await readRunGit(repo, { env: readEnv })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 2, notCompared: 1 } });
  });

  it('control: the same edits with no .gitattributes all count, and nothing is said not compared', async () => {
    const { repo, head } = await cleanRepo({ 'a.bin': 'hello\n', 'b.txt': 'one\n', 'c.dat': 'other\n' });
    writeFiles(repo, { 'a.bin': 'edited, and longer\n', 'b.txt': 'edited, and longer\n', 'c.dat': 'edited, and longer\n' });

    expect(await readRunGit(repo, { env })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 3 } });
  });

  it('a hostile `* filter=x` committed by the repository, with its driver in the repository config, runs nothing and hides no edit: both edits count (control: plain git runs the driver)', async () => {
    const { repo, head } = await cleanRepo({ '.gitattributes': '* filter=x\n', 'a.txt': 'one\n' });
    const marker = join(await realpath(await makeTempDir('sj-prov-hostile-')), 'ran');
    git(repo, 'config', 'filter.x.clean', await script(`touch "${marker}"\ncat`));
    // the same length, so only a hash tells the edit; a new time stamp makes git hash it
    writeFiles(repo, { 'a.txt': 'eno\n', 'tracked.txt': 'eno\n' });
    await touch(join(repo, 'a.txt'));
    await touch(tracked(repo));
    plainGit(repo, ['status']);
    expect(existsSync(marker)).toBe(true);
    await rm(marker);

    expect(await readRunGit(repo, { env })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 2 } });
    expect(existsSync(marker)).toBe(false);
  });

  it('a planted `* filter=lfs` with no driver still leaves a real work-tree edit uncounted, and says so (the residual of the ruling, D346 (6))', async () => {
    const { repo, head } = await cleanRepo({ '.gitattributes': '* filter=lfs\n' });
    writeFiles(repo, { 'tracked.txt': 'edited, and longer\n' });

    expect(await readRunGit(repo, { env })).toEqual(notCompared(head, 1));
  });

  it('a real edit beside two lfs files reads dirty with only the edit counted, and says two were not compared', async () => {
    const { repo, head, readEnv } = await filteredRepo({ 'b.txt': 'one\n', 'c.bin': 'world\n' });
    // the same length and a time stamp git has not seen: `status` hashes the file only then (a file of another size is changed at sight)
    writeFiles(repo, { 'b.txt': 'two\n' });
    await touch(join(repo, 'b.txt'));
    await touch(join(repo, 'a.bin'));
    await touch(join(repo, 'c.bin'));

    expect(await readRunGit(repo, { env: readEnv })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 1, notCompared: 2 } });
  });

  it('a staged change of a filtered file and an untracked filtered file are counted: neither needs a filter to compare', async () => {
    const { home, repo, head, readEnv } = await filteredRepo();
    writeFiles(repo, { 'a.bin': 'jello\n', 'new.bin': 'new\n' });
    gitUnder(homeEnv(home), repo, 'add', 'a.bin');
    await touch(join(repo, 'a.bin'));

    expect(await readRunGit(repo, { env: readEnv })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 2 } });
  });

  it('a filtered file in an ignored path that reads modified is not counted either: both it and the one outside are not compared', async () => {
    const { repo, head, readEnv } = await filteredRepo({ '.smokejumper/cache/a.bin': 'cached\n' });
    // both get a new time stamp: a file written in the second of the commit is read again by git anyway (racily clean)
    await touch(join(repo, '.smokejumper/cache/a.bin'));
    await touch(join(repo, 'a.bin'));

    expect(await readRunGit(repo, { env: readEnv, ignore: ['.smokejumper/cache'] })).toEqual(notCompared(head, 2));
  });

  it('a link the filter pattern matches, given another target, is counted: git applies no filter to a link', async () => {
    const { home, repo, readEnv } = await filteredRepo();
    await symlink('a.bin', join(repo, 'l.bin'));
    gitUnder(homeEnv(home), repo, 'add', 'l.bin');
    gitUnder(homeEnv(home), repo, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'link');
    const head = gitUnder(homeEnv(home), repo, 'rev-parse', 'HEAD').trim();
    await rm(join(repo, 'l.bin'));
    await symlink('elsewhere.bin', join(repo, 'l.bin'));
    // an old time stamp: a.bin never reads racily clean, git sees a new stat and hashes it raw, so it reads modified (the filter is
    // off) and, as an lfs file, is not compared, every time; the link is the one counted change
    await utimes(join(repo, 'a.bin'), OLD_TIME, OLD_TIME);

    expect(await readRunGit(repo, { env: readEnv })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 1, notCompared: 1 } });
  });

  it('a submodule the filter pattern matches, checked out at another commit and not staged, is counted: git applies no filter to it', async () => {
    const source = await realpath(await makeTempDir('sj-prov-sub-src-'));
    git(source, 'init', '-q', '-b', 'main');
    writeFiles(source, { 'f.txt': 'one\n' });
    commitAll(source, 'sub');
    const { home, repo, readEnv } = await filteredRepo();
    writeFiles(repo, { '.gitattributes': '* filter=lfs\n' });
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'sub.bin');
    // `submodule add` staged .gitmodules with no filter. A new time stamp makes `add -A` hash it again, now through the filter: without
    // it git does that only when the index is as young as the file, so a slow computer keeps the unfiltered one, which never reads modified
    await touch(join(repo, '.gitmodules'));
    gitUnder(homeEnv(home), repo, 'add', '-A');
    gitUnder(homeEnv(home), repo, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'add the submodule');
    const head = gitUnder(homeEnv(home), repo, 'rev-parse', 'HEAD').trim();
    writeFiles(repo, { 'sub.bin/g.txt': 'two\n' });
    commitAll(join(repo, 'sub.bin'), 'next');
    // as above: with `* filter=lfs` every file committed through the filter (a.bin, .gitattributes, .gitmodules) reads modified once
    // it is given an old time stamp, and as an lfs file is not compared, every time; the submodule is the one counted change
    for (const file of ['a.bin', '.gitattributes', '.gitmodules']) await utimes(join(repo, file), OLD_TIME, OLD_TIME);

    expect(await readRunGit(repo, { env: readEnv })).toEqual({ git: { commit: head, branch: 'main', dirty: true, changedFiles: 1, notCompared: 3 } });
  });

  it('reads from a subfolder: the paths status gives are compared at the top of the work tree', async () => {
    const { repo, head, readEnv } = await filteredRepo({ 'sub/keep.txt': 'k\n' });
    await touch(join(repo, 'a.bin'));

    expect(await readRunGit(join(repo, 'sub'), { env: readEnv })).toEqual(notCompared(head, 1));
  });
});
