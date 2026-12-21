// The variables of the caller's shell that change what git reads must not reach the git of a run (D346, D295 F4): each is dropped
// by `gitEnvFor`, and for each one that changes the answer of a plain git, `readRunGit` still gives the honest one.
import { execFileSync } from 'node:child_process';
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { gitEnvFor } from '@smokejumper/spec';
import type { GitRead } from '../src/provenance/git';
// the counts and flags are pinned here; the names of the files (v0.4) are pinned in provenance-git-files.test.ts
import { readRunGitCounts as readRunGit } from './read-git-counts';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';

scrubGitEnv();

let env: Record<string, string | undefined>;
beforeAll(async () => {
  const home = await realpath(await makeTempDir('sj-prov-env-home-'));
  env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home };
});

async function cleanRepo(files: Record<string, string> = {}): Promise<{ repo: string; head: string }> {
  const repo = await realpath(await makeTempDir('sj-prov-env-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFiles(repo, { 'tracked.txt': 'one\n', ...files });
  commitAll(repo, 'base');
  return { repo, head: git(repo, 'rev-parse', 'HEAD').trim() };
}

/** The standard output of a plain git (no guards) in `repo`, given the caller's variables; '' when it fails. */
function plainOut(repo: string, args: string[], vars: Record<string, string> = {}): string {
  try {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...env, ...vars } });
  } catch {
    return '';
  }
}

/** Every variable `gitEnvFor` drops: what `git rev-parse --local-env-vars` lists, the pathspec and protocol switches, and two more. */
const DROPPED = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CONFIG',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_KEY_0',
  'GIT_CONFIG_VALUE_0',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
  'GIT_ALLOW_PROTOCOL',
  'GIT_PROTOCOL_FROM_USER',
  'GIT_ATTR_SOURCE',
  'GIT_QUARANTINE_PATH',
  'GIT_SHALLOW_FILE',
  'GIT_REPLACE_REF_BASE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_GRAFT_FILE',
  'GIT_IMPLICIT_WORK_TREE',
];

const SET_BY_US = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };

describe('gitEnvFor', () => {
  it.each(DROPPED)('drops %s, in any case, and nothing else of the environment', (name) => {
    const caller = { PATH: '/usr/bin', HOME: '/home/example', [name]: 'x', [name.toLowerCase()]: 'y' };

    expect(gitEnvFor(caller, '/work')).toEqual({ PATH: '/usr/bin', HOME: '/home/example', ...SET_BY_US });
  });

  it('keeps GIT_CEILING_DIRECTORIES and GIT_DISCOVERY_ACROSS_FILESYSTEM (the caller asks git where to look), and sets its own three', () => {
    const caller = { GIT_CEILING_DIRECTORIES: '/a', GIT_DISCOVERY_ACROSS_FILESYSTEM: '1', GIT_NO_LAZY_FETCH: '0', GIT_OPTIONAL_LOCKS: '1' };

    expect(gitEnvFor(caller, '/work')).toEqual({ GIT_CEILING_DIRECTORIES: '/a', GIT_DISCOVERY_ACROSS_FILESYSTEM: '1', ...SET_BY_US });
  });
});

/** One variable that changes the answer of a plain git, and what a plain git says with it and without it. */
interface Case {
  repo: string;
  vars: Record<string, string>;
  /** the plain git whose output the variable changes */
  args: string[];
  /** true for the output a plain git gives WITH the variable (the wrong answer), false for the honest one */
  isWrong: (out: string) => boolean;
  expected: GitRead;
  ignore?: string[];
}

