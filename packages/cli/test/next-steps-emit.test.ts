// What a hint reads of the machine (`contextOf`) and the cheap exits before it reads (`hintsFor`), with real folders: a config, a git
// repository, a launcher. The rules themselves are tested on a plain context in next-steps-rules.test.ts.
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { contextOf, hintsFor } from '../src/next-steps/emit';
import type { Io } from '../src/io';
import type { Given } from '../src/next-steps/types';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';
import { outcomeOf } from './next-steps-scenarios';

const GIVEN: Given = { flags: [], json: false, quiet: false };
const CONFIG = configYaml({ baseURL: 'http://localhost:3000' });

/** A folder with `files` and the given empty folders */
async function folder(files: Record<string, string> = {}, dirs: string[] = []): Promise<string> {
  const dir = await makeTempDir('sj-emit-');
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  for (const d of dirs) await mkdir(join(dir, d), { recursive: true });
  return dir;
}

describe('contextOf: whether a config is there', () => {
  it('finds the config of the working directory without being told', async () => {
    const dir = await folder({ 'smokejumper.config.yaml': CONFIG });

    const ctx = await contextOf(fakeIo(dir).io, outcomeOf('runs', {}, { hasConfig: false }), GIVEN);

    expect(ctx.hasConfig).toBe(true);
  });

  it('finds the config of a folder above, up to the folder that holds .git, as the commands do (control: a folder with none says false)', async () => {
    const dir = await folder({ 'smokejumper.config.yaml': CONFIG }, ['app/sub', '.git']);
    const bare = await folder();

    const below = await contextOf(fakeIo(join(dir, 'app', 'sub')).io, outcomeOf('runs', {}, { hasConfig: null }), GIVEN);
    const none = await contextOf(fakeIo(bare).io, outcomeOf('runs', {}, { hasConfig: null }), GIVEN);

    expect(below.hasConfig).toBe(true);
    expect(none.hasConfig).toBe(false);
  });

  it('looks in the folder --cwd names, not the working directory', async () => {
    const parent = await folder({}, ['with', 'without']);
    await writeFile(join(parent, 'with', 'smokejumper.config.yaml'), CONFIG);

    const withIt = await contextOf(fakeIo(parent).io, outcomeOf('runs', {}, { hasConfig: null }), { ...GIVEN, cwd: 'with' });
    const withoutIt = await contextOf(fakeIo(parent).io, outcomeOf('runs', {}, { hasConfig: null }), { ...GIVEN, cwd: 'without' });

    expect([withIt.hasConfig, withoutIt.hasConfig]).toEqual([true, false]);
  });

  it('trusts the command that loaded a config: --config names a file a walk could not find', async () => {
    const dir = await folder();

    const loaded = await contextOf(fakeIo(dir).io, outcomeOf('runs', {}, { hasConfig: true }), { ...GIVEN, config: 'elsewhere/x.yaml' });
    const notLoaded = await contextOf(fakeIo(dir).io, outcomeOf('runs', {}, { hasConfig: false }), { ...GIVEN, config: 'elsewhere/x.yaml' });

    expect([loaded.hasConfig, notLoaded.hasConfig]).toEqual([true, false]);
  });
});

describe('contextOf: a lookup that a rule stopped (R5)', () => {
  /** A project with `.git`, a config at its root (when `config`), and an app folder; a user id that is not the owner stops the walk. */
  async function stoppedProject(config: boolean): Promise<string> {
    const dir = await folder(config ? { 'smokejumper.config.yaml': CONFIG } : {}, ['app', '.git']);
    await chmod(dir, 0o755);
    await chmod(join(dir, 'app'), 0o755);
    return join(dir, 'app');
  }
  const stoppedIo = (cwd: string): Io => {
    const io = fakeIo(cwd).io;
    io.uid = (process.getuid?.() ?? 0) + 1;
    return io;
  };

  it('says that a config is there but not used, so no hint advises init', async () => {
    const ctx = await contextOf(stoppedIo(await stoppedProject(true)), outcomeOf('skills', {}, { hasConfig: false }), GIVEN);

    expect([ctx.hasConfig, ctx.configStopped]).toEqual([false, true]);
  });

  it('says nothing of a stop where no config stands above (control)', async () => {
    const ctx = await contextOf(stoppedIo(await stoppedProject(false)), outcomeOf('skills', {}, { hasConfig: false }), GIVEN);

    expect([ctx.hasConfig, ctx.configStopped]).toEqual([false, false]);
  });
});

