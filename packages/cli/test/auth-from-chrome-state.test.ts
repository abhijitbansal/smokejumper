// `auth from-chrome` against a fake CDP connection. The real CDP browser is in auth-from-chrome.browser.test.ts.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readlink, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CommanderError } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { ALLOW_PROMPT, CHROME_NOT_OPEN, ENDPOINT_HINT, NO_ANSWER } from '../src/auth/chrome-attach';
import { ORIGIN_RULE } from '../src/auth/state';
import { BROWSER_WS_REFUSAL, DEBUG_REFUSAL, TURN_OFF_HINT } from '../src/commands/auth';
import { fakeChrome } from './fake-chrome';
import { fakeIo } from './fake-io';
import { ORIGIN, ENDPOINT, MARKER, OLD, signedIn, HINT_9222, UNREADABLE_REASON, project, withOldState, reading, noBrowser, run, reached, unreachable, answering } from './auth-from-chrome-shared';

afterEach(() => {
  vi.useRealTimers();
});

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
    const cwd = await project({ user: { storageState: 'a.json' }, admin: { storageState: 'b.json' } });
    const chrome = fakeChrome();
    const f = fakeIo(cwd);

    expect(await run(['nope'], { connect: chrome.connect }, f)).toBe(2);

    expect(f.stderr()).toBe('error: unknown auth state "nope"; accepted names (config.auth keys): user, admin\n');
    expect(chrome.log.addresses).toEqual([]);
  });

  it('the listed keys do not print one that looks like a key and its value', async () => {
    const f = fakeIo(await project({ 'user:S3CRETVALUE': { storageState: 'a.json' }, admin: { storageState: 'b.json' } }));

    expect(await run(['nope'], {}, f)).toBe(2);

    expect(f.stderr()).toBe('error: unknown auth state "nope"; accepted names (config.auth keys): (not shown), admin (a name with a space, ":" or "=" may hold a secret)\n');
  });

  it('a name that is only a property of every object is no key', async () => {
    const f = fakeIo(await project());

    expect(await run(['constructor'], {}, f)).toBe(2);

    expect(f.stderr()).toBe('error: unknown auth state "constructor"; accepted names (config.auth keys): user\n');
  });

  it('no auth configured says so', async () => {
    const f = fakeIo(await project({}));

    expect(await run(['user'], {}, f)).toBe(2);

    expect(f.stderr()).toBe('error: unknown auth state "user"; accepted names (config.auth keys): (none configured)\n');
  });

  it('no config exits 2', async () => {
    const cwd = await makeTempDir('sj-auth-');
    const f = fakeIo(cwd);

    expect(await run(['user'], {}, f)).toBe(2);

    expect(f.stderr()).toBe(
      `error: no smokejumper.config.yaml found in ${cwd}. Create one with: smokejumper init\n`,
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
