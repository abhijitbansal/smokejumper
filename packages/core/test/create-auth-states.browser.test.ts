import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveConfig, ConfigError } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { assertSignInEnv, createAuthStates, InfraError, missingSignInEnv } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

describe('createAuthStates', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({ routes: { '/login': respond.cookie('session', 'from-setup', respond.html('<!doctype html><title>l</title><h1>Login</h1>')) } });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  it('runs a .ts setup script when the state file is missing, then reuses the file', async () => {
    const root = await makeTempDir('sj-auth-');
    await mkdir(join(root, 'smokejumper'), { recursive: true });
    await writeFile(
      join(root, 'smokejumper', 'auth.setup.ts'),
      `export default async ({ page, baseURL }: { page: { goto(u: string): Promise<unknown> }; baseURL: string }) => { await page.goto(baseURL + '/login'); };\n`,
    );
    const config = resolveConfig(
      { baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } } },
      root,
      null,
    );
    const states = createAuthStates(config, { browser, baseURL: server.url });
    const path = await states.storageStatePath('user');
    expect(path).toBe(join(root, '.auth', 'user.json'));
    expect(JSON.parse(await readFile(path, 'utf8')).cookies[0]).toMatchObject({ name: 'session', value: 'from-setup' });
    expect(await readdir(join(root, '.auth'))).toEqual(['user.json']);
    server.requests.length = 0;
    expect(await states.storageStatePath('user')).toBe(path);
    expect(server.requests).toEqual([]);
  });

  const SETUP_VISITS_LOGIN = `export default async ({ page, baseURL }: { page: { goto(u: string): Promise<unknown> }; baseURL: string }) => { await page.goto(baseURL + '/login'); };\n`;
  /** A state file written ahead of the run (by hand, or by an earlier run), with the cookie shape Playwright reads. */
  const saveState = async (root: string, mode: number): Promise<string> => {
    await mkdir(join(root, '.auth'), { recursive: true });
    const path = join(root, '.auth', 'user.json');
    await writeFile(path, JSON.stringify({ cookies: [{ name: 'session', value: 'old', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
    await chmod(path, mode);
    return path;
  };

  it('storage state files are written 0600, also when setup runs again', async () => {
    const root = await makeTempDir('sj-auth-');
    await mkdir(join(root, 'smokejumper'), { recursive: true });
    await writeFile(join(root, 'smokejumper', 'auth.setup.ts'), SETUP_VISITS_LOGIN);
    const config = resolveConfig(
      { baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } } },
      root,
      null,
    );
    // the state is created by the setup script: written 0600 from the start
    const created = createAuthStates(config, { browser, baseURL: server.url });
    const path = await created.storageStatePath('user');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    // the refresh rewrites a state that was on disk when the run began
    const states = createAuthStates(config, { browser, baseURL: server.url });
    await states.storageStatePath('user');
    await chmod(path, 0o644);
    expect(await states.refresh('user')).toBe(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(join(root, '.auth'))).toEqual(['user.json']);
  });

  // F12: a state file written before D141, or by hand, kept whatever mode it had; it holds session cookies.
  it('a state file that already exists with a wider mode is tightened to 0600 when it is used', async () => {
    const root = await makeTempDir('sj-auth-');
    const path = await saveState(root, 0o644);
    expect((await stat(path)).mode & 0o777).toBe(0o644); // the setup of this test: really wider
    const config = resolveConfig({ baseURL: server.url, auth: { user: { storageState: '.auth/user.json' } } }, root, null);
    const states = createAuthStates(config, { browser, baseURL: server.url });
    expect(await states.storageStatePath('user')).toBe(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path, 'utf8')).cookies[0]).toMatchObject({ name: 'session', value: 'old' }); // content untouched
  });

  it('refresh runs the setup again only once per name, and gives no path when there is no setup script', async () => {
    const root = await makeTempDir('sj-auth-');
    await mkdir(join(root, 'smokejumper'), { recursive: true });
    await writeFile(join(root, 'smokejumper', 'auth.setup.ts'), SETUP_VISITS_LOGIN);
    const config = resolveConfig(
      {
        baseURL: server.url,
        auth: {
          user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' },
          manual: { storageState: '.auth/manual.json' },
        },
      },
      root,
      null,
    );
    await saveState(root, 0o600); // on disk when the run begins, so a refresh is worth running
    const states = createAuthStates(config, { browser, baseURL: server.url });
    await states.storageStatePath('user');
    server.requests.length = 0;
    const [a, b] = await Promise.all([states.refresh('user'), states.refresh('user')]);
    expect(a).toBe(join(root, '.auth', 'user.json'));
    expect(b).toBe(a);
    expect(await states.refresh('user')).toBe(a);
    expect(server.requests.filter((q) => q.url === '/login')).toHaveLength(1);
    expect(await states.refresh('manual')).toBeNull();
  });

  // F26: a state created by the setup script at the start of the run is as fresh as a sign-in gets; a page that still
  // lands on the login page would run the same script a second time, and a real identity provider sees two sign-ins.
  it('does not run the setup a second time in one run when it just created the state; a state found on disk is refreshed once', async () => {
    const root = await makeTempDir('sj-auth-');
    await mkdir(join(root, 'smokejumper'), { recursive: true });
    await writeFile(join(root, 'smokejumper', 'auth.setup.ts'), SETUP_VISITS_LOGIN);
    const config = resolveConfig(
      { baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } } },
      root,
      null,
    );
    const logins = () => server.requests.filter((q) => q.url === '/login').length;
    server.requests.length = 0;
    const created = createAuthStates(config, { browser, baseURL: server.url });
    const path = await created.storageStatePath('user'); // the file is missing: setup runs
    expect(logins()).toBe(1);
    expect(await created.refresh('user')).toBeNull();
    expect(logins()).toBe(1); // no second sign-in
    // positive control: a state that was already on disk gets its one refresh
    const onDisk = createAuthStates(config, { browser, baseURL: server.url });
    expect(await onDisk.storageStatePath('user')).toBe(path);
    expect(logins()).toBe(1);
    expect(await onDisk.refresh('user')).toBe(path);
    expect(logins()).toBe(2);
  });

  // 2.3 #4: with the state file present the setup script was not looked at until a page reached the login page.
  it('a setup script that does not exist is a ConfigError when the state file exists, before any page runs', async () => {
    const root = await makeTempDir('sj-auth-');
    await saveState(root, 0o600);
    const config = resolveConfig(
      { baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/missing.setup.ts' } } },
      root,
      null,
    );
    const states = createAuthStates(config, { browser, baseURL: server.url });
    const error = await states.storageStatePath('user').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe('auth state "user": setup script smokejumper/missing.setup.ts not found');
  });

  it('a missing state file with no setup script names the command that makes one', async () => {
    const root = await makeTempDir('sj-auth-');
    const config = resolveConfig({ baseURL: server.url, auth: { manual: { storageState: '.auth/manual.json' } } }, root, null);
    const error = await createAuthStates(config, { browser, baseURL: server.url })
      .storageStatePath('manual')
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toBe(
      'auth state "manual": .auth/manual.json does not exist and no setup script is configured. Run smokejumper auth from-chrome manual to save one, or add a setup script',
    );
  });

  it('hasSetup says whether an entry names a script', async () => {
    const root = await makeTempDir('sj-auth-');
    const config = resolveConfig(
      {
        baseURL: server.url,
        auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' }, manual: { storageState: '.auth/manual.json' } },
      },
      root,
      null,
    );
    const states = createAuthStates(config, { browser, baseURL: server.url });
    expect([states.hasSetup?.('user'), states.hasSetup?.('manual')]).toEqual([true, false]);
    expect(() => states.hasSetup?.('admin')).toThrow(ConfigError);
    expect(() => states.hasSetup?.('admin')).toThrow(/unknown auth state "admin"/);
  });

  it('throws ConfigError for an unknown name (listing the keys) and for a missing file without setup', async () => {
    const root = await makeTempDir('sj-auth-');
    const config = resolveConfig({ baseURL: server.url, auth: { user: { storageState: '.auth/user.json' } } }, root, null);
    const states = createAuthStates(config, { browser, baseURL: server.url });
    await expect(states.storageStatePath('admin')).rejects.toThrow(/accepted names.*user/);
    await expect(states.storageStatePath('admin')).rejects.toBeInstanceOf(ConfigError);
    await expect(states.storageStatePath('user')).rejects.toThrow(/no setup script/);
  });

  describe('the variables of a sign-in script (auth.<name>.env)', () => {
    const NAMES = ['USER_EMAIL', 'USER_PW'];
    /** A project whose script leaves a file behind, so that a test sees whether it ran. */
    const project = async (body = '') => {
      const root = await makeTempDir('sj-auth-');
      const ran = join(root, 'ran');
      await writeFile(join(root, 'setup.mjs'), `import { writeFileSync } from 'node:fs';\nexport default async ({ page, baseURL }) => { writeFileSync(${JSON.stringify(ran)}, ''); ${body} };\n`);
      const config = resolveConfig({ baseURL: server.url, auth: { user: { storageState: '.auth/user.json', setup: 'setup.mjs', env: NAMES }, byHand: { storageState: '.auth/hand.json' } } }, root, null);
      return { root, config, ran, states: (env: Record<string, string | undefined>) => createAuthStates(config, { browser, baseURL: server.url, env }) };
    };
    const SET = { USER_EMAIL: 'ci@example.test', USER_PW: 'long-password-1' };

    it('does not run the script when one is missing, and names the sign-in and the variable', async () => {
      const { states, ran } = await project();

      const error = await states({ ...SET, USER_PW: undefined }).storageStatePath('user').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConfigError);
      expect((error as Error).message).toBe('sign-in "user" needs USER_PW, which is not set');
      expect(existsSync(ran)).toBe(false);
    });

    it('runs the script when all are set (control)', async () => {
      const { states, ran } = await project();

      await states(SET).storageStatePath('user');

      expect(existsSync(ran)).toBe(true);
    });

    it('does not end the run for an expired state whose variable is missing: the error is none of the config', async () => {
      const { root, states, ran } = await project();
      await saveState(root, 0o600);

      const error = await states({}).refresh('user').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(ConfigError);
      expect((error as Error).message).toBe('sign-in "user" needs USER_EMAIL and USER_PW, which are not set');
      expect(existsSync(ran)).toBe(false);
    });

    it.each([
      ['unset', {}, NAMES],
      // GitHub gives a secret that does not exist as an empty text
      ['empty', { USER_EMAIL: 'ci@example.test', USER_PW: '' }, ['USER_PW']],
      ['set', SET, []],
    ])('counts a variable that is %s', async (_what, env, missing) => {
      expect(missingSignInEnv((await project()).config, 'user', env)).toEqual(missing);
    });

    it('needs none when the state file is there, and none for a sign-in that names none', async () => {
      const { root, config } = await project();
      expect(missingSignInEnv(config, 'byHand', {})).toEqual([]);
      await saveState(root, 0o600);
      expect(missingSignInEnv(config, 'user', {})).toEqual([]);
    });

    it('says in a job on GitHub what to add to the workflow and which command makes the secret', async () => {
      const { config } = await project();
      const act = () => assertSignInEnv(config, ['byHand', 'user'], { ...SET, USER_PW: '', GITHUB_ACTIONS: 'true' });

      expect(act).toThrow(ConfigError);
      expect(act).toThrow(
        'sign-in "user" needs USER_PW, which is not set. Give it to the step of the Action under env (USER_PW: ${{ secrets.USER_PW }}) and create the secret with: gh secret set USER_PW',
      );
    });

    it('accepts sign-ins that have what they need', async () => {
      const { config } = await project();
      expect(() => assertSignInEnv(config, ['byHand', 'user'], SET)).not.toThrow();
    });

    it.each([
      ['a page of the app', "await page.goto(baseURL + '/login?next=secret');", '; the browser was at /login'],
      ['no page yet', '', ''],
    ])('says which script failed, why, and where the browser was: %s', async (_what, before, at) => {
      const { states } = await project(`${before} throw new Error('no field "Email"\\nCall log: long');`);

      const error = await states(SET).storageStatePath('user').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InfraError);
      expect((error as Error).message).toBe(`sign-in "user" failed in setup.mjs: no field "Email"${at}`);
    });

    it.each([
      ['throws while it is loaded', "throw new Error('no account');\nexport default async () => {};", 'no account'],
      // an address in an error of Playwright: a sign-in puts codes in its query
      ['names an address', "export default async () => { throw new Error('net::ERR_ABORTED at http://x.test/cb?state=abc123&code=9#frag while loading'); };", 'net::ERR_ABORTED at http://x.test/cb while loading'],
      ['begins its error with an empty line', "export default async () => { throw new Error('\\n  no field'); };", 'no field'],
    ])('names the script and the reason when it %s', async (_what, script, reason) => {
      const { root, states } = await project();
      await writeFile(join(root, 'setup.mjs'), script);

      const error = await states(SET).storageStatePath('user').catch((e: unknown) => e);

      expect(error).toBeInstanceOf(InfraError);
      expect((error as Error).message).toBe(`sign-in "user" failed in setup.mjs: ${reason}`);
    });
  });
});
