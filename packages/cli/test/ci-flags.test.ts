// `run --ci` (D610): the `ci` block of the config decides which specs run, which checks and whether a model is called, and a
// flag on the command line wins over it. Read here from what `run` would execute, before any browser starts.
import { defaultChecks } from '@smokejumper/checks';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { prepareRun, register, type RunOptions } from '../src/commands/run';
import type { ExecuteArgs } from '../src/commands/shared';
import { fakeIo, programWith, type FakeIo } from './fake-io';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';
import { configYaml } from './helpers';

scrubGitEnv();

const ALL_CHECKS = defaultChecks.map((c) => c.id);
const NO_BASE = 'warning: ci: no base to compare with (give --base <ref>, or set GITHUB_BASE_REF), so every spec runs\n';

/**
 * Specs a and b, each with its own source file. `main` holds them, `origin/main` points at it, and a branch then changes the
 * source of a, so the diff from main affects a alone.
 */
async function project(settings: Record<string, unknown> = {}): Promise<string> {
  const cwd = await makeTempDir('sj-ci-');
  const spec = (id: string) => `---\nroute: /${id}\npurpose: Show ${id}.\nstatus: approved\nsources:\n  - src/${id}.txt\n---\n`;
  writeFiles(cwd, {
    'smokejumper.config.yaml': configYaml({ baseURL: 'http://localhost:3000', ...settings }),
    'smokejumper/specs/a.md': spec('a'),
    'smokejumper/specs/b.md': spec('b'),
    'src/a.txt': 'a1\n',
    'src/b.txt': 'b1\n',
  });
  git(cwd, 'init', '-q', '-b', 'main');
  commitAll(cwd, 'base');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(cwd, 'checkout', '-q', '-b', 'feature');
  writeFiles(cwd, { 'src/a.txt': 'a2\n' });
  commitAll(cwd, 'change');
  return cwd;
}

async function prepared(options: RunOptions, settings: Record<string, unknown> = {}, env: Record<string, string> = {}): Promise<{ args: ExecuteArgs; f: FakeIo }> {
  const f = fakeIo(await project(settings), env);
  const args = await prepareRun(options, f.io);
  if (typeof args === 'number') throw new Error(`prepareRun exited ${args}: ${f.stderr()}`);
  return { args, f };
}

async function refused(options: RunOptions, settings: Record<string, unknown> = {}): Promise<string> {
  const f = fakeIo(await project(settings));
  expect(await prepareRun(options, f.io)).toBe(2);
  return f.stderr();
}

const ran = (args: ExecuteArgs): string[] => args.targets.map((t) => t.spec.id);
const enabled = (args: ExecuteArgs): string[] => ALL_CHECKS.filter((id) => args.config.checks[id as keyof typeof args.config.checks].enabled !== false);
const CI_BASE = { GITHUB_BASE_REF: 'main' };

describe('run without --ci', () => {
  it('reads nothing of the ci block', async () => {
    const { args, f } = await prepared({}, { ci: { checks: ['console'], scope: 'changed', ai: 'on' } }, CI_BASE);
    expect(ran(args)).toEqual(['a', 'b']);
    expect(enabled(args)).toEqual(ALL_CHECKS);
    expect(args.ci).toBeUndefined();
    expect(args.opts.model).toBeUndefined();
    expect(f.stderr()).toBe('');
  });

  it.each([[{ scope: 'all' }], [{ checks: 'console' }], [{ ai: 'on' }]])('refuses %j', async (options) => {
    expect(await refused(options)).toBe('error: --checks, --scope and --ai only apply together with --ci\n');
  });
});