describe('contextOf: a --config that is a file is a config (H3)', () => {
  it('counts a given --config that exists, against --cwd as the commands read it, and not one that is missing or a folder', async () => {
    const dir = await folder({ 'app/mine.yaml': CONFIG }, ['app/a-folder.yaml']);
    const asked = async (given: Partial<Given>) => (await contextOf(fakeIo(dir).io, outcomeOf('skills', { sub: 'install' }, { hasConfig: null, sub: 'install' }), { ...GIVEN, ...given })).hasConfig;

    expect(await asked({ config: 'app/mine.yaml' })).toBe(true);
    expect(await asked({ config: 'mine.yaml', cwd: 'app' })).toBe(true);
    expect(await asked({ config: 'nope.yaml' })).toBe(false);
    expect(await asked({ config: 'app/a-folder.yaml' })).toBe(false);
  });
});

describe('contextOf: git, the terminal, CI and the launcher', () => {
  it('sees a repository in the folder or above it (control: none for a folder outside any)', async () => {
    const repo = await folder({}, ['.git', 'packages/app']);
    const outside = await folder();

    const inside = await contextOf(fakeIo(join(repo, 'packages', 'app')).io, outcomeOf('runs'), GIVEN);
    const none = await contextOf(fakeIo(outside).io, outcomeOf('runs'), GIVEN);

    expect([inside.hasGit, none.hasGit]).toEqual([true, false]);
  });

  it('says terminal only when stderr is one', async () => {
    const dir = await folder();
    const tty = fakeIo(dir);
    tty.io.stderrIsTTY = true;

    expect((await contextOf(tty.io, outcomeOf('runs'), GIVEN)).terminal).toBe(true);
    expect((await contextOf(fakeIo(dir).io, outcomeOf('runs'), GIVEN)).terminal).toBe(false);
  });

  it.each([
    ['true', true],
    ['1', true],
    ['', false],
    ['0', false],
    ['false', false],
  ])('reads CI=%j as ci %s', async (ci, expected) => {
    const ctx = await contextOf(fakeIo(await folder(), { CI: ci }).io, outcomeOf('runs'), GIVEN);

    expect(ctx.ci).toBe(expected);
  });

  it('takes npx smokejumper under npx or pnpm exec (a user agent is set), and carries what the person typed', async () => {
    const dir = await folder();
    const given: Given = { flags: [{ flag: '--cwd', value: 'app' }], json: false, quiet: false, cwd: 'app', config: 'c.yaml' };

    const ctx = await contextOf(fakeIo(dir, { npm_config_user_agent: 'npm/11.5.1 node/v24.7.0 darwin arm64' }).io, outcomeOf('runs'), given);

    expect(ctx).toMatchObject({ prefix: 'npx smokejumper', cwd: 'app', config: 'c.yaml', json: false, quiet: false, given: given.flags });
  });

  it('takes npx smokejumper when it cannot tell how the tool was started (no entry file, no user agent)', async () => {
    const ctx = await contextOf(fakeIo(await folder()).io, outcomeOf('runs'), GIVEN);

    expect(ctx.prefix).toBe('npx smokejumper');
  });
});

describe('hintsFor', () => {
  /** an io that fails the test the moment the working directory is read: a cheap exit must not look at the machine */
  function ioThatMustNotLook(env: Record<string, string | undefined>): Io {
    const fake = fakeIo('/never-read', { CI: '', ...env });
    return new Proxy(fake.io, {
      get(target, key, receiver) {
        if (key === 'cwd') throw new Error('read the working directory');
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
  }

  it.each([
    ['CI', { CI: 'true' }, { ...GIVEN }, 0],
    ['--json', {}, { ...GIVEN, json: true }, 0],
    ['--quiet', {}, { ...GIVEN, quiet: true }, 0],
    ['a usage error', {}, { ...GIVEN }, 2],
  ])('is empty with %s, without reading the machine', async (_label, env, given, code) => {
    const io = ioThatMustNotLook(env);

    expect(await hintsFor(io, outcomeOf('history', { runs: 3 }, { code }), given)).toEqual([]);
  });

  it('gives the hints of the outcome in a folder where they work (control: the same call with CI is empty above)', async () => {
    const dir = await folder({ 'smokejumper.config.yaml': CONFIG });

    const hints = await hintsFor(fakeIo(dir, { CI: '' }).io, outcomeOf('history', { runs: 3 }), GIVEN);

    expect(hints.map((h) => h.command)).toEqual(['npx smokejumper history --route <route>', 'npx smokejumper compare']);
  });

  it('is empty, and does not throw, when the machine cannot be read: advice never costs the command its result', async () => {
    const io = ioThatMustNotLook({});

    expect(await hintsFor(io, outcomeOf('history', { runs: 3 }), GIVEN)).toEqual([]);
  });
});
