// `auth from-chrome` against a fake CDP connection. The real CDP browser is in auth-from-chrome.browser.test.ts.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, readlink, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CommanderError } from 'commander';
import type { Browser } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import {
  ALLOW_PROMPT,
  CHROME_NOT_OPEN,
  ENDPOINT_HINT,
  NO_ANSWER,
  NOT_LOCAL,
  NOT_THE_PORT_ASKED,
  type AddressAt,
  type CdpConnect,
} from '../src/auth/chrome-attach';
import { ORIGIN_RULE } from '../src/auth/state';
import { BROWSER_WS_REFUSAL, DEBUG_REFUSAL, register, TURN_OFF_HINT, type AuthDeps } from '../src/commands/auth';
import { runCli } from '../src/program';
import { fakeChrome } from './fake-chrome';
import { fakeIo, programWith, type FakeIo } from './fake-io';
import { hangingCheck } from './hanging-check';

const ORIGIN = 'http://127.0.0.1:1';
/**
 * An address with a browser id, which is connected to as it is. A bare port is first asked for its address over a real
 * socket, so no test here may give one: 9222 may be the developer's own Chrome.
 */
const ENDPOINT = 'ws://127.0.0.1:1/devtools/browser/x';
const MARKER = 'SJ-MARKER-7f3a9c';
/** How long a poll waits for a command, a state of a fake or an exit: vitest's default of 1 s is too short for a loaded CI runner. */
const EVENT_WAIT_MS = 10_000;
const OLD = '{"old":true}';
const cookie = (domain: string, value: string, name = 'sid') => ({
  name,
  value,
  domain,
  path: '/',
  expires: -1,
  httpOnly: true,
  secure: false,
  sameSite: 'Lax' as const,
});
const signedIn = () => fakeChrome({ cookies: [cookie('127.0.0.1', 'v1')] });

const USER = "{ user: { storageState: '.auth/user.json' } }";
/** What a run without --default-port tells the agent when it found no Chrome of the port file, with the real default port. */
const HINT_9222 =
  'If a browser with remote debugging listens on port 9222, ask the user, then run again with --default-port (that browser may copy the sign-in with no Allow dialog).';

/** Why the file cannot be read, said beside the --default-port hint: no second route (--endpoint, 9222) that skips the user's yes. */
const UNREADABLE_REASON =
  "this program may not read Chrome's DevToolsActivePort (permission denied; on a Mac a privacy or security setting can do this).";

/** A project with a config. The default base URL is a login path, so the check is skipped and no browser is needed. */
async function project(auth = USER, baseURL = `${ORIGIN}/login`): Promise<string> {
  const cwd = await makeTempDir('sj-auth-');
  await writeFile(join(cwd, 'smokejumper.config.mjs'), `export default { baseURL: '${baseURL}', auth: ${auth} };\n`);
  return cwd;
}

async function withOldState(cwd: string): Promise<string> {
  const file = join(cwd, '.auth', 'user.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, OLD);
  return file;
}

/** The line said before Chrome is asked. */
const reading = (cwd: string) => `reading the sign-in for ${ORIGIN} from your Chrome, to save it to ${join(cwd, '.auth', 'user.json')}\n`;

/** The line after a save with the default project, whose base URL is a login path. */
const SKIPPED = `warning: saved, but did not check the sign-in: baseURL is itself a login page, so ${ORIGIN} was not visited\n`;

/** What the preflight says when no browser starts or the page does not load; every row below with a visited baseURL and `noBrowser` has it. */
const NO_ANSWER_LINE = 'baseURL did not answer; continuing\n';

const noBrowser = async (): Promise<Browser> => {
  throw new Error('no browser in a unit test');
};

/**
 * The `/json/version` lookup of a browser that answers over http with no address: what Chrome's own remote-debugging toggle
 * does, and so the browser that asks for the Allow dialog. A typed `--endpoint` asks it before the copy (D323), and no
 * test asks a real port.
 */
const toggleAddressAt: AddressAt = async () => ({});

const run = (args: string[], deps: AuthDeps, f: FakeIo): Promise<number> =>
  programWith(
    // no app to ask by hand in a unit test: the redirect chain is asked in auth-verify.browser.test.ts (F4)
    (program, io, setCode) => register(program, io, setCode, { launch: noBrowser, addressAt: toggleAddressAt, refuseBeforeLoad: async () => undefined, ...deps }),
    f.io,
  ).run([
    'auth',
    'from-chrome',
    ...args,
  ]);

/** `connect`, and a promise that resolves when it was called: from then on the command's timer exists. */
function reached(connect: CdpConnect): { connect: CdpConnect; called: Promise<void> } {
  let hit = (): void => {};
  const called = new Promise<void>((resolve) => (hit = resolve));
  return {
    called,
    connect: (address) => {
      hit();
      return connect(address);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('what is saved and printed', () => {
  it('saves the kept cookies and storage to the state file, prints the counts, and nothing of the content', async () => {
    const cwd = await project();
    const chrome = fakeChrome({
      cookies: [cookie('127.0.0.1', MARKER, `name-${MARKER}`), cookie('other.test', `foreign-${MARKER}`)],
      storage: { [ORIGIN]: [{ name: `key-${MARKER}`, value: MARKER }] },
    });
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect }, f)).toBe(0);

    expect(f.stdout()).toBe(
      `saved auth state "user" to .auth/user.json: 1 cookie, 1 origin with localStorage (kept origins: ${ORIGIN})\n`,
    );
    expect(f.stderr()).toBe(`${reading(cwd)}${ALLOW_PROMPT}\n${TURN_OFF_HINT}\n${SKIPPED}`);
    const file = join(cwd, '.auth', 'user.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    // positive control: the marker went through
    expect(saved.cookies.map((c: { value: string }) => c.value)).toEqual([MARKER]);
    expect(saved.origins).toEqual([{ origin: ORIGIN, localStorage: [{ name: `key-${MARKER}`, value: MARKER }] }]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(f.stdout() + f.stderr()).not.toContain(MARKER);
  });

  it('the two hints read as the spec gives them', () => {
    expect(TURN_OFF_HINT).toBe('You can turn remote debugging off again at chrome://inspect/#remote-debugging');
    expect(DEBUG_REFUSAL).toBe(
      'unset DEBUG, DEBUG_FILE and PWDEBUG first: with them set, the browser driver would log every cookie it reads or open its inspector on your session',
    );
  });

  it.each([
    ['connect', 1],
    ['createTarget', 1],
    ['attach', 1],
    ['intercept', 1],
    ['navigate', 1],
    ['evaluate', 0],
    ['cookies', 1],
    ['closeTarget', 0],
    ['close', 0],
  ] as const)('prints nothing of a browser error thrown at %s, also with --verbose (exit %i)', async (failAt, code) => {
    const cwd = await project();
    const chrome = fakeChrome({
      cookies: [cookie('127.0.0.1', MARKER, `name-${MARKER}`)],
      storage: { [ORIGIN]: [{ name: `key-${MARKER}`, value: MARKER }] },
      failAt,
      failWith: `Protocol error cookie=${MARKER}`,
    });
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT, '--verbose'], { connect: chrome.connect }, f)).toBe(code);

    expect(f.stdout() + f.stderr()).not.toContain(MARKER);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(code === 0);
  });

  it('--origin may be given more than once, and each origin is visited and kept', async () => {
    const cwd = await project();
    const entry = [{ name: 'k', value: 'v' }];
    const chrome = fakeChrome({ storage: { [ORIGIN]: entry, 'https://a.test': entry, 'https://b.test': entry } });
    const f = fakeIo(cwd);

    const args = ['user', '--endpoint', ENDPOINT, '--origin', 'https://a.test', '--origin', 'https://b.test'];
    expect(await run(args, { connect: chrome.connect }, f)).toBe(0);

    expect(chrome.log.visited).toEqual([`${ORIGIN}/`, 'https://a.test/', 'https://b.test/']);
    expect(f.stdout()).toBe(
      `saved auth state "user" to .auth/user.json: 0 cookies, 3 origins with localStorage (kept origins: ${ORIGIN}, https://a.test, https://b.test)\n`,
    );
  });

  it('--base-url replaces the base URL and its origin is the one kept', async () => {
    const cwd = await project();
    const chrome = fakeChrome();

    await run(['user', '--endpoint', ENDPOINT, '--base-url', 'http://localhost:5/login'], { connect: chrome.connect }, fakeIo(cwd));

    expect(chrome.log.visited).toEqual(['http://localhost:5/']);
  });

  it('an entry with a setup script is accepted and the script is not read', async () => {
    const cwd = await project("{ user: { storageState: '.auth/user.json', setup: 'missing.ts' } }");

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, fakeIo(cwd))).toBe(0);
  });

  it('a state file path with folders that do not exist is created', async () => {
    const cwd = await project("{ user: { storageState: 'deep/er/user.json' } }");

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, fakeIo(cwd))).toBe(0);

    expect((await stat(join(cwd, 'deep', 'er', 'user.json'))).mode & 0o777).toBe(0o600);
  });

  it('nothing of the kept origins in Chrome saves nothing and leaves an existing state file as it was', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const file = await withOldState(cwd);
    const chrome = fakeChrome({ cookies: [cookie('other.test', 'v')] });
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect }, f)).toBe(1);

    expect(f.stderr()).toBe(
      `${reading(cwd)}${NO_ANSWER_LINE}${ALLOW_PROMPT}\n${TURN_OFF_HINT}\nerror: no cookies or localStorage for ${ORIGIN} in Chrome: sign in there, then run this again; nothing saved\n`,
    );
    expect(f.stdout()).toBe('');
    expect(await readFile(file, 'utf8')).toBe(OLD);
  });

  it('a sign-in too large to save says so, exits 1 and leaves an existing state file as it was', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const file = await withOldState(cwd);
    // one string nine times: 72 million characters, past the most one read keeps
    const value = 'v'.repeat(8_000_000);
    const chrome = fakeChrome({ storage: { [ORIGIN]: Array.from({ length: 9 }, () => ({ name: 'k', value })) } });
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect }, f)).toBe(1);

    expect(f.stderr()).toBe(`${reading(cwd)}${NO_ANSWER_LINE}${ALLOW_PROMPT}\nerror: the sign-in is too large to save; nothing saved\n${TURN_OFF_HINT}\n`);
    expect(f.stdout()).toBe('');
    expect(await readFile(file, 'utf8')).toBe(OLD);
    expect(await readdir(dirname(file))).toEqual(['user.json']);
  });
});

