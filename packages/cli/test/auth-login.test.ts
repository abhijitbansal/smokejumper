// `auth login` without a window: when one can be opened, when it counts as closed, and what each failure prints.
// The sign-in itself, in a real browser, is in auth-login.browser.test.ts.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import {
  canOpenWindow,
  LOGIN_TIMEOUT_MS,
  NO_DISPLAY,
  NO_WINDOW,
  untilClosed,
  WINDOW_OPENED,
  WS_REFUSAL,
} from '../src/auth/window';
import { DEBUG_REFUSAL, NODE_DEBUG_REFUSAL, runAuthLogin, type AuthDeps } from '../src/commands/auth';
import { fakeIo, type FakeIo } from './fake-io';
import { hangingCheck } from './hanging-check';
import { configYaml } from './helpers';

const ORIGIN = 'http://127.0.0.1:1';
const MARKER = 'SJ-MARKER-7f3a9c';
/** How long a poll waits for a state of a fake: vitest's default of 1 s is too short for a loaded CI runner. */
const EVENT_WAIT_MS = 10_000;
const OLD = '{"old":true}';
const SIGNED_IN = {
  cookies: [
    { name: 'sid', value: 'v1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' as const },
  ],
  origins: [],
};

async function project(baseURL = `${ORIGIN}/login`): Promise<string> {
  const cwd = await makeTempDir('sj-auth-');
  await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL, auth: { user: { storageState: '.auth/user.json' } } }));
  return cwd;
}