describe('a variable of the caller that changes what plain git says does not change what readRunGit says', () => {
  const scratch = async (): Promise<string> => realpath(await makeTempDir('sj-prov-env-scratch-'));
  const uncommitted = (head: string, changedFiles: number): GitRead => ({ git: { commit: head, branch: 'main', dirty: true, changedFiles } });

  /** A repository with one untracked file, and a file of ignore patterns that names it, for the config variables. */
  async function ignoredFile(): Promise<{ repo: string; head: string; patterns: string; config: string }> {
    const { repo, head } = await cleanRepo();
    writeFiles(repo, { 'new.txt': 'n\n' });
    const folder = await scratch();
    const patterns = join(folder, 'patterns');
    const config = join(folder, 'config');
    await writeFile(patterns, 'new.txt\n');
    await writeFile(config, `[core]\n\texcludesFile = ${patterns}\n`);
    return { repo, head, patterns, config };
  }
  const hidesNewFile = (out: string): boolean => !out.includes('new.txt');
  const status = ['status', '--porcelain=v1'];

  const cases: Array<[string, () => Promise<Case>]> = [
    [
      'GIT_LITERAL_PATHSPECS (the `:/` of the status becomes a file name)',
      async () => {
        const { repo, head } = await cleanRepo();
        writeFiles(repo, { 'new.txt': 'n\n' });
        return { repo, vars: { GIT_LITERAL_PATHSPECS: '1' }, args: [...status, '--', ':/'], isWrong: hidesNewFile, expected: uncommitted(head, 1) };
      },
    ],
    // GIT_ICASE_PATHSPECS has a row in the table above only: it changes what an exclude leaves out (`out` also leaves out `OUT`),
    // but a case-insensitive file system (the macOS default) gives the same answer without it, so no row here can be both a
    // control and portable
    [
      'GIT_INDEX_FILE (another index: every file reads as changed)',
      async () => {
        const { repo, head } = await cleanRepo();
        const index = join(await scratch(), 'no-index');
        return { repo, vars: { GIT_INDEX_FILE: index }, args: status, isWrong: (out) => out.includes('tracked.txt'), expected: { git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 } } };
      },
    ],
    [
      'GIT_WORK_TREE (the files of another folder)',
      async () => {
        const { repo, head } = await cleanRepo();
        const other = await cleanRepo({ 'tracked.txt': 'other\n' });
        return { repo, vars: { GIT_WORK_TREE: other.repo }, args: status, isWrong: (out) => out.includes('tracked.txt'), expected: { git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 } } };
      },
    ],
    [
      'GIT_OBJECT_DIRECTORY (an empty object store: the commit is gone)',
      async () => {
        const { repo, head } = await cleanRepo();
        const empty = await scratch();
        return {
          repo,
          vars: { GIT_OBJECT_DIRECTORY: empty },
          args: ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
          isWrong: (out) => out.trim() !== head,
          expected: { git: { commit: head, branch: 'main', dirty: false, changedFiles: 0 } },
        };
      },
    ],
    [
      'GIT_ALTERNATE_OBJECT_DIRECTORIES (the objects of this repository are elsewhere: only the caller finds the commit)',
      async () => {
        const { repo, head } = await cleanRepo();
        const moved = join(await scratch(), 'objects');
        await rename(join(repo, '.git', 'objects'), moved);
        await mkdir(join(repo, '.git', 'objects'));
        return {
          repo,
          vars: { GIT_ALTERNATE_OBJECT_DIRECTORIES: moved },
          args: ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
          isWrong: (out) => out.trim() === head,
          expected: { git: null, reason: 'no-commit' },
        };
      },
    ],
    [
      'GIT_CONFIG_COUNT with GIT_CONFIG_KEY_0 and GIT_CONFIG_VALUE_0 (core.excludesFile)',
      async () => {
        const f = await ignoredFile();
        return {
          repo: f.repo,
          vars: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.excludesFile', GIT_CONFIG_VALUE_0: f.patterns },
          args: status,
          isWrong: hidesNewFile,
          expected: uncommitted(f.head, 1),
        };
      },
    ],
    [
      'GIT_CONFIG_GLOBAL (core.excludesFile)',
      async () => {
        const f = await ignoredFile();
        return { repo: f.repo, vars: { GIT_CONFIG_GLOBAL: f.config }, args: status, isWrong: hidesNewFile, expected: uncommitted(f.head, 1) };
      },
    ],
    [
      'GIT_CONFIG_SYSTEM (core.excludesFile)',
      async () => {
        const f = await ignoredFile();
        return { repo: f.repo, vars: { GIT_CONFIG_SYSTEM: f.config }, args: status, isWrong: hidesNewFile, expected: uncommitted(f.head, 1) };
      },
    ],
    [
      'GIT_CONFIG_PARAMETERS (core.excludesfile)',
      async () => {
        const f = await ignoredFile();
        return {
          repo: f.repo,
          vars: { GIT_CONFIG_PARAMETERS: `'core.excludesfile=${f.patterns}'` },
          args: status,
          isWrong: hidesNewFile,
          expected: uncommitted(f.head, 1),
        };
      },
    ],
  ];

  it.each(cases)('%s', async (_name, arrange) => {
    const c = await arrange();

    // positive control: a plain git gives the wrong answer with the variable, and the honest one without it
    expect(c.isWrong(plainOut(c.repo, c.args, c.vars))).toBe(true);
    expect(c.isWrong(plainOut(c.repo, c.args))).toBe(false);

    expect(await readRunGit(c.repo, { env: { ...env, ...c.vars }, ignore: c.ignore })).toEqual(c.expected);
  });
});
