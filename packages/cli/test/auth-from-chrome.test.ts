// `auth from-chrome` against a fake CDP connection. The real CDP browser is in auth-from-chrome.browser.test.ts.

import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Browser } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALLOW_PROMPT } from '../src/auth/chrome-attach';
import { DEBUG_REFUSAL, TURN_OFF_HINT, type AuthDeps } from '../src/commands/auth';
import { fakeChrome } from './fake-chrome';
import { fakeIo } from './fake-io';
import { hangingCheck } from './hanging-check';
import { ORIGIN, ENDPOINT, MARKER, EVENT_WAIT_MS, OLD, cookie, signedIn, project, withOldState, reading, SKIPPED, NO_ANSWER_LINE, run, visiting, landingAt, countingLoads, stoppedAtLogout, unreachable } from './auth-from-chrome-shared';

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
    const cwd = await project({ user: { storageState: '.auth/user.json', setup: 'missing.ts' } });

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, fakeIo(cwd))).toBe(0);
  });

  it('a state file path with folders that do not exist is created', async () => {
    const cwd = await project({ user: { storageState: 'deep/er/user.json' } });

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
      `warning: saved, but the sign-in at ${ORIGIN} was NOT confirmed: baseURL redirects to a logout or delete path, or to an address that crawl.excludeQuery names, which a check with a saved sign-in never requests (exit 3)\n`,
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
      `error: could not confirm the sign-in for ${ORIGIN} (baseURL redirects to a logout or delete path, or to an address that crawl.excludeQuery names, which is never requested), so .auth/user.json was left as it was: give --base-url a page behind the sign-in that does not, or delete the file; nothing saved\n`,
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

describe('auth from-chrome outcome facts', () => {
  it('a saved sign-in sets the name and saved', async () => {
    const f = fakeIo(await project());

    const code = await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f);

    expect(code).toBe(0);
    expect(f.invocation.facts).toEqual({ name: 'user', saved: true, specs: 0 });
  });

  it('a saved sign-in counts the specs that use it, which the hint to run them needs (M10 b, H10): a spec with no auth, or with another, is not one', async () => {
    const cwd = await project();
    await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(cwd, 'smokejumper', 'specs', 'specs.yaml'), 'about:\n  route: /about\n  purpose: Who we are\n  status: draft\n');
    await writeFile(join(cwd, 'smokejumper', 'specs', 'staff.yaml'), 'staff:\n  route: /staff\n  purpose: Staff only\n  status: draft\n  auth: staff\n');
    await writeFile(join(cwd, 'smokejumper', 'specs', 'dash.yaml'), 'dash:\n  route: /dash\n  purpose: The dashboard\n  status: draft\n  auth: user\n');
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f)).toBe(0);

    expect(f.invocation.facts).toEqual({ name: 'user', saved: true, specs: 1 });
  });

  it('a saved sign-in has no count when a spec cannot be read, so the hint to run is not offered (H10)', async () => {
    const cwd = await project();
    await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
    await writeFile(join(cwd, 'smokejumper', 'specs', 'broken.yaml'), 'bad:\n  route: no slash\n  status: nonsense\n');
    const f = fakeIo(cwd);

    expect(await run(['user', '--endpoint', ENDPOINT], { connect: signedIn().connect }, f)).toBe(0);

    expect(f.invocation.facts).toEqual({ name: 'user', saved: true, specs: null });
  });

  it('a Chrome with nothing of the kept origins saves nothing: the name is set and saved is not', async () => {
    const f = fakeIo(await project());

    const code = await run(['user', '--endpoint', ENDPOINT], { connect: fakeChrome({ cookies: [] }).connect }, f);

    expect(code).toBe(1);
    expect(f.invocation.facts).toEqual({ name: 'user' });
  });
});