async function withOldState(cwd: string): Promise<string> {
  const file = join(cwd, '.auth', 'user.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, OLD);
  return file;
}

const onADisplay = (cwd: string, env: Record<string, string | undefined> = {}): FakeIo => {
  // a person's display: no CI, which the window of `auth login` refuses (fakeIo sets CI like a GitHub runner)
  const f = fakeIo(cwd, { CI: '', ...env });
  f.io.platform = 'darwin';
  return f;
};

/** A window whose person has already closed it, with a stage that fails when `failAt` names it. */
function fakeWindow(failAt?: 'newContext' | 'newPage' | 'goto' | 'storageState') {
  const log = { opened: 0, closed: 0 };
  const failIf = (stage: typeof failAt): void => {
    if (failAt === stage) throw new Error(`Protocol error cookie=${MARKER}`);
  };
  const context = {
    pages: () => [],
    on: () => {},
    newPage: async () => {
      failIf('newPage');
      return {
        goto: async () => failIf('goto'),
        context: () => context,
      };
    },
    storageState: async () => {
      failIf('storageState');
      return SIGNED_IN;
    },
    close: async () => {},
  };
  const browser = {
    newContext: async () => {
      failIf('newContext');
      return context;
    },
    close: async () => {
      log.closed += 1;
    },
  } as unknown as Browser;
  const openWindow = async (): Promise<Browser> => {
    log.opened += 1;
    return browser;
  };
  return { log, openWindow };
}

const noBrowser = async (): Promise<Browser> => {
  throw new Error('no browser in a unit test');
};

const login = (f: FakeIo, deps: AuthDeps, name = 'user'): Promise<number> =>
  // no app to ask by hand in a unit test: the redirect chain is asked in auth-verify.browser.test.ts (F4)
  runAuthLogin(name, {}, f.io, { launch: noBrowser, refuseBeforeLoad: async () => undefined, ...deps });

afterEach(() => {
  vi.useRealTimers();
});

describe('canOpenWindow', () => {
  it.each([
    ['linux', {}, false],
    ['linux', { DISPLAY: ':0' }, true],
    ['linux', { WAYLAND_DISPLAY: 'wayland-0' }, true],
    ['linux', { DISPLAY: '' }, false],
    ['darwin', {}, true],
    ['win32', {}, true],
    ['darwin', { CI: 'true' }, false],
    ['linux', { DISPLAY: ':0', CI: '1' }, false],
    ['darwin', { CI: '' }, true],
    ['darwin', { CI: '0' }, true],
    ['darwin', { CI: 'false' }, true],
  ] as const)('canOpenWindow on %s with %j is %j', (platform, env, expected) => {
    expect(canOpenWindow({ platform, env })).toBe(expected);
  });
});

describe('untilClosed', () => {
  /** A context whose pages the test opens and closes by calling the listeners the code put on them. */
  function fakeContext(count: number) {
    const open: Array<{ close(): void; on(event: string, listener: () => void): void }> = [];
    let onPage: (page: (typeof open)[number]) => void = () => {};
    const add = () => {
      let onClose = (): void => {};
      const page = {
        on: (_event: string, listener: () => void) => {
          onClose = listener;
        },
        close: () => {
          open.splice(open.indexOf(page), 1);
          onClose();
        },
      };
      open.push(page);
      return page;
    };
    const pages = Array.from({ length: count }, add);
    const context = {
      pages: () => [...open],
      on: (_event: string, listener: typeof onPage) => {
        onPage = listener;
      },
    };
    return {
      page: { context: () => context } as unknown as Pick<Page, 'context'>,
      pages,
      openAnother: () => {
        const page = add();
        onPage(page);
        return page;
      },
    };
  }

  function watch(page: Pick<Page, 'context'>): { done: Promise<void>; settled: () => boolean } {
    let settled = false;
    const done = untilClosed(page).then(() => {
      settled = true;
    });
    return { done, settled: () => settled };
  }

  it('resolves when the last page of the context closes, and not before', async () => {
    const window = fakeContext(2);
    const { done, settled } = watch(window.page);

    window.pages[0]!.close();
    await Promise.resolve();
    expect(settled()).toBe(false);
    window.pages[1]!.close();

    await done;
    expect(settled()).toBe(true);
  });

  it('resolves at once when the window closed before it was watched', async () => {
    await expect(untilClosed(fakeContext(0).page)).resolves.toBeUndefined();
  });

  it('watches a page that opens later', async () => {
    const window = fakeContext(1);
    const { done, settled } = watch(window.page);

    const later = window.openAnother();
    window.pages[0]!.close();
    await Promise.resolve();
    expect(settled()).toBe(false);
    later.close();

    await done;
    expect(settled()).toBe(true);
  });

  it('rejects at the limit and not before', async () => {
    vi.useFakeTimers();
    let failure: Error | undefined;
    const done = untilClosed(fakeContext(1).page).catch((e: Error) => {
      failure = e;
    });

    await vi.advanceTimersByTimeAsync(LOGIN_TIMEOUT_MS - 1);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    await done;
    expect(LOGIN_TIMEOUT_MS).toBe(900_000);
    expect(failure?.message).toBe('the window was not closed within 15 minutes; nothing saved');
  });
});

describe('runAuthLogin refuses before a window opens', () => {
  it.each([
    ['with SMOKEJUMPER_BROWSER_WS set', 'darwin', { SMOKEJUMPER_BROWSER_WS: 'ws://127.0.0.1:1/x' }, WS_REFUSAL],
    ['with no display', 'linux', {}, NO_DISPLAY],
    ['in CI', 'darwin', { CI: 'true' }, NO_DISPLAY],
    ['with DEBUG set', 'darwin', { DEBUG: 'pw:protocol' }, DEBUG_REFUSAL],
    ['with DEBUG_FILE set', 'darwin', { DEBUG_FILE: '/tmp/x' }, DEBUG_REFUSAL],
    ['with PWDEBUG set', 'darwin', { PWDEBUG: '1' }, DEBUG_REFUSAL],
    ['with NODE_DEBUG set', 'darwin', { NODE_DEBUG: 'stream' }, NODE_DEBUG_REFUSAL],
  ] as const)('%s it exits 2 and opens nothing', async (_when, platform, env, sentence) => {
    const window = fakeWindow();
    const f = fakeIo(await project(), { CI: '', ...env });
    f.io.platform = platform;

    expect(await login(f, { openWindow: window.openWindow })).toBe(2);

    expect(f.stderr()).toBe(`error: ${sentence}\n`);
    expect(window.log.opened).toBe(0);
  });

  it('the sentences read as the spec gives them', () => {
    expect(NO_DISPLAY).toBe(
      'auth login needs a display to open a browser window on, and found none (CI is set, or neither DISPLAY nor WAYLAND_DISPLAY is). Use a setup script here: auth.<name>.setup in the config',
    );
    expect(WS_REFUSAL).toBe(
      'auth login opens a window on this computer and cannot use the browser of SMOKEJUMPER_BROWSER_WS: unset it',
    );
    expect(NO_WINDOW).toBe('could not open a browser window. Install the browser with: npx playwright install chromium');
    expect(WINDOW_OPENED).toBe(
      'A browser window opened. Sign in, then close the window (it waits 15 minutes). Nothing is saved until you do.',
    );
  });

  // the check would be skipped, and only a passed check replaces a file: said before the person signs in for nothing
  it('with a login-path baseURL and a state file there it exits 2, opens nothing and says what to do', async () => {
    const cwd = await project();
    const file = await withOldState(cwd);
    const window = fakeWindow();
    const f = onADisplay(cwd);

    expect(await login(f, { openWindow: window.openWindow })).toBe(2);

    expect(f.stderr()).toBe(
      `error: could not confirm the sign-in for ${ORIGIN} (baseURL is itself a login page, so it was not visited), so .auth/user.json was left as it was: give --base-url a page behind the sign-in, or delete the file\n`,
    );
    expect(window.log.opened).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(OLD);
  });

  it('an unknown name exits 2 before any of that', async () => {
    const f = onADisplay(await project(), { SMOKEJUMPER_BROWSER_WS: 'ws://127.0.0.1:1/x' });

    expect(await login(f, {}, 'nope')).toBe(2);

    expect(f.stderr()).toBe('error: unknown auth state "nope"; accepted names (config.auth keys): user\n');
  });

  it('a window that cannot open exits 2 with the fixed sentence', async () => {
    const f = onADisplay(await project());
    const openWindow = async (): Promise<Browser> => {
      throw new Error(`Executable doesn't exist ${MARKER}`);
    };

    expect(await login(f, { openWindow })).toBe(2);

    expect(f.stderr()).toBe(`error: ${NO_WINDOW}\n`);
  });
});

describe('runAuthLogin with a window', () => {
  it('saves what the window held once it is closed (the default wait), and closes the browser', async () => {
    const cwd = await project();
    const window = fakeWindow();
    const f = onADisplay(cwd);

    expect(await login(f, { openWindow: window.openWindow })).toBe(0);

    expect(f.stderr()).toBe(
      `${WINDOW_OPENED}\nwarning: saved, but did not check the sign-in: baseURL is itself a login page, so ${ORIGIN} was not visited\n`,
    );
    expect(f.stdout()).toBe(
      `saved auth state "user" to .auth/user.json: 1 cookie, 0 origins with localStorage (kept origins: ${ORIGIN})\n`,
    );
    expect(JSON.parse(await readFile(join(cwd, '.auth', 'user.json'), 'utf8'))).toEqual(SIGNED_IN);
    expect(window.log.closed).toBe(1);
  });

  it.each([
    ['newContext', 'the page did not open'],
    ['newPage', 'the page did not open'],
    ['goto', 'the page did not open'],
    ['storageState', 'the browser was closed before the sign-in could be read'],
  ] as const)('a failure at %s saves nothing, prints a fixed sentence and closes the browser', async (failAt, why) => {
    const cwd = await project(`${ORIGIN}/app`); // with a state file there, a login-path baseURL is refused earlier
    const file = await withOldState(cwd);
    const window = fakeWindow(failAt);
    const f = onADisplay(cwd);

    expect(await login(f, { openWindow: window.openWindow })).toBe(1);

    expect(f.stderr()).toBe(`${WINDOW_OPENED}\nerror: ${why}; nothing saved\n`);
    expect(f.stdout()).toBe('');
    expect(await readFile(file, 'utf8')).toBe(OLD);
    expect(window.log.closed).toBe(1);
  });

  it('a wait that fails saves nothing, prints nothing of its error and closes the browser', async () => {
    const cwd = await project();
    const window = fakeWindow();
    const f = onADisplay(cwd);
    const untilDone = async (): Promise<void> => {
      throw new Error(`Target closed ${MARKER}`);
    };

    expect(await login(f, { openWindow: window.openWindow, untilDone })).toBe(1);

    expect(f.stderr()).toBe(`${WINDOW_OPENED}\nerror: the sign-in window could not be read; nothing saved\n`);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
    expect(window.log.closed).toBe(1);
  });

  it('closes the window before the check browser starts', async () => {
    const window = fakeWindow();
    const closedAtLaunch: number[] = [];
    const launch = async (): Promise<Browser> => {
      closedAtLaunch.push(window.log.closed);
      throw new Error('no browser in a unit test');
    };

    await login(onADisplay(await project(`${ORIGIN}/app`)), { openWindow: window.openWindow, launch });

    expect(closedAtLaunch).toEqual([1]);
  });

  it('a state the check browser cannot load saves nothing, leaves the file, and prints nothing of the error', async () => {
    const cwd = await project(`${ORIGIN}/app`);
    const file = await withOldState(cwd);
    let checkClosed = 0;
    const launch = async () =>
      ({
        newContext: async () => {
          throw new Error(`Invalid cookie ${MARKER}`);
        },
        close: async () => {
          checkClosed += 1;
        },
      }) as unknown as Browser;
    const f = onADisplay(cwd);

    expect(await login(f, { openWindow: fakeWindow().openWindow, launch })).toBe(1);

    expect(f.stderr()).toBe(
      `${WINDOW_OPENED}\nerror: could not check the sign-in for ${ORIGIN}: the browser for the check did not accept the saved state; nothing saved\n`,
    );
    expect(await readFile(file, 'utf8')).toBe(OLD);
    expect(checkClosed).toBe(1);
  });

  // The check browser of the rows below counts the loads of the check (its context holds the saved state): a baseURL that the
  // probe refuses must never be loaded with the new session.
  const countingCheck = () => {
    let loads = 0;
    const launch = async () =>
      ({
        newContext: async (options: Record<string, unknown>) => ({
          route: async () => {},
          newPage: async () => ({
            goto: async () => {
              if ('storageState' in options) loads += 1;
              return { status: () => 200 };
            },
            url: () => `${ORIGIN}/app`,
            waitForLoadState: async () => {},
          }),
          storageState: async () => SIGNED_IN,
          close: async () => {},
        }),
        close: async () => {},
        isConnected: () => true,
      }) as unknown as Browser;
    return { launch, loads: () => loads };
  };

  // B7 (D352 F4, D354): a baseURL whose chain reaches a logout or delete path is not loaded, so the sign-in is not confirmed
  describe('a baseURL whose redirect chain reaches a logout or delete path', () => {
    const stopped = async (state: 'no file' | 'a file there') => {
      const cwd = await project(`${ORIGIN}/app`);
      const file = join(cwd, '.auth', 'user.json');
      if (state === 'a file there') await withOldState(cwd);
      const check = countingCheck();
      const asked: string[] = [];
      const f = onADisplay(cwd);
      const code = await login(f, {
        openWindow: fakeWindow().openWindow,
        launch: check.launch,
        refuseBeforeLoad: async (url) => {
          asked.push(url);
          return { kind: 'stopped', at: `${ORIGIN}/logout` };
        },
      });
      return { code, f, file, loads: check.loads(), asked };
    };

    it('with no file there saves what the window held, says it was NOT confirmed, and exits 3', async () => {
      const { code, f, file, loads, asked } = await stopped('no file');

      expect(asked).toEqual([`${ORIGIN}/app`]); // positive control: the chain was asked
      expect(loads).toBe(0);
      expect(code).toBe(3);
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(SIGNED_IN);
      expect(f.stderr()).toContain(
        `warning: saved, but the sign-in at ${ORIGIN} was NOT confirmed: baseURL redirects to a logout or delete path, or to an address that crawl.excludeQuery names, which a check with a saved sign-in never requests (exit 3)\n`,
      );
    });

    it('with a file there leaves it as it was, names the cure, and exits 1', async () => {
      const { code, f, file, loads, asked } = await stopped('a file there');

      expect(asked).toEqual([`${ORIGIN}/app`]);
      expect(loads).toBe(0);
      expect(code).toBe(1);
      expect(await readFile(file, 'utf8')).toBe(OLD);
      expect(f.stdout()).toBe('');
      expect(f.stderr()).toContain(
        `error: could not confirm the sign-in for ${ORIGIN} (baseURL redirects to a logout or delete path, or to an address that crawl.excludeQuery names, which is never requested), so .auth/user.json was left as it was: give --base-url a page behind the sign-in that does not, or delete the file; nothing saved\n`,
      );
    });

    it('a chain the probe finds clean is loaded (control: the check runs when nothing is stopped)', async () => {
      const check = countingCheck();

      expect(await login(onADisplay(await project(`${ORIGIN}/app`)), { openWindow: fakeWindow().openWindow, launch: check.launch })).toBe(0);

      expect(check.loads()).toBe(1);
    });
  });

  // B5 (D354): a provider that --origin keeps is still refused, and the sentence does not ask for an --origin that is there
  it('a baseURL that goes through a kept identity provider says so and names both cures', async () => {
    const IDP = 'https://login.idp.test';
    const cwd = await project(`${ORIGIN}/app`);
    const check = countingCheck();
    const f = onADisplay(cwd);

    const code = await runAuthLogin('user', { origin: [IDP] }, f.io, {
      launch: check.launch,
      openWindow: fakeWindow().openWindow,
      refuseBeforeLoad: async () => ({ kind: 'left-origin', landed: `${IDP}/authorize?client_id=abc` }),
    });

    expect(code).toBe(1);
    expect(check.loads()).toBe(0);
    expect(f.stderr()).toContain(
      `error: not signed in to ${ORIGIN}: after the window closed it goes to ${IDP}, which --origin already keeps: the session is missing or expired, or the app signs in through it by a redirect the check never follows. Sign in before you close the window, then run this again. If that changes nothing, give --base-url a page of the app that does not redirect there; nothing saved\n`,
    );
    expect(f.stderr()).not.toContain('add --origin');
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
  });

  // the check browser itself ended on the kept provider: it did follow the redirect, so the cure is a sign-in, not --base-url
  it('a page that the check browser sent on to a kept identity provider says the session is missing or expired', async () => {
    const IDP = 'https://login.idp.test';
    const cwd = await project(`${ORIGIN}/app`);
    const launch = async () =>
      ({
        newContext: async () => ({
          route: async () => {},
          newPage: async () => ({
            goto: async () => ({ status: () => 200 }),
            url: () => `${IDP}/authorize?client_id=abc&state=xyz`,
            waitForLoadState: async () => {},
          }),
          storageState: async () => SIGNED_IN,
          close: async () => {},
        }),
        close: async () => {},
        isConnected: () => true,
      }) as unknown as Browser;
    const f = onADisplay(cwd);

    const code = await runAuthLogin('user', { origin: [IDP] }, f.io, {
      launch,
      openWindow: fakeWindow().openWindow,
      refuseBeforeLoad: async () => undefined,
    });

    expect(code).toBe(1);
    expect(f.stderr()).toContain(
      `error: not signed in to ${ORIGIN}: after the window closed it goes to ${IDP}, which --origin already keeps: the session is missing or expired. Sign in before you close the window, then run this again; nothing saved\n`,
    );
    expect(f.stderr()).not.toContain('--base-url');
    expect(f.stderr()).not.toContain('add --origin');
    expect(f.stderr()).not.toMatch(/authorize|client_id|state=/);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
  });

  // Playwright's own handlers of these signals only close the browser and leave the process running (security review 3, F2)
  it.each([
    ['SIGINT', 'no file'],
    ['SIGTERM', 'no file'],
    ['SIGHUP', 'no file'],
    ['SIGTERM', 'a file there'],
  ] as const)('%s during the check of the new sign-in saves nothing and exits 1 (%s)', async (signal, state) => {
    const cwd = await project(`${ORIGIN}/app`);
    const file = join(cwd, '.auth', 'user.json');
    if (state === 'a file there') await withOldState(cwd);
    const check = hangingCheck();
    const f = onADisplay(cwd);
    const own = process.listeners(signal);
    const done = login(f, { openWindow: fakeWindow().openWindow, launch: check.launch });
    await expect.poll(() => check.log.visiting, { timeout: EVENT_WAIT_MS }).toBe(true);
    const added = process.listeners(signal).filter((listener) => !own.includes(listener));
    expect(added).toHaveLength(1);

    // the listener itself, not process.emit: that would reach the test runner's own handlers too
    added[0]!(signal);

    expect(await done).toBe(1);
    expect(f.stderr()).toContain('error: interrupted; nothing saved\n');
    expect(f.stdout()).toBe('');
    // closed by the signal, and again when the check ends: a second close of a closed browser is harmless
    expect(check.log.closed).toBeGreaterThanOrEqual(1);
    expect(process.listeners(signal)).toEqual(own);
    if (state === 'a file there') expect(await readFile(file, 'utf8')).toBe(OLD);
    else expect(existsSync(file)).toBe(false);
  });
});