describe('run --ci: scope', () => {
  it('runs the specs the diff from the base branch of the pull request affects', async () => {
    const { args } = await prepared({ ci: true }, {}, CI_BASE);
    expect(ran(args)).toEqual(['a']);
    expect(args.changed?.base).toBe('origin/main');
  });

  it('takes --base over the base branch of the pull request', async () => {
    const { args } = await prepared({ ci: true, base: 'HEAD' }, {}, CI_BASE);
    expect(ran(args)).toEqual([]);
    expect(args.changed?.base).toBe('HEAD');
  });

  it('runs every spec, and says so, when there is nothing to compare with', async () => {
    const { args, f } = await prepared({ ci: true });
    expect(ran(args)).toEqual(['a', 'b']);
    expect(args.changed).toBeUndefined();
    expect(f.stderr()).toBe(NO_BASE);
  });

  it('still refuses --changed with nothing to compare with', async () => {
    expect(await refused({ ci: true, changed: true })).toContain('error: --changed needs --base <ref>');
  });

  it.each([
    ['ci.scope: all', { ci: true }, { ci: { scope: 'all' } }],
    ['--scope all over ci.scope: changed', { ci: true, scope: 'all' }, { ci: { scope: 'changed' } }],
  ])('runs every spec with %s', async (_name, options, settings) => {
    const { args, f } = await prepared(options, settings, CI_BASE);
    expect(ran(args)).toEqual(['a', 'b']);
    expect(args.changed).toBeUndefined();
    expect(f.stderr()).toBe('');
  });

  it('says that a given --base is not used when the scope is all', async () => {
    const { args, f } = await prepared({ ci: true, base: 'origin/main', head: 'HEAD' }, { ci: { scope: 'all' } });
    expect(ran(args)).toEqual(['a', 'b']);
    expect(f.stderr()).toBe('ci: scope is all, so --base and --head are not used\n');
  });

  it.each([
    ['--changed', { ci: true, changed: true }],
    ['--scope changed', { ci: true, scope: 'changed' }],
  ])('runs only the affected specs with %s over ci.scope: all', async (_name, options) => {
    const { args } = await prepared(options, { ci: { scope: 'all' } }, CI_BASE);
    expect(ran(args)).toEqual(['a']);
  });
});

describe('run --ci: checks', () => {
  it.each([
    ['all of them by default', {}, {}, ALL_CHECKS],
    ['those ci.checks lists', {}, { ci: { checks: ['overflow', 'console'] } }, ['overflow', 'console']],
    ['never one that checks.<id>.enabled switches off', {}, { ci: { checks: ['overflow', 'console'] }, checks: { console: { enabled: false } } }, ['overflow']],
    ['--checks over ci.checks', { checks: 'vitals,console' }, { ci: { checks: ['overflow'] } }, ['console', 'vitals']],
    ['--checks all over ci.checks', { checks: 'all' }, { ci: { checks: ['overflow'] } }, ALL_CHECKS],
  ])('runs %s', async (_name, options, settings, expected) => {
    const { args } = await prepared({ ci: true, ...options }, settings, CI_BASE);
    expect(enabled(args)).toEqual(expected);
  });

  it.each([['perfs'], ['console,'], ['']])('refuses --checks "%s", listing the ids', async (checks) => {
    expect(await refused({ ci: true, checks })).toContain(`--checks "${checks}" is not all or a list of check ids joined by commas. Accepted ids: overflow, duplicate-requests, console,`);
  });
});

describe('run --ci: AI', () => {
  const KEY = { SMOKEJUMPER_API_KEY: 'k' };

  it.each([
    ['off by default, even with a key', {}, {}, KEY, 'off', false],
    ['on with a key', {}, { ci: { ai: 'on' } }, KEY, 'on', undefined],
    ['on with a local model that needs no key', {}, { ci: { ai: 'on' }, model: { baseURL: 'http://127.0.0.1:1/v1' } }, {}, 'on', undefined],
    ['asked for without a key', {}, { ci: { ai: 'on' } }, {}, 'no-key', undefined],
    ['off with --no-model over ci.ai: on', { model: false }, { ci: { ai: 'on' } }, KEY, 'off', false],
    ['off with --ai off over ci.ai: on', { ai: 'off' }, { ci: { ai: 'on' } }, KEY, 'off', false],
    ['on with --ai on over ci.ai: off', { ai: 'on' }, {}, KEY, 'on', undefined],
  ])('is %s', async (_name, options, settings, env, state, model) => {
    const { args } = await prepared({ ci: true, ...options }, settings, env as Record<string, string>);
    expect(args.ci).toEqual({ ai: state });
    expect(args.opts.model).toBe(model);
  });

  it('refuses --ai on beside --no-model', async () => {
    expect(await refused({ ci: true, ai: 'on', model: false })).toBe('error: --ai on and --no-model do not go together\n');
  });
});

describe('run --ci: values that are refused', () => {
  it.each([
    [{ scope: 'diff' }, 'error: --scope "diff" is not accepted. Accepted: changed, all\n'],
    [{ ai: 'yes' }, 'error: --ai "yes" is not accepted. Accepted: off, on\n'],
    [{ scope: 'all', changed: true }, 'error: --scope all and --changed do not go together\n'],
  ])('%j', async (options, message) => {
    expect(await refused({ ci: true, ...options })).toBe(message);
  });
});

describe('the run command', () => {
  it('takes --ci with --scope, --checks and --ai', async () => {
    const f = fakeIo(await project());
    // a value that is refused stops before any browser, and proves that the option reached `run`
    await programWith(register, f.io).run(['run', '--ci', '--scope', 'diff', '--checks', 'console', '--ai', 'off']);
    expect(f.stderr()).toContain('--scope "diff" is not accepted');
  });
});
