// The folder and endpoint lookup, and the import against a fake CDP connection (ported from make-demo).
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fc, it as prop } from '@fast-check/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import {
  ALLOW_PROMPT,
  CHROME_NOT_OPEN,
  CHROME_PORT_UNREADABLE,
  ChromeNotOpen,
  chromeUserDataDir,
  cookiesOf,
  endpointOf,
  ENDPOINT_HINT,
  EndpointError,
  importFromChrome,
  NO_ANSWER,
  NOT_ALLOWED,
  NothingSaved,
  PortFileUnreadable,
  readActivePort,
  READ_TOO_SLOW,
  type CdpConnect,
} from '../src/auth/chrome-attach';
import { fakeChrome, type FakeChromeOptions, type FakeCookie, type FakeStage } from './fake-chrome';

const ORIGIN = 'https://app.example.test';
const OTHER = 'https://auth.example.test';
const ENDPOINT = 'ws://127.0.0.1:1/devtools/browser/x';
const MARKER = 'SJ-MARKER-7f3a9c';
/** How long a poll waits for a command or a state of a fake: vitest's default of 1 s is too short for a loaded CI runner. */
const EVENT_WAIT_MS = 10_000;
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

/** importFromChrome against a connection, with the fields a test changes. */
const run = (connect: CdpConnect, origins: readonly string[] = [ORIGIN]) =>
  importFromChrome({ connect, endpoint: ENDPOINT, origins });

/** The rejection of `promise` as a value; a promise that resolves fails the test. Attached at once, so fake timers can advance. */
function rejectionOf(promise: Promise<unknown>): { error: Promise<Error>; settled: () => boolean } {
  let settled = false;
  const error = promise.then(
    () => {
      settled = true;
      throw new Error('resolved instead of rejecting');
    },
    (e: Error) => {
      settled = true;
      return e;
    },
  );
  return { error, settled: () => settled };
}