describe('the check before saving', () => {
  it('a check browser that does not start saves, says the sign-in was NOT confirmed and exits 3', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f)).toBe(3);

    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(true);
    expect(f.stdout()).toBe(
      `saved auth state "user" to .auth/user.json: 1 cookie, 0 origins with localStorage (kept origins: ${ORIGIN})\n`,
    );
    expect(f.stderr()).toBe(
      `${reading(cwd)}${NO_ANSWER_LINE}${ALLOW_PROMPT}\n${TURN_OFF_HINT}\nwarning: saved, but the sign-in at ${ORIGIN} was NOT confirmed: the browser for the check did not start (npx playwright install chromium) (exit 3)\n`,
    );
  });

  // the same visit that fails when the page does not load (which saves, below), but with the browser gone
  it.each(['no file', 'a file there'] as const)('a check browser that is closed under the check saves nothing (%s)', async (state) => {
    const lost = async (): Promise<Browser> =>
      ({
        newContext: async () => ({
          route: async () => {},
          newPage: async () => ({
            goto: async () => {
              throw new Error(`Target closed ${MARKER}`);
            },
          }),
          close: async () => {},
        }),
        close: async () => {},
        isConnected: () => false,
      }) as unknown as Browser;
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const file = join(cwd, '.auth', 'user.json');
    if (state === 'a file there') await withOldState(cwd);
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: lost }, f)).toBe(1);

    expect(f.stderr()).toContain(
      `error: could not check the sign-in for ${ORIGIN}: the browser for the check was closed before it finished; nothing saved\n`,
    );
    expect(f.stdout() + f.stderr()).not.toContain(MARKER);
    if (state === 'a file there') expect(await readFile(file, 'utf8')).toBe(OLD);
    else expect(existsSync(file)).toBe(false);
  });

  it('a state the check browser cannot load saves nothing, leaves the file, and prints nothing of the error', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const file = await withOldState(cwd);
    let closed = 0;
    const launch = async () =>
      ({
        newContext: async () => {
          throw new Error(`Invalid cookie ${MARKER}`);
        },
        close: async () => {
          closed += 1;
        },
      }) as unknown as Browser;
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT, '--verbose'], { connect: signedIn().connect, launch }, f)).toBe(1);

    expect(f.stderr()).toBe(
      `${reading(cwd)}${NO_ANSWER_LINE}${ALLOW_PROMPT}\n${TURN_OFF_HINT}\nerror: could not check the sign-in for ${ORIGIN}: the browser for the check did not accept the saved state; nothing saved\n`,
    );
    expect(f.stdout()).toBe('');
    expect(await readFile(file, 'utf8')).toBe(OLD);
    // the browser of the preflight and the browser of the check, each closed
    expect(closed).toBe(2);
  });
});

/** A browser whose page answers `status` and ends up at `landedUrl`; `contexts` lists the options of each context made. */
function visiting(landedUrl: string, status = 200): { launch: () => Promise<Browser>; contexts: Array<Record<string, unknown>> } {
  const contexts: Array<Record<string, unknown>> = [];
  const page = { goto: async () => ({ status: () => status }), url: () => landedUrl, waitForLoadState: async () => {} };
  return {
    contexts,
    launch: async () =>
      ({
        newContext: async (options: Record<string, unknown>) => {
          contexts.push(options);
          return { route: async () => {}, newPage: async () => page, storageState: async () => ({ cookies: [], origins: [] }), close: async () => {} };
        },
        close: async () => {},
        isConnected: () => true,
      }) as unknown as Browser,
  };
}

describe('the preflight visit of baseURL, before the Allow prompt', () => {
  const lineBeforePrompt = async (landedUrl: string, status: number, baseURL = `${ORIGIN}/app`, extraArgs: string[] = []) => {
    const cwd = await project(undefined, baseURL);
    const f = fakeIo(cwd);
    await run(['user', '--endpoint', ENDPOINT, ...extraArgs], { connect: signedIn().connect, launch: visiting(landedUrl, status).launch }, f);
    return f.stderr().slice(0, f.stderr().indexOf(ALLOW_PROMPT));
  };

  it('a launch that fails says baseURL did not answer, and the command goes on to the Allow prompt', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const f = fakeIo(cwd);

    await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f);

    expect(f.stderr().startsWith(`${reading(cwd)}baseURL did not answer; continuing\n${ALLOW_PROMPT}\n`)).toBe(true);
  });

  it('a page that does not load says baseURL did not answer', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const f = fakeIo(cwd);

    await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: unreachable }, f);

    expect(f.stderr()).toContain(`${reading(cwd)}baseURL did not answer; continuing\n${ALLOW_PROMPT}\n`);
    expect(f.stderr()).not.toContain(MARKER);
  });

  it('baseURL that is itself a login page is not visited and prints no preflight line', async () => {
    const cwd = await project();
    const f = fakeIo(cwd);
    const browser = visiting(`${ORIGIN}/login`);

    await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: browser.launch }, f);

    expect(f.stderr()).toBe(`${reading(cwd)}${ALLOW_PROMPT}\n${TURN_OFF_HINT}\n${SKIPPED}`);
    expect(browser.contexts).toEqual([]);
  });

  it.each([401, 403])('a document that answers %i reads as "asks"', async (status) => {
    expect(await lineBeforePrompt(`${ORIGIN}/app`, status)).toContain(`baseURL asks for a sign-in: the copy can be checked\n`);
  });

  it('an error status that is no sign-in says nothing of one: baseURL did not answer', async () => {
    const before = await lineBeforePrompt(`${ORIGIN}/app`, 500);

    expect(before).toContain('baseURL did not answer; continuing\n');
    expect(before).not.toContain('opens without a sign-in');
  });

  it('a move of the same site to https names the address to set', async () => {
    expect(await lineBeforePrompt('https://127.0.0.1/app', 200)).toContain('baseURL answers at https://127.0.0.1: set baseURL to it\n');
  });

  it('a move from https to http names no address to set, and says plain http', async () => {
    const before = await lineBeforePrompt('http://127.0.0.1/app', 200, 'https://127.0.0.1/app');

    expect(before).toContain('baseURL answers at http://127.0.0.1 over plain http: check the address\n');
    expect(before).not.toContain('set baseURL');
  });

  it('another host is named by origin only: no path or query of its sign-in page', async () => {
    const before = await lineBeforePrompt('https://login.idp.test/authorize?client_id=abc&state=xyz', 200);

    expect(before).toContain('the sign-in page is on https://login.idp.test: ask the user whether to add --origin https://login.idp.test\n');
    expect(before).not.toMatch(/authorize|client_id|state=/);
  });

  it('another host that --origin already keeps is said plainly: the user is not asked to add it again', async () => {
    const before = await lineBeforePrompt('https://login.idp.test/authorize?client_id=abc', 200, `${ORIGIN}/app`, [
      '--origin',
      'https://login.idp.test',
    ]);

    expect(before).toContain('the sign-in page is on https://login.idp.test, which --origin already keeps\n');
    expect(before).not.toContain('ask the user');
  });

  it('a host that --origin does not keep is still asked about, when --origin keeps another one', async () => {
    const before = await lineBeforePrompt('https://login.idp.test/authorize', 200, `${ORIGIN}/app`, ['--origin', 'https://other.test']);

    expect(before).toContain('the sign-in page is on https://login.idp.test: ask the user whether to add --origin https://login.idp.test\n');
  });

  it('the visit holds no saved state:the first context has none, the check after the copy has it', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const browser = visiting(`${ORIGIN}/app`);

    await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: browser.launch }, fakeIo(cwd));

    expect(browser.contexts).toHaveLength(2);
    expect(browser.contexts[0]).not.toHaveProperty('storageState');
    expect(browser.contexts[1]).toHaveProperty('storageState');
  });

  it('a signal during the preflight saves nothing, closes its browser and never asks Chrome', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const hanging = hangingCheck();
    const chrome = signedIn();
    const f = fakeIo(cwd);
    const own = process.listeners('SIGTERM');
    const done = run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect, launch: hanging.launch }, f);
    await expect.poll(() => hanging.log.visiting, { timeout: EVENT_WAIT_MS }).toBe(true);
    const added = process.listeners('SIGTERM').filter((listener) => !own.includes(listener));
    expect(added).toHaveLength(1);

    // the listener itself, not process.emit: that would reach the test runner's own handlers too
    added[0]!('SIGTERM');

    expect(await done).toBe(1);
    expect(f.stderr()).toContain('error: interrupted; nothing saved\n');
    expect(f.stderr()).not.toContain(ALLOW_PROMPT);
    expect(chrome.log.sent).toEqual([]);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
    expect(hanging.log.closed).toBeGreaterThanOrEqual(1);
    expect(process.listeners('SIGTERM')).toEqual(own);
  });
});

