// `auth from-chrome` against a fake CDP connection. The real CDP browser is in auth-from-chrome.browser.test.ts.

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { ALLOW_PROMPT, CHROME_NOT_OPEN, NO_ANSWER, NOT_LOCAL, NOT_THE_PORT_ASKED, type AddressAt, type CdpConnect } from '../src/auth/chrome-attach';
import { TURN_OFF_HINT } from '../src/commands/auth';
import { runCli } from '../src/program';
import { fakeChrome } from './fake-chrome';
import { fakeIo } from './fake-io';
import { hangingCheck } from './hanging-check';
import { ORIGIN, ENDPOINT, EVENT_WAIT_MS, OLD, cookie, signedIn, project, withOldState, run, reached, answering, afterPreflight } from './auth-from-chrome-shared';

afterEach(() => {
  vi.useRealTimers();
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