const failure = (options: FakeChromeOptions) => {
  const fake = fakeChrome(options);
  return { log: fake.log, error: rejectionOf(run(fake.connect)).error };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('the lookup', () => {
  it('the fixed texts are the ones the spec gives', () => {
    expect(ALLOW_PROMPT).toBe('Chrome will ask to allow remote debugging: choose Allow.');
    expect(CHROME_NOT_OPEN).toBe(
      'Chrome is not open for this, or remote debugging is off: open chrome://inspect/#remote-debugging in Chrome 144 or later, turn it on, then run this again.',
    );
    expect(CHROME_PORT_UNREADABLE).toBe(
      "this program may not read Chrome's DevToolsActivePort (permission denied; on a Mac a privacy or security setting can do this): ask the user for the port shown at chrome://inspect/#remote-debugging (usually 9222), then run this again with --endpoint ws://127.0.0.1:<port>/devtools/browser",
    );
    expect(NO_ANSWER).toBe('no answer from Chrome: look for the Allow dialog in a Chrome window, then run this again');
    expect(ENDPOINT_HINT).toBe(
      '--endpoint is a port, or a ws:// or http:// address on this computer (127.0.0.1, localhost or [::1])',
    );
    expect(new NothingSaved(READ_TOO_SLOW).message).toBe('Chrome took too long to answer; nothing saved');
  });

  it.each([
    ['darwin', { HOME: '/Users/m' }, join('/Users/m', 'Library', 'Application Support', 'Google', 'Chrome')],
    ['linux', { HOME: '/home/m' }, join('/home/m', '.config', 'google-chrome')],
    ['win32', { LOCALAPPDATA: 'C:\\Users\\m\\AppData\\Local' }, 'C:\\Users\\m\\AppData\\Local\\Google\\Chrome\\User Data'],
    ['darwin', {}, null],
    ['darwin', { HOME: '' }, null],
    ['win32', { HOME: 'C:\\Users\\m' }, null],
  ] as const)('chromeUserDataDir on %s with %j is %j', (platform, env, expected) => {
    expect(chromeUserDataDir({ platform, env })).toBe(expected);
  });

  it.each([
    ['9222\n/devtools/browser/abc-1\n', { port: 9222, path: '/devtools/browser/abc-1' }],
    ['9222\r\n/devtools/browser/abc-1', { port: 9222, path: '/devtools/browser/abc-1' }],
    ['1\n/devtools/browser/x\n', { port: 1, path: '/devtools/browser/x' }],
    ['65535\n/devtools/browser/x\n', { port: 65535, path: '/devtools/browser/x' }],
    ['0\n/devtools/browser/x\n', null],
    ['65536\n/devtools/browser/x\n', null],
    ['abc\n/devtools/browser/x\n', null],
    ['92x2\n/devtools/browser/x\n', null],
    ['9222\n', null],
    ['9222', null],
    ['9222\n/json/version\n', null],
    ['', null],
  ])('readActivePort of %j is %j', (text, expected) => {
    expect(readActivePort('/d', () => text)).toEqual(expected);
  });

  it('readActivePort reads DevToolsActivePort of a real folder', async () => {
    const dir = await makeTempDir('sj-chrome-');
    await writeFile(join(dir, 'DevToolsActivePort'), '9222\n/devtools/browser/abc\n');

    expect(readActivePort(dir)).toEqual({ port: 9222, path: '/devtools/browser/abc' });
  });

  it.each(['EPERM', 'EACCES'])('readActivePort: a file it may not read (%s) throws PortFileUnreadable with the fixed text', (code) => {
    const failing = (): string => {
      throw Object.assign(new Error('x'), { code });
    };

    expect(() => readActivePort('/d', failing)).toThrow(PortFileUnreadable);
    expect(() => endpointOf({ dir: '/d', readFile: failing })).toThrow(CHROME_PORT_UNREADABLE);
  });

  it('readActivePort: a missing file is null (control for the test above)', () => {
    const missing = (): string => {
      throw Object.assign(new Error('x'), { code: 'ENOENT' });
    };

    expect(readActivePort('/d', missing)).toBeNull();
  });

  it.each([
    [{ endpoint: '9333', dir: null }, 'ws://127.0.0.1:9333/devtools/browser'],
    [{ endpoint: 'ws://127.0.0.1:9333/devtools/browser/x', dir: null }, 'ws://127.0.0.1:9333/devtools/browser/x'],
    [{ endpoint: 'http://localhost:9333', dir: null }, 'http://localhost:9333'],
    [{ endpoint: 'ws://[::1]:9333/devtools/browser/x', dir: null }, 'ws://[::1]:9333/devtools/browser/x'],
    [{ dir: '/d', readFile: () => '9222\n/devtools/browser/abc\n' }, 'ws://127.0.0.1:9222/devtools/browser/abc'],
    [{ dir: null }, null],
  ])('endpointOf(%j) is %j', (input, expected) => {
    expect(endpointOf(input)).toBe(expected);
  });

  it.each([
    'ws://example.test:9222/devtools/browser/x',
    'http://192.168.1.5:9222',
    'https://127.0.0.1:9222',
    'file:///etc/passwd',
    'banana',
    '',
    '0',
    '65536',
    '9222.5',
    'ws://127.0.0.1.evil.test:9222/x',
  ])('endpointOf refuses %j with the hint', (endpoint) => {
    expect(() => endpointOf({ endpoint, dir: '/d', readFile: () => '9222\n/devtools/browser/abc\n' })).toThrow(EndpointError);
    expect(() => endpointOf({ endpoint, dir: null })).toThrow(ENDPOINT_HINT);
  });
});

describe('cookiesOf', () => {
  const c = (domain: string, path = '/') => ({ name: 'sid', value: domain + path, domain, path });

  it.each([
    ['a domain cookie of the parent covers the subdomain', [c('.example.test')], [ORIGIN], ['.example.test/']],
    ['a domain cookie of the host itself is kept', [c('.app.example.test')], [ORIGIN], ['.app.example.test/']],
    ['a host-only cookie of the parent host is not kept', [c('example.test')], [ORIGIN], []],
    ['a host-only cookie of the exact host is kept', [c('app.example.test')], [ORIGIN], ['app.example.test/']],
    [
      'any path is kept',
      [c('app.example.test', '/admin'), c('.example.test', '/wp-admin')],
      [ORIGIN],
      ['app.example.test/admin', '.example.test/wp-admin'],
    ],
    [
      'another host, a lookalike suffix, a deeper host-only cookie, no domain and a lone dot are not kept',
      [c('.ample.test'), c('www.example.test'), c('x.app.example.test'), c('.other.test'), c(''), c('.')],
      [ORIGIN],
      [],
    ],
    ['there is no port rule', [c('app.example.test')], ['http://app.example.test:3000'], ['app.example.test/']],
    [
      'a cookie of any kept origin is kept',
      [c('.example.test'), c('.other.test')],
      [ORIGIN, 'https://x.other.test'],
      ['.example.test/', '.other.test/'],
    ],
    ['no origins keep nothing', [c('.example.test')], [], []],
  ])('%s', (_name, cookies, origins, kept) => {
    expect(cookiesOf(cookies, origins).map((x) => x.value)).toEqual(kept);
  });

  it.each([
    ['of the kept origin’s own site', 'https://example.test', true],
    ['of the kept host itself', 'https://app.example.test', true],
    ['set inside another site', 'https://other-site.test', false],
    ['of a lookalike of the site', 'https://ample.test', false],
    ['of the same domain over another scheme', 'http://example.test', false],
    ['with a key that is no site', 'null', false],
  ])('a partitioned cookie %s: partition %s, kept %s', (_what, partitionKey, isKept) => {
    const partitioned = { ...c('app.example.test'), partitionKey };

    expect(cookiesOf([partitioned], [ORIGIN])).toEqual(isKept ? [partitioned] : []);
  });

  const label = fc.stringMatching(/^[a-z]{2,8}$/);
  prop.prop([
    fc.record({ a: label, b: label, x: label }).filter(({ a, b, x }) => x !== a && x !== b),
    fc.shuffledSubarray([0, 1, 2, 3, 4]),
    fc.constantFrom(0, 1, 2),
    fc.nat({ max: 5 }),
  ])("cookiesOf never keeps a foreign cookie and always keeps the site's own, in any order", ({ a, b, x }, foreign, own, at) => {
    const foreignDomains = [`${b}.test`, `.${x}.test`, `${x}.${a}.${b}.test`, `.${b.slice(1)}.test`, ''];
    const ownDomains = [`${a}.${b}.test`, `.${a}.${b}.test`, `.${b}.test`];
    const mine = c(ownDomains[own] as string);
    const mixed = foreign.map((i) => c(foreignDomains[i] as string));
    mixed.splice(at, 0, mine);

    expect(cookiesOf(mixed, [`https://${a}.${b}.test`])).toEqual([mine]);
  });
});

describe('importFromChrome', () => {
  it("keeps the kept origin's cookies and storage, opens and closes one tab, and disconnects once", async () => {
    const { log, connect } = fakeChrome({
      cookies: [cookie('.example.test', 'mine'), cookie('other.test', 'theirs')],
      storage: { [ORIGIN]: [{ name: 'theme', value: 'dark' }], 'https://other.test': [{ name: 'x', value: 'y' }] },
    });

    const state = await run(connect);

    expect(state.cookies.map((x) => x.value)).toEqual(['mine']);
    expect(state.origins).toEqual([{ origin: ORIGIN, localStorage: [{ name: 'theme', value: 'dark' }] }]);
    expect(log).toMatchObject({ pagesOpened: 1, pagesClosed: 1, userTabClosed: 0, browserClosed: 1 });
  });

  it('visits each kept origin once, in order, in its one tab', async () => {
    const { log, connect } = fakeChrome({
      storage: {
        [ORIGIN]: [{ name: 'a', value: '1' }],
        [OTHER]: [{ name: 'b', value: '2' }],
        'https://third.test': [{ name: 'c', value: '3' }],
      },
    });

    const state = await run(connect, [ORIGIN, OTHER]);

    expect(log.visited).toEqual(['https://app.example.test/', 'https://auth.example.test/']);
    expect(state.origins.map((o) => o.origin)).toEqual([ORIGIN, OTHER]);
    expect(log.pagesOpened).toBe(1);
  });

  it('answers every request of its tab with an empty page', async () => {
    const { log, connect } = fakeChrome();
    await run(connect);

    log.emit('Fetch.requestPaused', { requestId: 'r1' });

    expect(log.sent.find((c) => c.method === 'Fetch.enable')?.params).toEqual({ patterns: [{ urlPattern: '*' }] });
    const answered = log.sent.filter((c) => c.method === 'Fetch.fulfillRequest');
    expect(answered.map((c) => c.params)).toEqual([
      {
        requestId: 'r1',
        responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'text/html' }],
        // the icon link keeps Chrome from asking the site for /favicon.ico, outside the tab's interception
        body: Buffer.from('<!doctype html><link rel="icon" href="data:,"><title></title>').toString('base64'),
      },
    ]);
  });

  it('answers no paused request of another session', async () => {
    const { log, connect } = fakeChrome();
    await run(connect);

    log.emit('Fetch.requestPaused', { requestId: 'theirs' }, 'another-session');

    expect(log.sent.filter((c) => c.method === 'Fetch.fulfillRequest')).toEqual([]);
  });

  it('takes no load event of another session for the load of its own tab', async () => {
    vi.useFakeTimers();
    const { connect } = fakeChrome({ loadsFrom: 'another-session' });
    const { error } = rejectionOf(run(connect));

    await vi.advanceTimersByTimeAsync(30_000);

    expect((await error).message).toBe('Chrome took too long to answer; nothing saved');
  });

  it('an answer to a request that the closing tab no longer wants raises nothing', async () => {
    const { log, connect } = fakeChrome({ failAt: 'fulfill', failWith: `Protocol error cookie=${MARKER}` });
    await run(connect);

    // an unhandled rejection here fails the whole run of this file
    log.emit('Fetch.requestPaused', { requestId: 'late' });
    await new Promise((done) => setImmediate(done));

    expect(log.sent.filter((c) => c.method === 'Fetch.fulfillRequest')).toHaveLength(1);
  });

  it('attaches to the tab it opened and to no other, and bypasses service workers before its first visit', async () => {
    const { log, connect } = fakeChrome();

    await run(connect);

    const sent = log.sent.map((c) => c.method);
    expect(sent.filter((method) => method.startsWith('Target.'))).toEqual([
      'Target.createTarget',
      'Target.attachToTarget',
      'Target.closeTarget',
    ]);
    expect(log.sent.find((c) => c.method === 'Target.attachToTarget')?.params).toEqual({ targetId: 'tab-of-the-read', flatten: true });
    expect(sent.indexOf('Network.setBypassServiceWorker')).toBeLessThan(sent.indexOf('Page.navigate'));
  });

  it('counts an origin whose page says it is another one as not read, and files nothing under it', async () => {
    const entry = [{ name: 'a', value: '1' }];
    const { connect } = fakeChrome({
      storage: { [ORIGIN]: entry, [OTHER]: entry },
      movedTo: { [OTHER]: 'https://elsewhere.test' },
    });

    const state = await run(connect, [ORIGIN, OTHER]);

    expect(state.origins.map((o) => o.origin)).toEqual([ORIGIN]);
    expect(state.unread).toBe(1);
  });

  it('gives a partitioned cookie the shape of a Playwright storage state', async () => {
    const partitionKey = { topLevelSite: 'https://example.test', hasCrossSiteAncestor: false };
    const { connect } = fakeChrome({ cookies: [{ ...cookie('.example.test', 'p'), partitionKey }] });

    const state = await run(connect);

    expect(state.cookies).toEqual([
      { ...cookie('.example.test', 'p'), partitionKey: 'https://example.test', _crHasCrossSiteAncestor: false },
    ]);
  });

  it('leaves out a cookie whose partition cannot be named, and keeps one marked as not so', async () => {
    const { connect } = fakeChrome({
      cookies: [
        { ...cookie('.example.test', 'opaque'), partitionKeyOpaque: true },
        { ...cookie('.example.test', 'plain'), partitionKeyOpaque: false },
      ],
    });

    const state = await run(connect);

    expect(state.cookies).toEqual([cookie('.example.test', 'plain')]);
  });

  // a Chrome that sends the key in another shape than {topLevelSite, hasCrossSiteAncestor}: kept as an ordinary cookie of its
  // host, it would be sent to a site it was never set for (F6, third security review of auth)
  it.each([
    ['a string', 'https://example.test'],
    ['an object with no topLevelSite', { hasCrossSiteAncestor: false }],
    ['an object with a topLevelSite that is not a string', { topLevelSite: 7, hasCrossSiteAncestor: false }],
    ['null', null],
  ])('leaves out a cookie whose partition key is %s, and keeps the one beside it that has none', async (_shape, partitionKey) => {
    const { connect } = fakeChrome({
      cookies: [
        { ...cookie('.example.test', 'odd'), partitionKey } as unknown as FakeCookie,
        cookie('.example.test', 'plain'),
      ],
    });

    const state = await run(connect);

    expect(state.cookies).toEqual([cookie('.example.test', 'plain')]);
  });

  it('leaves out an origin with no storage', async () => {
    const { connect } = fakeChrome({ storage: { [ORIGIN]: [{ name: 'a', value: '1' }] } });

    const state = await run(connect, [ORIGIN, OTHER]);

    expect(state.origins.map((o) => o.origin)).toEqual([ORIGIN]);
  });

  it('leaves out an origin whose storage cannot be read, and still resolves', async () => {
    const { connect } = fakeChrome({ storage: { [ORIGIN]: [{ name: 'a', value: '1' }] }, failAt: 'evaluate' });

    const state = await run(connect);

    expect(state.origins).toEqual([]);
    expect(state.unread).toBe(1);
  });

  it('connects to the address it was given', async () => {
    const { log, connect } = fakeChrome();

    await run(connect);

    expect(log.addresses).toEqual([ENDPOINT]);
  });

  it.each([
    ['its message says so', Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), {})],
    ['its code says so', Object.assign(new Error('x'), { code: 'ECONNREFUSED' })],
    // Node gives one error for the attempts on every address of a name; its own code is that of the first attempt
    ['the error of several attempts holds the codes only', new AggregateError([{ code: 'ECONNREFUSED' }, { code: 'ECONNREFUSED' }])],
    [
      'only the second of the attempts was refused',
      Object.assign(new AggregateError([{ code: 'EADDRNOTAVAIL' }, { code: 'ECONNREFUSED' }]), { code: 'EADDRNOTAVAIL' }),
    ],
  ])('a refused connection is ChromeNotOpen when %s', async (_how, refusal) => {
    const error = await rejectionOf(run(() => Promise.reject(refusal))).error;

    expect(error).toBeInstanceOf(ChromeNotOpen);
    expect(error.message).toBe(CHROME_NOT_OPEN);
  });

  it('any other connect error is NothingSaved, not pending', async () => {
    const error = await failure({ failAt: 'connect', failWith: 'socket hang up' }).error;

    expect(error).toBeInstanceOf(NothingSaved);
    expect(error.message).toBe('Chrome did not allow the connection; nothing saved');
    expect((error as NothingSaved).pending).toBe(false);
  });

  it('a connect that never answers ends at timeoutMs, pending, and not before', async () => {
    vi.useFakeTimers();
    const { error, settled } = rejectionOf(run(fakeChrome({ hangAt: 'connect' }).connect));

    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(settled()).toBe(true);
    expect((await error).message).toBe(`${NOT_ALLOWED}; nothing saved`);
    expect(((await error) as NothingSaved).pending).toBe(true);
  });

  it('a browser that answers after the time ran out is disconnected and never read', async () => {
    vi.useFakeTimers();
    const { log, connect } = fakeChrome();
    let release = (): void => {};
    const late: CdpConnect = (address) =>
      new Promise((resolve) => {
        release = () => resolve(connect(address));
      });
    const { error } = rejectionOf(run(late));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await error).toBeInstanceOf(NothingSaved);

    release();
    await vi.advanceTimersByTimeAsync(0);

    expect(log).toMatchObject({ browserClosed: 1, pagesOpened: 0, visited: [] });
  });

  it('a navigation that never ends is cut at readTimeoutMs, with the tab closed and Chrome disconnected', async () => {
    vi.useFakeTimers();
    const { log, connect } = fakeChrome({ hangAt: 'navigate' });
    const { error, settled } = rejectionOf(run(connect));

    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(settled()).toBe(true);
    expect((await error).message).toBe('Chrome took too long to answer; nothing saved');
    expect(log).toMatchObject({ pagesClosed: 1, userTabClosed: 0, browserClosed: 1 });
  });

  it('a tab that opens just after the limit is closed before Chrome is disconnected, and is not used', async () => {
    vi.useFakeTimers();
    const { log, connect } = fakeChrome({ hangAt: 'createTarget' });
    const { error, settled } = rejectionOf(run(connect));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(log).toMatchObject({ browserClosed: 0, pagesClosed: 0 });

    log.openHeldTab();
    await vi.advanceTimersByTimeAsync(0);

    expect(settled()).toBe(true);
    expect((await error).message).toBe('Chrome took too long to answer; nothing saved');
    expect(log).toMatchObject({ pagesOpened: 1, pagesClosed: 1, visited: [], browserClosed: 1 });
  });

  it('a tab that has not opened 5 seconds after the limit is given up, and Chrome is disconnected', async () => {
    vi.useFakeTimers();
    const { log, connect } = fakeChrome({ hangAt: 'createTarget' });
    const { error, settled } = rejectionOf(run(connect));

    await vi.advanceTimersByTimeAsync(34_999);
    expect(settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect((await error).message).toBe('Chrome took too long to answer; nothing saved');
    expect(log).toMatchObject({ pagesOpened: 0, pagesClosed: 0, browserClosed: 1 });
  });

  it.each([
    ['createTarget', 'Chrome did not open a tab for the page; nothing saved'],
    ['attach', 'Chrome could not be read; nothing saved'],
    ['intercept', 'Chrome could not be read; nothing saved'],
    ['navigate', 'the page did not open in Chrome; nothing saved'],
    ['cookies', 'Chrome could not be read; nothing saved'],
  ] as const)('a failure at %s gives its fixed sentence and still disconnects', async (failAt, message) => {
    const { log, error } = failure({ failAt });

    expect((await error).message).toBe(message);
    expect(log.browserClosed).toBe(1);
    expect(log.pagesClosed).toBe(log.pagesOpened);
  });

  it('an interrupt during the read closes the tab and disconnects', async () => {
    const { log, connect } = fakeChrome({ hangAt: 'navigate' });
    const interrupt = new AbortController();
    const { error } = rejectionOf(importFromChrome({ connect, endpoint: ENDPOINT, origins: [ORIGIN], signal: interrupt.signal }));
    await expect.poll(() => log.sent.some((c) => c.method === 'Page.navigate'), { timeout: EVENT_WAIT_MS }).toBe(true);

    interrupt.abort();

    expect((await error).message).toBe('interrupted; nothing saved');
    expect(log).toMatchObject({ pagesClosed: 1, userTabClosed: 0, browserClosed: 1 });
  });

  it('an interrupt while Chrome has not answered gives up, with the connection still open', async () => {
    const { log, connect } = fakeChrome({ hangAt: 'connect' });
    const interrupt = new AbortController();
    const { error } = rejectionOf(importFromChrome({ connect, endpoint: ENDPOINT, origins: [ORIGIN], signal: interrupt.signal }));
    await expect.poll(() => log.addresses, { timeout: EVENT_WAIT_MS }).toHaveLength(1);

    interrupt.abort();

    const failed = (await error) as NothingSaved;
    expect(failed.message).toBe('interrupted; nothing saved');
    expect(failed.pending).toBe(true);
  });

  it('a disconnect that never ends is given up after 5 seconds, and the read says so', async () => {
    vi.useFakeTimers();
    const { connect } = fakeChrome({ cookies: [cookie('.example.test', 'mine')], hangAt: 'close' });
    let read: Awaited<ReturnType<typeof run>> | undefined;
    void run(connect).then((state) => (read = state));

    await vi.advanceTimersByTimeAsync(4_999);
    expect(read).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(read?.hung).toBe(true);
    expect(read?.cookies.map((c) => c.value)).toEqual(['mine']);
  });

  it('a disconnect that never ends after a failed read leaves the failure pending', async () => {
    vi.useFakeTimers();
    const { connect } = fakeChrome({ failAt: 'cookies', hangAt: 'close' });
    const { error } = rejectionOf(run(connect));

    await vi.advanceTimersByTimeAsync(5_000);

    const failed = (await error) as NothingSaved;
    expect(failed.message).toBe('Chrome could not be read; nothing saved');
    expect(failed.pending).toBe(true);
  });

  it('a reply with no cookies in it gives the fixed sentence, pending when the disconnect never ends too', async () => {
    vi.useFakeTimers();
    const { connect } = fakeChrome({ cookies: null as never, hangAt: 'close' });
    const { error } = rejectionOf(run(connect));

    await vi.advanceTimersByTimeAsync(5_000);

    const failed = (await error) as NothingSaved;
    expect(failed.message).toBe('Chrome could not be read; nothing saved');
    expect(failed.pending).toBe(true);
  });

  it('a disconnect that fails does not fail the import', async () => {
    const { connect } = fakeChrome({ cookies: [cookie('.example.test', 'mine')], failAt: 'close' });

    const state = await run(connect);

    expect(state.cookies.map((x) => x.value)).toEqual(['mine']);
  });

  // control for the table below: the marker does travel where it belongs
  it('a cookie value reaches the returned state', async () => {
    const { connect } = fakeChrome({ cookies: [cookie('.example.test', MARKER)] });

    const state = await run(connect);

    expect(state.cookies[0]?.value).toBe(MARKER);
  });

  it.each(['connect', 'createTarget', 'attach', 'intercept', 'navigate', 'cookies'] satisfies FakeStage[])(
    "no error carries the text of the browser's error (%s)",
    async (failAt) => {
      const error = await failure({ failAt, failWith: `Protocol error cookie=${MARKER}` }).error;

      expect(error).toBeInstanceOf(NothingSaved);
      expect(error.message).not.toContain(MARKER);
      expect(String(error.stack)).not.toContain(MARKER);
      expect(error.cause).toBeUndefined();
    },
  );
});