/** A check browser whose page answers 200 and ends up at `landedUrl`, as when the app sends the visit on. */
const landingAt =
  (landedUrl: string) =>
  async (): Promise<Browser> => {
    const page = {
      goto: async () => ({ status: () => 200 }),
      url: () => landedUrl,
      waitForLoadState: async () => {},
    };
    return {
      newContext: async () => ({
        route: async () => {},
        newPage: async () => page,
        storageState: async () => ({ cookies: [], origins: [] }),
        close: async () => {},
      }),
      close: async () => {},
      isConnected: () => true,
    } as unknown as Browser;
  };

describe('a check that lands on another host', () => {
  const refused = async (landedUrl: string, baseURL = `${ORIGIN}/app`) => {
    const cwd = await project(undefined, baseURL);
    const f = fakeIo(cwd);
    const code = await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: landingAt(landedUrl) }, f);
    return { code, stderr: f.stderr(), saved: existsSync(join(cwd, '.auth', 'user.json')) };
  };

  it('names the identity provider by origin only, suggests --origin, and prints no path, query or state of its URL', async () => {
    const r = await refused('https://login.idp.test/authorize?client_id=abc&state=xyz');

    expect(r.code).toBe(1);
    expect(r.saved).toBe(false);
    // positive control: the origin is there, so the absence below is not an empty message
    expect(r.stderr).toContain('it goes to https://login.idp.test, likely a sign-in there');
    expect(r.stderr).toContain('add --origin https://login.idp.test');
    expect(r.stderr).not.toMatch(/authorize|client_id|state=/);
  });

  it('a move of the same site to https names baseURL', async () => {
    const r = await refused('https://127.0.0.1/app');

    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`the app answers at https://127.0.0.1, not at ${ORIGIN}: set baseURL to https://127.0.0.1`);
  });

  it('a move of the same site from https to http suggests no baseURL', async () => {
    const r = await refused('http://127.0.0.1/app', 'https://127.0.0.1/app');

    expect(r.code).toBe(1);
    // positive control: the move was seen
    expect(r.stderr).toContain('the app answers at http://127.0.0.1 over plain http: check the address');
    expect(r.stderr).not.toContain('set baseURL');
  });
});

/**
 * A check browser that counts the loads of the check after the copy (its context holds the saved state): the preflight's own
 * visit has none. A baseURL that the probe refuses must never be loaded with the person's session.
 */
function countingLoads(): { launch: () => Promise<Browser>; loads: () => number } {
  let loads = 0;
  return {
    loads: () => loads,
    launch: async () =>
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
          storageState: async () => ({ cookies: [cookie('127.0.0.1', 'after')], origins: [] }),
          close: async () => {},
        }),
        close: async () => {},
        isConnected: () => true,
      }) as unknown as Browser,
  };
}

/** What the asks by hand of baseURL's chain answer when it reaches `/logout` (a hop the check never requests). */
const stoppedAtLogout: AuthDeps['refuseBeforeLoad'] = async () => ({ kind: 'stopped', at: `${ORIGIN}/logout` });

// B7 (D352 F4, D354): the chain of baseURL touches a logout or delete path. The check does not load the page, so it cannot
// confirm the sign-in: a file that is there is kept, and with none the copy is saved with a warning and exit 3.
describe('a baseURL whose redirect chain reaches a logout or delete path', () => {
  const stoppedRun = async (state: 'no file' | 'a file there') => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const file = join(cwd, '.auth', 'user.json');
    if (state === 'a file there') await withOldState(cwd);
    const check = countingLoads();
    const asked: string[] = [];
    const refuseBeforeLoad: AuthDeps['refuseBeforeLoad'] = async (url, options) => {
      asked.push(url);
      return stoppedAtLogout(url, options);
    };
    const f = fakeIo(cwd);
    const code = await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: check.launch, refuseBeforeLoad }, f);
    return { code, f, file, loads: check.loads(), asked };
  };

  it('with no file there saves the copy as it was read, says it was NOT confirmed, and exits 3', async () => {
    const { code, f, file, loads, asked } = await stoppedRun('no file');

    expect(asked).toEqual([`${ORIGIN}/app`]); // positive control: the chain was asked, with the check's own call
    expect(loads).toBe(0);
    expect(code).toBe(3);
    expect(JSON.parse(await readFile(file, 'utf8')).cookies.map((c: { value: string }) => c.value)).toEqual(['v1']);
    expect(f.stderr()).toContain(
      `warning: saved, but the sign-in at ${ORIGIN} was NOT confirmed: baseURL redirects to a logout or delete path, which a check with a saved sign-in never requests (exit 3)\n`,
    );
  });

  it('with a file there leaves it as it was, names the cure, and exits 1', async () => {
    const { code, f, file, loads, asked } = await stoppedRun('a file there');

    expect(asked).toEqual([`${ORIGIN}/app`]);
    expect(loads).toBe(0);
    expect(code).toBe(1);
    expect(await readFile(file, 'utf8')).toBe(OLD);
    expect(f.stdout()).toBe('');
    expect(f.stderr()).toContain(
      `error: could not confirm the sign-in for ${ORIGIN} (baseURL redirects to a logout or delete path, which is never requested), so .auth/user.json was left as it was: give --base-url a page behind the sign-in that does not, or delete the file; nothing saved\n`,
    );
  });

  it('a chain the probe finds clean is loaded and passes (control: the check runs when nothing is stopped)', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const check = countingLoads();
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: check.launch }, f)).toBe(0);

    expect(check.loads()).toBe(1);
  });
});

// B5 (D354): a chain that leaves for an origin that --origin already keeps is still refused: the check never sends the sign-in
// through a redirect to another origin. The sentence must not ask for an --origin that is there.
describe('a baseURL that goes through an identity provider that --origin keeps', () => {
  const IDP = 'https://login.idp.test';
  const leavesForIdp: AuthDeps['refuseBeforeLoad'] = async () => ({ kind: 'left-origin', landed: `${IDP}/authorize?client_id=abc&state=xyz` });
  const attempt = async (extraArgs: string[]) => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const check = countingLoads();
    const f = fakeIo(cwd);
    const code = await run(['user', '--endpoint', ENDPOINT, ...extraArgs], { connect: signedIn().connect, launch: check.launch, refuseBeforeLoad: leavesForIdp }, f);
    return { code, stderr: f.stderr(), loads: check.loads(), saved: existsSync(join(cwd, '.auth', 'user.json')) };
  };

  it('says the origin is already kept, names both cures (sign in again, or a baseURL that does not redirect), asks for no --origin and prints nothing of the provider address', async () => {
    const r = await attempt(['--origin', IDP]);

    expect(r.code).toBe(1);
    expect(r.saved).toBe(false);
    expect(r.loads).toBe(0);
    expect(r.stderr).toContain(
      `error: not signed in to ${ORIGIN}: with the sign-in copied from Chrome it goes to ${IDP}, which --origin already keeps: the session is missing or expired, or the app signs in through it by a redirect the check never follows. Sign in to ${ORIGIN} in Chrome, then run this again. If that changes nothing, give --base-url a page of the app that does not redirect there; nothing saved\n`,
    );
    expect(r.stderr).not.toContain('add --origin');
    expect(r.stderr).not.toMatch(/authorize|client_id|state=/);
  });

  // the browser itself ended on the kept provider (a client-side guard of the app): it did follow the redirect, so the app has
  // no sign-in for this copy, and --base-url is not the cure
  it('a page that the browser sent on to a kept provider says the session is missing or expired, and asks for no --base-url', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const f = fakeIo(cwd);

    const code = await run(
      ['user', '--endpoint', ENDPOINT, '--origin', IDP],
      { connect: signedIn().connect, launch: landingAt(`${IDP}/authorize?client_id=abc&state=xyz`) },
      f,
    );

    expect(code).toBe(1);
    expect(f.stderr()).toContain(
      `error: not signed in to ${ORIGIN}: with the sign-in copied from Chrome it goes to ${IDP}, which --origin already keeps: the session is missing or expired. Sign in to ${ORIGIN} in Chrome, then run this again; nothing saved\n`,
    );
    expect(f.stderr()).not.toContain('--base-url');
    expect(f.stderr()).not.toContain('add --origin');
    expect(f.stderr()).not.toMatch(/authorize|client_id|state=/);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
  });

  it('asks to add --origin when the provider is not kept (control)', async () => {
    const r = await attempt([]);

    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`add --origin ${IDP}`);
  });
});

/** A check browser whose page does not load. */
const unreachable = async (): Promise<Browser> => {
  const page = {
    goto: async () => {
      throw new Error(`net::ERR_CONNECTION_REFUSED ${MARKER}`);
    },
  };
  return {
    newContext: async () => ({ route: async () => {}, newPage: async () => page, close: async () => {} }),
    close: async () => {},
    isConnected: () => true,
  } as unknown as Browser;
};

describe('an existing state file is replaced only by a sign-in that passed the check', () => {
  it.each([
    ['the page does not load', `${ORIGIN}/app`, unreachable, 'it did not load', 'start the app and run this again'],
    [
      'the check browser does not start',
      `${ORIGIN}/app`,
      noBrowser,
      'the browser for the check did not start',
      'install it with: npx playwright install chromium',
    ],
  ])('when %s it is left as it was, exit 1', async (_when, baseURL, launch, reason, remedy) => {
    const cwd = await project(undefined, baseURL);
    const file = await withOldState(cwd);
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch }, f)).toBe(1);

    expect(f.stderr()).toContain(
      `error: could not confirm the sign-in for ${ORIGIN} (${reason}), so .auth/user.json was left as it was: ${remedy}, or delete the file; nothing saved\n`,
    );
    expect(f.stdout()).toBe('');
    expect(await readFile(file, 'utf8')).toBe(OLD);
  });

  // the check would be skipped, and only a passed check replaces a file: said before Chrome is asked, as `auth login` does (F5)
  it('with a login-path baseURL and a state file there it exits 2 before Chrome is asked, and leaves the file', async () => {
    const cwd = await project();
    const file = await withOldState(cwd);
    let connections = 0;
    const f = fakeIo(cwd);

    const code = await run(
      ['user', '--endpoint', ENDPOINT],
      {
        connect: (address) => {
          connections += 1;
          return signedIn().connect(address);
        },
      },
      f,
    );

    expect(code).toBe(2);
    expect(f.stderr()).toBe(
      `error: could not confirm the sign-in for ${ORIGIN} (baseURL is itself a login page, so it was not visited), so .auth/user.json was left as it was: give --base-url a page behind the sign-in, or delete the file\n`,
    );
    expect(connections).toBe(0);
    expect(await readFile(file, 'utf8')).toBe(OLD);
  });

  it('a link to a file that is not there counts as a state file that is there, and is left as it was', async () => {
    // the check browser does not start, so the sign-in is not confirmed and may not replace what is there
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const link = join(cwd, '.auth', 'user.json');
    await mkdir(dirname(link), { recursive: true });
    await symlink(join(cwd, 'gone.json'), link);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, fakeIo(cwd))).toBe(1);

    expect(await readlink(link)).toBe(join(cwd, 'gone.json'));
  });

  it.each([
    [
      'the page does not load',
      `${ORIGIN}/app`,
      unreachable,
      `warning: saved, but the sign-in was NOT confirmed: ${ORIGIN} did not load (exit 3)`,
      3,
    ],
    [
      'baseURL is a login page',
      `${ORIGIN}/login`,
      noBrowser,
      `warning: saved, but did not check the sign-in: baseURL is itself a login page, so ${ORIGIN} was not visited`,
      0,
    ],
  ])('with no file there, when %s the state is saved with a line that says so', async (_when, baseURL, launch, line, code) => {
    const cwd = await project(undefined, baseURL);
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch }, f)).toBe(code);

    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(true);
    expect(f.stderr()).toContain(`${line}\n`);
    expect(f.stdout() + f.stderr()).not.toContain(MARKER);
  });
});

/** A check browser whose page answers `status` and stays on the address asked. */
const answering =
  (status: number, held: unknown = { cookies: [cookie('127.0.0.1', 'after')], origins: [] }) =>
  async (): Promise<Browser> => {
    const page = {
      goto: async () => ({ status: () => status }),
      url: () => `${ORIGIN}/app`,
      waitForLoadState: async () => {},
    };
    return {
      newContext: async () => ({ route: async () => {}, newPage: async () => page, storageState: async () => held, close: async () => {} }),
      close: async () => {},
      isConnected: () => true,
    } as unknown as Browser;
  };

/**
 * The first browser (the preflight's) answers at once with a page of baseURL; the next ones (the check after the copy) are
 * `next`. For a test of what a signal does to the check, which would otherwise end in the preflight.
 */
const afterPreflight = (next: () => Promise<Browser>): (() => Promise<Browser>) => {
  let launches = 0;
  return () => (++launches === 1 ? answering(200)() : next());
};

it('a check that leaves no sign-in saves nothing and leaves the file', async () => {
  const cwd = await project(undefined, `${ORIGIN}/app`);
  const file = await withOldState(cwd);
  const f = fakeIo(cwd);
  const launch = answering(200, { cookies: [], origins: [] });

  expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch }, f)).toBe(1);

  expect(f.stderr()).toContain(`error: the check of ${ORIGIN} left no sign-in for ${ORIGIN}; nothing saved\n`);
  expect(f.stdout()).toBe('');
  expect(await readFile(file, 'utf8')).toBe(OLD);
});

describe('a page that answers the check with an error status', () => {
  const check = async (status: number, file: 'with a file' | 'with no file') => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    if (file === 'with a file') await withOldState(cwd);
    const f = fakeIo(cwd);
    const code = await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: answering(status) }, f);
    const saved = await readFile(join(cwd, '.auth', 'user.json'), 'utf8').catch(() => undefined);
    return { code, saved, stderr: f.stderr() };
  };

  it.each([400, 404, 429, 500, 502, 503])('%i leaves an existing state file as it was, exit 1', async (status) => {
    const { code, saved, stderr } = await check(status, 'with a file');

    expect(code).toBe(1);
    expect(saved).toBe(OLD);
    expect(stderr).toContain(
      `error: could not confirm the sign-in for ${ORIGIN} (it answered with an HTTP error, a status of 400 or more), so .auth/user.json was left as it was: run this again once the page answers, give --base-url a page that does, or delete the file; nothing saved\n`,
    );
  });

  it.each([400, 500])('%i with no file there saves what was read, with a line that says so, exit 3', async (status) => {
    const { code, saved, stderr } = await check(status, 'with no file');

    expect(code).toBe(3);
    // what was read before the visit, not what the failed visit held
    expect(JSON.parse(saved!).cookies.map((c: { value: string }) => c.value)).toEqual(['v1']);
    expect(stderr).toContain(`warning: saved, but the sign-in was NOT confirmed: ${ORIGIN} answered with an HTTP error (exit 3)\n`);
  });

  it.each([200, 399])('%i passes and replaces the file (control)', async (status) => {
    const { code, saved } = await check(status, 'with a file');

    expect(code).toBe(0);
    expect(JSON.parse(saved!).cookies.map((c: { value: string }) => c.value)).toEqual(['after']);
  });

  it.each([401, 403])('%i is still a refusal: nothing is saved with no file either', async (status) => {
    const { code, saved, stderr } = await check(status, 'with no file');

    expect(code).toBe(1);
    expect(saved).toBeUndefined();
    expect(stderr).toContain('it answers 401 or 403');
  });
});

describe('what exits 2', () => {
  it('a name that is no key of auth exits 2 and lists the keys', async () => {
    const cwd = await project("{ user: { storageState: 'a.json' }, admin: { storageState: 'b.json' } }");
    const chrome = fakeChrome();
    const f = fakeIo(cwd);

    expect(await run(['nope'], { connect: chrome.connect }, f)).toBe(2);

    expect(f.stderr()).toBe('error: unknown auth state "nope"; accepted names (config.auth keys): user, admin\n');
    expect(chrome.log.addresses).toEqual([]);
  });

  it('a name that is only a property of every object is no key', async () => {
    const f = fakeIo(await project());

    expect(await run(['constructor'], {}, f)).toBe(2);

    expect(f.stderr()).toBe('error: unknown auth state "constructor"; accepted names (config.auth keys): user\n');
  });

  it('no auth configured says so', async () => {
    const f = fakeIo(await project('{}'));

    expect(await run(['user'], {}, f)).toBe(2);

    expect(f.stderr()).toBe('error: unknown auth state "user"; accepted names (config.auth keys): (none configured)\n');
  });

  it('no config exits 2', async () => {
    const cwd = await makeTempDir('sj-auth-');
    const f = fakeIo(cwd);

    expect(await run(['user'], {}, f)).toBe(2);

    expect(f.stderr()).toBe(
      `error: no smokejumper.config.{ts,mts,mjs,js} found in ${cwd}. Create one with: smokejumper init\n`,
    );
  });

  it.each(['https://a.test/x', 'a.test'])('a bad --origin %s exits 2 before Chrome is asked', async (origin) => {
    const chrome = fakeChrome();
    const f = fakeIo(await project());

    expect(await run(['user', '--origin', origin], { connect: chrome.connect }, f)).toBe(2);

    expect(f.stderr()).toBe(`error: --origin "${origin}" ${ORIGIN_RULE}\n`);
    expect(chrome.log.addresses).toEqual([]);
  });

  // the connection to Chrome asks no proxy (chrome-endpoint.test.ts), so there is nothing to refuse (D296)
  it.each([
    ['NODE_USE_ENV_PROXY', { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://proxy.test:8080' }],
    ['--use-env-proxy in NODE_OPTIONS', { NODE_OPTIONS: '--use-env-proxy', http_proxy: 'http://proxy.test:8080' }],
  ])('a Node that sends its connections through a proxy (%s) is not refused', async (_how, env) => {
    const f = fakeIo(await project(), env);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f)).toBe(0);
  });

  it('a --base-url with a line break is one line on stderr, never a command for a CI log', async () => {
    const f = fakeIo(await project());

    expect(await run(['user', '--base-url', 'nope\n::error::boo'], {}, f)).toBe(2);

    expect(f.stderr()).toBe('error: --base-url "nope ::error::boo" is not an http(s) URL\n');
  });

  it('--base-url that is not http(s) exits 2 with the typed value redacted', async () => {
    const f = fakeIo(await project());

    expect(await run(['user', '--base-url', 'ftp://ci:pw@x'], {}, f)).toBe(2);

    expect(f.stderr()).toBe('error: --base-url "ftp://REDACTED@x" is not an http(s) URL\n');
  });

  it('an endpoint that is not on this computer exits 2', async () => {
    const chrome = fakeChrome();
    const f = fakeIo(await project());

    const args = ['user', '--endpoint', 'ws://example.test:9222/devtools/browser/x'];
    expect(await run(args, { connect: chrome.connect }, f)).toBe(2);

    expect(f.stderr()).toBe(`error: ${ENDPOINT_HINT}\n`);
    expect(chrome.log.addresses).toEqual([]);
  });

  it.each([{ DEBUG: 'pw:protocol' }, { DEBUG_FILE: '/tmp/x' }, { PWDEBUG: '1' }])(
    'DEBUG, DEBUG_FILE or PWDEBUG in the environment exits 2 before Chrome is asked (%j)',
    async (env) => {
      const chrome = signedIn();
      const f = fakeIo(await project(), env);

      expect(await run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect }, f)).toBe(2);

      expect(f.stderr()).toBe(`error: ${DEBUG_REFUSAL}\n`);
      expect(chrome.log.addresses).toEqual([]);
    },
  );

  // Node reads NODE_DEBUG when it starts, so it cannot be switched off from here: with `stream` it prints what a socket reads
  it.each(['stream', '*', 'http'])('NODE_DEBUG=%s exits 2 before Chrome is asked', async (value) => {
    const chrome = signedIn();
    const f = fakeIo(await project(), { NODE_DEBUG: value });

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect }, f)).toBe(2);

    expect(f.stderr()).toBe('error: unset NODE_DEBUG first: with it set, Node may print parts of your cookies as they are read\n');
    expect(chrome.log.addresses).toEqual([]);
  });

  it('an empty DEBUG or NODE_DEBUG is not set (control for the tests above)', async () => {
    const f = fakeIo(await project(), { DEBUG: '', NODE_DEBUG: '' });

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f)).toBe(0);
  });

  it.each([
    ['commander.missingArgument', []],
    ['commander.excessArguments', ['user', 'extra']],
  ])('%s is an error', async (code, args) => {
    const f = fakeIo(await project());

    const error = await run(args, {}, f).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(CommanderError);
    expect((error as CommanderError).code).toBe(code);
  });
});

describe('where the sign-in may go, and what is said before it is read', () => {
  // an address on this computer can redirect the handshake to another host, so the name in it proves nothing
  it.each(['ws://127.0.0.1:1/x', 'ws://localhost:1/x', 'ws://[::1]:1/x', 'http://127.0.0.1:1', 'ws://browsers.example.test/x'])(
    'SMOKEJUMPER_BROWSER_WS %j exits 2 before Chrome is asked',
    async (ws) => {
      const chrome = signedIn();
      const f = fakeIo(await project(), { SMOKEJUMPER_BROWSER_WS: ws });

      expect(await run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect }, f)).toBe(2);

      expect(f.stderr()).toBe(`error: ${BROWSER_WS_REFUSAL}\n`);
      expect(chrome.log.addresses).toEqual([]);
    },
  );

  it('an empty SMOKEJUMPER_BROWSER_WS is not set (control for the test above)', async () => {
    const f = fakeIo(await project(), { SMOKEJUMPER_BROWSER_WS: '' });

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f)).toBe(0);
  });

  it('names the kept origins and the state file before Chrome is asked', async () => {
    const cwd = await project();
    const chrome = signedIn();
    const f = fakeIo(cwd);
    let saidAtConnect = '';

    await run(
      ['user', '--endpoint', ENDPOINT, '--origin', 'https://a.test'],
      {
        connect: (address) => {
          saidAtConnect = f.stderr();
          return chrome.connect(address);
        },
      },
      f,
    );

    expect(saidAtConnect).toBe(
      `reading the sign-in for ${ORIGIN}, https://a.test from your Chrome, to save it to ${join(cwd, '.auth', 'user.json')}\n${ALLOW_PROMPT}\n`,
    );
  });
});

describe('finding and reaching Chrome', () => {
  it("without --endpoint the port comes from Chrome's file under the home folder of the environment", async () => {
    const cwd = await project();
    const chrome = signedIn();
    const endpoints: string[] = [];
    const read: string[] = [];
    const f = fakeIo(cwd, { HOME: '/h', SMOKEJUMPER_LOG_DIR: await makeTempDir('sj-auth-logs-') });
    f.io.platform = 'darwin';

    const code = await run(
      ['user'],
      {
        connect: (address) => {
          endpoints.push(address);
          return chrome.connect(address);
        },
        readFile: (path) => {
          read.push(path);
          return '9222\n/devtools/browser/abc\n';
        },
      },
      f,
    );

    expect(code).toBe(0);
    expect(endpoints).toEqual(['ws://127.0.0.1:9222/devtools/browser/abc']);
    expect(read).toEqual([join('/h', 'Library', 'Application Support', 'Google', 'Chrome', 'DevToolsActivePort')]);
  });

  it.each([
    ['ENOENT', `DevToolsActivePort was not found. ${HINT_9222} ${CHROME_NOT_OPEN}`],
    ['EACCES', `DevToolsActivePort could not be read. ${HINT_9222} Reason: ${UNREADABLE_REASON}`],
  ])('a port file that fails with %s exits 1 with its text and names --default-port', async (errno, sentence) => {
    const f = fakeIo(await project(), { HOME: '/h', SMOKEJUMPER_LOG_DIR: await makeTempDir('sj-auth-logs-') });
    const readFile = (): string => {
      throw Object.assign(new Error('x'), { code: errno });
    };

    expect(await run(['user'], { readFile }, f)).toBe(1);

    expect(f.stderr()).toBe(`error: ${sentence}\n`);
  });

  it('a refused port says Chrome is not open, does not name the dialog, and does not end the process by hand', async () => {
    const chrome = fakeChrome({ failAt: 'connect', failWith: 'connect ECONNREFUSED 127.0.0.1:9' });
    const exits: number[] = [];
    const cwd = await project();
    const f = fakeIo(cwd);

    const code = await run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect, exit: (c) => exits.push(c) }, f);

    expect(code).toBe(1);
    expect(f.stderr()).toBe(`${reading(cwd)}${ALLOW_PROMPT}\nerror: ${CHROME_NOT_OPEN}\n${TURN_OFF_HINT}\n`);
    expect(exits).toEqual([]);
  });

  it('an unanswered Allow dialog exits 1 at 60 seconds, says where to look, and then ends the process', async () => {
    const cwd = await project();
    const chrome = reached(fakeChrome({ hangAt: 'connect' }).connect);
    const exits: Array<[number, string]> = [];
    const f = fakeIo(cwd);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let settled = false;
    const done = run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect, exit: (c) => exits.push([c, f.stderr()]) }, f);
    void done.then(() => (settled = true));

    await chrome.called;
    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await done).toBe(1);
    const lines = `${reading(cwd)}${ALLOW_PROMPT}\nerror: Chrome did not allow the connection; nothing saved\n${NO_ANSWER}\n${TURN_OFF_HINT}\n`;
    expect(f.stderr()).toBe(lines);
    // called once, after the lines were written
    expect(exits).toEqual([[1, lines]]);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
  });

  it('ends the process only after the run log holds its end line (D344)', async () => {
    const cwd = await project();
    const logDir = await makeTempDir('sj-auth-logs-');
    const chrome = reached(fakeChrome({ hangAt: 'connect' }).connect);
    // the events of the log folder at the moment the process is asked to end, read there and then (a folder that is not made yet holds none)
    const atExit: string[][] = [];
    const f = fakeIo(cwd, { SMOKEJUMPER_LOG_DIR: logDir });
    const eventsInLog = (): string[] =>
      readdirSync(logDir)
        .flatMap((name) => readFileSync(join(logDir, name), 'utf8').split('\n').filter(Boolean))
        .map((line) => (JSON.parse(line) as { event: string }).event);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect, exit: () => void atExit.push(eventsInLog()) }, f);

    await chrome.called;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await done).toBe(1);

    expect(atExit).toHaveLength(1);
    expect(atExit[0]?.[0]).toBe('start');
    expect(atExit[0]).toContain('error');
    expect(atExit[0]?.at(-1)).toBe('end');
  });

  it('a slow read exits 1 at 30 seconds and does not end the process by hand', async () => {
    const chrome = reached(fakeChrome({ hangAt: 'navigate' }).connect);
    const exits: number[] = [];
    const cwd = await project();
    const f = fakeIo(cwd);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let settled = false;
    const done = run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect, exit: (c) => exits.push(c) }, f);
    void done.then(() => (settled = true));

    await chrome.called;
    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await done).toBe(1);
    expect(f.stderr()).toBe(`${reading(cwd)}${ALLOW_PROMPT}\nerror: Chrome took too long to answer; nothing saved\n${TURN_OFF_HINT}\n`);
    expect(exits).toEqual([]);
  });
});

describe('what was not read, and the toggle left on', () => {
  it('says how many kept origins could not be read', async () => {
    const entry = [{ name: 'k', value: 'v' }];
    const chrome = fakeChrome({
      cookies: [cookie('127.0.0.1', 'v1')],
      storage: { [ORIGIN]: entry, 'https://a.test': entry },
      movedTo: { 'https://a.test': 'https://elsewhere.test' },
    });
    const f = fakeIo(await project());

    expect(await run(['user', '--endpoint', ENDPOINT, '--origin', 'https://a.test'], { connect: chrome.connect }, f)).toBe(0);

    expect(f.stderr()).toContain('warning: the localStorage of 1 kept origin(s) could not be read\n');
    expect(f.stderr()).not.toContain('elsewhere.test');
  });

  it('says nothing of the kind when all were read (control)', async () => {
    const f = fakeIo(await project());

    await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f);

    expect(f.stderr()).not.toContain('could not be read');
  });

  it.each([
    ['a refused connection', { failAt: 'connect', failWith: 'connect ECONNREFUSED 127.0.0.1:9' }],
    ['a connection that is not allowed', { failAt: 'connect' }],
    ['a read that fails', { failAt: 'cookies' }],
  ] as const)('after %s it still says how to turn remote debugging off', async (_what, options) => {
    const f = fakeIo(await project());

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: fakeChrome(options).connect }, f)).toBe(1);

    expect(f.stderr().endsWith(`${TURN_OFF_HINT}\n`)).toBe(true);
  });

  it('says nothing about the toggle when no connection was tried (control)', async () => {
    const f = fakeIo(await project(), { DEBUG: '1' });

    await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f);

    expect(f.stderr()).not.toContain(TURN_OFF_HINT);
  });
});

describe('ending the command', () => {
  // Ctrl-C, the signal of a command's time limit, and a terminal that is closed
  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    '%s during the read closes the tab, saves nothing, exits 1 and listens no more, so a second signal ends the process',
    async (signal) => {
      const cwd = await project();
      const chrome = fakeChrome({ hangAt: 'navigate' });
      const f = fakeIo(cwd);
      const listening = () => (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map((name) => process.listeners(name));
      const before = listening();
      const own = process.listeners(signal);
      const done = run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect }, f);
      await expect.poll(() => chrome.log.sent.some((c) => c.method === 'Page.navigate'), { timeout: EVENT_WAIT_MS }).toBe(true);
      const added = process.listeners(signal).filter((listener) => !own.includes(listener));
      expect(added).toHaveLength(1);

      // the listener itself, not process.emit: that would reach the test runner's own handlers too
      added[0]!(signal);

      expect(listening()).toEqual(before);
      expect(await done).toBe(1);
      expect(f.stderr()).toContain('error: interrupted; nothing saved\n');
      expect(chrome.log).toMatchObject({ pagesClosed: 1, browserClosed: 1 });
      expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
    },
  );

  // Playwright's own handlers of these two signals only close the browser and leave the process running, so the command
  // has to end the check itself (security review 3, F2)
  it.each([
    ['SIGINT', 'no file'],
    ['SIGTERM', 'no file'],
    ['SIGHUP', 'no file'],
    ['SIGTERM', 'a file there'],
  ] as const)('%s during the check of the new sign-in saves nothing and exits 1 (%s)', async (signal, state) => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const file = join(cwd, '.auth', 'user.json');
    if (state === 'a file there') await withOldState(cwd);
    const check = hangingCheck();
    const f = fakeIo(cwd);
    const own = process.listeners(signal);
    const done = run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: afterPreflight(check.launch) }, f);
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

  it('a signal that lands while the check browser is still starting saves nothing either', async () => {
    const cwd = await project(undefined, `${ORIGIN}/app`);
    const check = hangingCheck();
    const f = fakeIo(cwd);
    const own = process.listeners('SIGTERM');
    let starting = false;
    let started = (): void => {};
    const launch = (): Promise<Browser> =>
      new Promise((resolve) => {
        starting = true;
        started = () => void check.launch().then(resolve);
      });
    const done = run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect, launch: afterPreflight(launch) }, f);
    await expect.poll(() => starting, { timeout: EVENT_WAIT_MS }).toBe(true);
    process.listeners('SIGTERM').filter((listener) => !own.includes(listener))[0]!('SIGTERM');

    started();

    expect(await done).toBe(1);
    expect(f.stderr()).toContain('error: interrupted; nothing saved\n');
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
    expect(check.log.closed).toBeGreaterThanOrEqual(1);
  });

  it('Ctrl-C after the read, while Chrome is disconnected, still saves nothing', async () => {
    const cwd = await project();
    const chrome = signedIn();
    const f = fakeIo(cwd);
    const before = process.listeners('SIGINT');
    const connect: CdpConnect = async (address) => {
      const connection = await chrome.connect(address);
      return {
        ...connection,
        close: () => {
          process.listeners('SIGINT').filter((listener) => !before.includes(listener))[0]?.('SIGINT');
          return connection.close();
        },
      };
    };

    expect(await run(['user', '--endpoint', ENDPOINT], { connect }, f)).toBe(1);

    expect(f.stderr()).toContain('error: interrupted; nothing saved\n');
    expect(f.stdout()).toBe('');
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
  });

  it('a disconnect that never ends saves, then ends the process with the exit code', async () => {
    const cwd = await project();
    const chrome = reached(signedIn().connect);
    const hung = fakeChrome({ cookies: [cookie('127.0.0.1', 'v1')], hangAt: 'close' });
    const exits: number[] = [];
    const f = fakeIo(cwd);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const connect: CdpConnect = async (address) => {
      await chrome.connect(address);
      return hung.connect(address);
    };
    const done = run(['user', '--endpoint', ENDPOINT], { connect, exit: (c) => exits.push(c) }, f);

    await chrome.called;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(await done).toBe(0);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(true);
    expect(exits).toEqual([0]);
  });

  it('a disconnect that never ends, after a state file that cannot be written, ends the process all the same', async () => {
    // a check that passes, so the write is reached: a login-path baseURL would stop at the file that is "there" first
    const cwd = await project("{ user: { storageState: 'blocked/user.json' } }", `${ORIGIN}/app`);
    await writeFile(join(cwd, 'blocked'), 'a file where the folder of the state belongs');
    const chrome = reached(fakeChrome({ cookies: [cookie('127.0.0.1', 'v1')], hangAt: 'close' }).connect);
    const exits: Array<[number, string]> = [];
    const f = fakeIo(cwd);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = run(
      ['user', '--endpoint', ENDPOINT],
      { connect: chrome.connect, launch: answering(200), exit: (c) => exits.push([c, f.stderr()]) },
      f,
    );

    await chrome.called;
    await vi.advanceTimersByTimeAsync(5_000);
    const code = await done;

    expect(code).not.toBe(0);
    // once, with the code of the command and after the error was said
    expect(exits).toEqual([[code, f.stderr()]]);
    expect(f.stderr()).toMatch(/^error: .*blocked/m);
  });

  it('without a stand-in the process is ended for real once the output is out', async () => {
    const cwd = await project();
    const chrome = reached(fakeChrome({ hangAt: 'connect' }).connect);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = run(['user', '--endpoint', ENDPOINT], { connect: chrome.connect }, fakeIo(cwd));

    await chrome.called;
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    vi.useRealTimers();

    await expect.poll(() => exit.mock.calls, { timeout: EVENT_WAIT_MS }).toEqual([[1]]);
    exit.mockRestore();
  });
});

// A browser on the default port may hand the session over with no Allow dialog, so the CLI uses it only with --default-port,
// which the skill adds after the user's yes. No socket is opened: `connect` and `addressAt` are fakes that answer by port.
describe('--default-port', () => {
  const FAKE = 45222;
  const PRODUCT = 'HeadlessChrome/143.0';
  const enoent = (): string => {
    throw Object.assign(new Error('x'), { code: 'ENOENT' });
  };
  const eperm = (): string => {
    throw Object.assign(new Error('x'), { code: 'EPERM' });
  };
  const portFile = (port: number) => (): string => `${port}\n/devtools/browser/abc\n`;
  const portOf = (address: string): number => Number(new URL(address).port);
  const refusal = (port: number): Error => new Error(`connect ECONNREFUSED 127.0.0.1:${port}`);
  /** A Chrome of the person, signed in, on `port` only; any other port refuses outright. */
  const fakeChromeOn = (port: number): CdpConnect => {
    const chrome = signedIn();
    return (address) => (portOf(address) === port ? chrome.connect(address) : Promise.reject(refusal(portOf(address))));
  };
  const refusedOn = (port: number, inner: CdpConnect): CdpConnect => (address) =>
    portOf(address) === port ? Promise.reject(refusal(port)) : inner(address);
  /** A Deny, or a Chrome that never answered: not a refusal. Any other port is a Chrome that would allow. */
  const deniedOn = (port: number, inner: CdpConnect = fakeChromeOn(FAKE)): CdpConnect => (address) =>
    portOf(address) === port ? Promise.reject(new Error('denied')) : inner(address);
  /** The `/json/version` lookup: a browser that names itself on the ports given, nothing to say on any other. */
  const fakeAddressAt =
    (products: Record<number, string>): AddressAt =>
    async (origin) => {
      const port = portOf(origin);
      const product = products[port];
      return product === undefined ? {} : { ws: `ws://127.0.0.1:${port}/devtools/browser/x`, product };
    };
  const refusingAddressAt: AddressAt = async (origin) => {
    throw refusal(portOf(origin));
  };
  /** `auth from-chrome user`, with every port the fakes answer on recorded: `asked` for connections, `addressesAsked` for lookups. */
  async function fromChrome(input: {
    defaultPortFlag?: boolean;
    endpoint?: string;
    readFile?: (path: string) => string;
    addressAt?: AddressAt;
    connect?: CdpConnect;
  }) {
    const { addressAt = fakeAddressAt({ [FAKE]: PRODUCT }), connect = fakeChromeOn(FAKE) } = input;
    const f = fakeIo(await project(), { HOME: '/h', SMOKEJUMPER_LOG_DIR: await makeTempDir('sj-auth-logs-') });
    f.io.platform = 'darwin';
    const asked: string[] = [];
    const addressesAsked: string[] = [];
    const args = ['user', ...(input.endpoint ? ['--endpoint', input.endpoint] : []), ...(input.defaultPortFlag ? ['--default-port'] : [])];
    const code = await run(
      args,
      {
        readFile: input.readFile,
        defaultPort: FAKE,
        exit: () => {},
        connect: (address) => {
          asked.push(address);
          return connect(address);
        },
        addressAt: (origin) => {
          addressesAsked.push(origin);
          return addressAt(origin);
        },
      },
      f,
    );
    return { code, asked, addressesAsked, stderr: f.stderr() };
  }

  it('without --default-port a missing port file exits 1, names the flag, and asks no port', async () => {
    const r = await fromChrome({ readFile: enoent });

    expect(r.code).toBe(1);
    expect(r.stderr).toContain(
      'DevToolsActivePort was not found. If a browser with remote debugging listens on port 45222, ask the user, then run again with --default-port',
    );
    expect(r.asked).toEqual([]);
    expect(r.addressesAsked).toEqual([]);
  });

  it('with --default-port a missing port file uses the default port and says what will happen, not that Chrome will ask', async () => {
    const r = await fromChrome({ defaultPortFlag: true, readFile: enoent });

    expect(r.code).toBe(0);
    expect(r.asked.map((a) => new URL(a).port)).toEqual(['45222']);
    expect(r.stderr).toContain(
      'Chrome: using port 45222 (DevToolsActivePort was not found): HeadlessChrome/143.0. This browser may show no Allow dialog; the copy starts now.',
    );
    expect(r.stderr).not.toContain(ALLOW_PROMPT);
  });

  it('with --default-port an unreadable port file uses the default port', async () => {
    const r = await fromChrome({ defaultPortFlag: true, readFile: eperm });

    expect(r.stderr).toContain('(DevToolsActivePort could not be read)');
    expect(r.code).toBe(0);
  });

  it('without --default-port an unreadable port file does not send the agent to 9222 by a typed --endpoint', async () => {
    const r = await fromChrome({ readFile: eperm });

    expect(r.code).toBe(1);
    expect(r.stderr).toContain('--default-port');
    expect(r.stderr).not.toContain('--endpoint');
    expect(r.stderr).not.toContain('usually 9222');
    expect(r.asked).toEqual([]);
  });

  it('with --default-port and no HOME there is no port file to read, which counts as missing', async () => {
    const f = fakeIo(await project(), {});
    const asked: string[] = [];

    const code = await run(
      ['user', '--default-port'],
      {
        defaultPort: FAKE,
        addressAt: fakeAddressAt({ [FAKE]: PRODUCT }),
        connect: (address) => (asked.push(address), fakeChromeOn(FAKE)(address)),
      },
      f,
    );

    expect(code).toBe(0);
    expect(f.stderr()).toContain('(DevToolsActivePort was not found)');
    expect(asked.map((a) => new URL(a).port)).toEqual(['45222']);
  });

  it('with --default-port a refused port of the file gives one more connection, at the default port, and says why', async () => {
    const r = await fromChrome({
      defaultPortFlag: true,
      readFile: portFile(51111),
      connect: refusedOn(51111, fakeChromeOn(FAKE)),
    });

    expect(r.asked.map((a) => new URL(a).port)).toEqual(['51111', '45222']);
    expect(r.code).toBe(0);
    // the port file's Chrome was asked first, so its prompt was printed; the line after it says that no dialog is coming
    expect(r.stderr).toContain(
      'Chrome: nothing listens on port 51111 from DevToolsActivePort, so no Allow dialog is coming from it; using port 45222: HeadlessChrome/143.0. This browser may show no Allow dialog; the copy starts now.',
    );
    expect(r.stderr.indexOf(ALLOW_PROMPT)).toBeLessThan(r.stderr.indexOf('so no Allow dialog is coming from it'));
  });

  it('without --default-port a refused port of the file is final, and the hint names the flag', async () => {
    const r = await fromChrome({ readFile: portFile(51111), connect: refusedOn(51111, fakeChromeOn(FAKE)) });

    expect(r.asked.map((a) => new URL(a).port)).toEqual(['51111']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`error: ${CHROME_NOT_OPEN}\nIf a browser with remote debugging listens on port 45222, ask the user, then run again with --default-port`);
    expect(r.addressesAsked).toEqual([]);
  });

  it('a refused port of the file that is the default port is final, even with --default-port', async () => {
    const r = await fromChrome({ defaultPortFlag: true, readFile: portFile(FAKE), connect: refusedOn(FAKE, fakeChromeOn(FAKE)) });

    expect(r.asked).toHaveLength(1);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(CHROME_NOT_OPEN);
    expect(r.stderr).not.toContain('--default-port');
  });

  it('does not try another port after a Deny, even with --default-port', async () => {
    const r = await fromChrome({ defaultPortFlag: true, readFile: portFile(51111), connect: deniedOn(51111) });

    expect(r.asked).toHaveLength(1);
    expect(r.code).toBe(1);
    expect(r.stderr).not.toContain('using port');
  });

  // A silence is not a refusal: the first Allow dialog may still be on screen, so a second WebSocket must never open.
  it('does not try another port after a timeout, even with --default-port', async () => {
    const asked: string[] = [];
    const exits: number[] = [];
    // the port of the file never answers; any other port is a Chrome that would allow
    const silentOn51111 = reached((address) => (portOf(address) === 51111 ? new Promise<never>(() => {}) : fakeChromeOn(FAKE)(address)));
    const f = fakeIo(await project(), { HOME: '/h', SMOKEJUMPER_LOG_DIR: await makeTempDir('sj-auth-logs-') });
    f.io.platform = 'darwin';
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let settled = false;
    const done = run(
      ['user', '--default-port'],
      {
        readFile: portFile(51111),
        defaultPort: FAKE,
        addressAt: fakeAddressAt({ [FAKE]: PRODUCT }),
        exit: (code) => exits.push(code),
        connect: (address) => (asked.push(address), silentOn51111.connect(address)),
      },
      f,
    );
    void done.then(() => (settled = true));

    await silentOn51111.called;
    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await done).toBe(1);
    // positive control: it timed out waiting for the first port (the Allow dialog), not for lack of a second one to try
    expect(f.stderr()).toContain(`error: Chrome did not allow the connection; nothing saved\n${NO_ANSWER}`);
    expect(asked.map((a) => new URL(a).port)).toEqual(['51111']);
    expect(f.stderr()).not.toContain('using port');
    expect(exits).toEqual([1]);
  });

  it('does not try another port when --endpoint was typed, even with --default-port', async () => {
    const r = await fromChrome({
      defaultPortFlag: true,
      endpoint: 'ws://127.0.0.1:51111/devtools/browser',
      connect: refusedOn(51111, fakeChromeOn(FAKE)),
    });

    expect(r.asked).toHaveLength(1);
    expect(r.code).toBe(1);
  });

  it('a default port that answers nothing exits 1 with Chrome not open, and no connection is made', async () => {
    const r = await fromChrome({ defaultPortFlag: true, readFile: enoent, addressAt: refusingAddressAt });

    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`error: ${CHROME_NOT_OPEN}\n`);
    expect(r.asked).toEqual([]);
    expect(r.stderr).not.toContain('using port');
  });

  // A typed --endpoint on a port that answers /json/version is a browser started with --remote-debugging-port: it copies the
  // session with no Allow dialog, so the line before the copy must not promise one (D323).
  const typedNoDialog = `Chrome: --endpoint answers at 127.0.0.1:${FAKE}: ${PRODUCT}. This browser may show no Allow dialog; the copy starts now.`;
  it.each([
    ['a bare port', String(FAKE)],
    ['an http address', `http://127.0.0.1:${FAKE}`],
    ['a ws address with no browser id', `ws://127.0.0.1:${FAKE}/devtools/browser`],
  ])('a typed --endpoint (%s) that names its browser says no Allow dialog is coming, not "Chrome will ask"', async (_form, endpoint) => {
    const r = await fromChrome({ endpoint });

    expect(r.code).toBe(0);
    expect(r.stderr).toContain(typedNoDialog);
    expect(r.stderr).not.toContain(ALLOW_PROMPT);
    expect(r.asked.map((a) => new URL(a).port)).toEqual([String(FAKE)]);
  });

  it('a typed --endpoint whose port gives no address over http is the toggle: Chrome will ask, as before (control)', async () => {
    const r = await fromChrome({ endpoint: String(FAKE), addressAt: fakeAddressAt({}) });

    expect(r.code).toBe(0);
    expect(r.stderr).toContain(ALLOW_PROMPT);
    expect(r.stderr).not.toContain('no Allow dialog');
  });

  // A browser id in the address is what a --remote-debugging-port browser publishes at /json/version: an agent that read it
  // there connects straight to it, with no dialog. The line asks /json/version of the same host and port for the line only;
  // the connection stays one WebSocket to the typed address.
  const ID_ENDPOINT = `ws://127.0.0.1:${FAKE}/devtools/browser/abc`;
  const UNKNOWN = `Chrome: --endpoint at 127.0.0.1:${FAKE}: This browser did not say whether it shows an Allow dialog; the copy starts now.`;

  it('a typed --endpoint with a browser id on a port that names its browser says no Allow dialog is coming, and connects once to the typed address', async () => {
    const r = await fromChrome({ endpoint: ID_ENDPOINT });

    expect(r.code).toBe(0);
    expect(r.stderr).toContain(typedNoDialog);
    expect(r.stderr).not.toContain(ALLOW_PROMPT);
    expect(r.addressesAsked).toEqual([`http://127.0.0.1:${FAKE}`]);
    expect(r.asked).toEqual([ID_ENDPOINT]);
  });

  it('a typed --endpoint with a browser id whose port gives no address over http is the toggle: Chrome will ask (control)', async () => {
    const r = await fromChrome({ endpoint: ID_ENDPOINT, addressAt: fakeAddressAt({}) });

    expect(r.code).toBe(0);
    expect(r.stderr).toContain(ALLOW_PROMPT);
    expect(r.stderr).not.toContain('no Allow dialog');
    expect(r.asked).toEqual([ID_ENDPOINT]);
  });

  it('a typed --endpoint with a browser id that cannot be asked does not promise a dialog, and the copy goes on to the typed address', async () => {
    const r = await fromChrome({ endpoint: ID_ENDPOINT, addressAt: refusingAddressAt });

    expect(r.code).toBe(0);
    expect(r.stderr).toContain(UNKNOWN);
    expect(r.stderr).not.toContain(ALLOW_PROMPT);
    expect(r.asked).toEqual([ID_ENDPOINT]);
  });

  // A program on the typed port that names a Chrome it is not (F7): every other form refuses its answer at the connect, and
  // the form with a browser id does too, before the WebSocket opens, so the session never passes through that program (B8).
  it.each([
    ['another port', (port: number) => `ws://127.0.0.1:${port + 1}/devtools/browser/x`, NOT_THE_PORT_ASKED],
    ['another host', (port: number) => `ws://203.0.113.9:${port}/devtools/browser/x`, NOT_LOCAL],
  ])('a typed --endpoint with a browser id whose port answers with %s is refused before any connection, and no dialog is promised', async (_why, named, why) => {
    const addressAt: AddressAt = async (origin) => ({ ws: named(portOf(origin)), product: PRODUCT });
    const r = await fromChrome({ endpoint: ID_ENDPOINT, addressAt });

    expect(r.code).toBe(1);
    expect(r.asked).toEqual([]);
    expect(r.stderr).toBe(`error: ${why}; nothing saved\n`);
  });

  // The same program reached through the other forms is refused at the connect, as it was; nothing is promised there either.
  it.each([
    ['a bare port', String(FAKE)],
    ['an http address', `http://127.0.0.1:${FAKE}`],
  ])('a typed --endpoint (%s) whose port answers with another port is refused and promises no dialog', async (_form, endpoint) => {
    const addressAt: AddressAt = async (origin) => ({ ws: `ws://127.0.0.1:${portOf(origin) + 1}/devtools/browser/x`, product: PRODUCT });
    const r = await fromChrome({ endpoint, addressAt });

    expect(r.code).toBe(1);
    expect(r.asked).toEqual([]);
    expect(r.stderr).toBe(`error: ${NOT_THE_PORT_ASKED}; nothing saved\n`);
  });

  // An answer that cannot be read is not the toggle's answer with no address (B3): nothing says a dialog follows.
  const unreadableAddressAt: AddressAt = async () => ({ unreadable: true });

  it.each([
    ['a bare port', String(FAKE)],
    ['an http address', `http://127.0.0.1:${FAKE}`],
    ['a ws address with no browser id', `ws://127.0.0.1:${FAKE}/devtools/browser`],
    ['a ws address with a browser id', ID_ENDPOINT],
  ])('a typed --endpoint (%s) whose /json/version cannot be read does not promise a dialog', async (_form, endpoint) => {
    const r = await fromChrome({ endpoint, addressAt: unreadableAddressAt });

    expect(r.stderr).toContain(`${UNKNOWN}\n`);
    expect(r.stderr).not.toContain(ALLOW_PROMPT);
    expect(r.stderr).not.toContain('no Allow dialog');
  });

  it('a typed --endpoint (a ws address with a browser id) whose /json/version cannot be read still copies from the typed address', async () => {
    const r = await fromChrome({ endpoint: ID_ENDPOINT, addressAt: unreadableAddressAt });

    expect(r.code).toBe(0);
    expect(r.asked).toEqual([ID_ENDPOINT]);
  });

  it('a typed --endpoint where nothing listens does not promise a dialog, and then says that Chrome is not open', async () => {
    const r = await fromChrome({ endpoint: String(FAKE), addressAt: refusingAddressAt, connect: refusedOn(FAKE, fakeChromeOn(FAKE)) });

    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`${UNKNOWN}\n`);
    expect(r.stderr).not.toContain(ALLOW_PROMPT);
    expect(r.stderr).toContain(`error: ${CHROME_NOT_OPEN}`);
  });

  it('a typed --endpoint prints the browser name cut, redacted and on one line, as --default-port does', async () => {
    const product = `Evil/1\n::error::boo https://ci:pw@host/x ${'x'.repeat(500)}`;
    const r = await fromChrome({ endpoint: String(FAKE), addressAt: fakeAddressAt({ [FAKE]: product }) });

    expect(r.stderr).toContain('Evil/1 ::error::boo');
    expect(r.stderr).not.toContain('pw@');
    expect(r.stderr).not.toContain('\n::error::boo');
    expect(r.stderr).not.toContain('x'.repeat(81));
  });

  it('a product name from the browser is cut and never printed raw past 80 characters', async () => {
    const r = await fromChrome({ defaultPortFlag: true, readFile: enoent, addressAt: fakeAddressAt({ [FAKE]: 'x'.repeat(500) }) });

    expect(r.stderr).toContain('x'.repeat(80));
    expect(r.stderr).not.toContain('x'.repeat(81));
  });

  it('a product name has its secrets redacted and its line breaks removed', async () => {
    const product = 'Evil/1\n::error::boo https://ci:pw@host/x';
    const r = await fromChrome({ defaultPortFlag: true, readFile: enoent, addressAt: fakeAddressAt({ [FAKE]: product }) });

    expect(r.stderr).not.toContain('pw@');
    expect(r.stderr).not.toContain('\n::error::boo');
    expect(r.stderr).toContain('Evil/1 ::error::boo');
  });
});

describe('auth in the program', () => {
  it('an unknown flag exits 2 and lists the accepted ones', async () => {
    const f = fakeIo(await project());

    expect(await runCli(['auth', 'from-chrome', 'user', '--bogus'], f.io)).toBe(2);

    expect(f.stderr()).toContain(
      'accepted options for auth from-chrome: --origin <origin>, --endpoint <address>, --default-port, --base-url <url>, -V, --version, --config <file>, --cwd <dir>, --quiet, --verbose',
    );
  });

  it('auth alone exits 0 and prints the group help', async () => {
    const f = fakeIo(await project());

    expect(await runCli(['auth'], f.io)).toBe(0);

    expect(f.stdout() + f.stderr()).toMatch(/Usage: smokejumper auth[\s\S]*from-chrome[\s\S]*login/);
  });

  it('an unknown subcommand exits 2 and lists the accepted ones', async () => {
    const f = fakeIo(await project());

    expect(await runCli(['auth', 'nope'], f.io)).toBe(2);

    expect(f.stderr()).toContain('accepted commands for auth: from-chrome, login');
  });
});

describe('auth from-chrome outcome facts', () => {
  it('a saved sign-in sets the name and saved', async () => {
    const f = fakeIo(await project());

    const code = await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f);

    expect(code).toBe(0);
    expect(f.invocation.facts).toEqual({ name: 'user', saved: true });
  });

  it('a Chrome with nothing of the kept origins saves nothing: the name is set and saved is not', async () => {
    const f = fakeIo(await project());

    const code = await run(['user', '--endpoint', ENDPOINT], { connect: fakeChrome({ cookies: [] }).connect }, f);

    expect(code).toBe(1);
    expect(f.invocation.facts).toEqual({ name: 'user' });
  });
});
