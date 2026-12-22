// `auth from-chrome` against a real browser over CDP. The "person's Chrome" is the default context of the shared
// browser, reached through its DevTools port. Only one test seeds a cookie, on `localhost`: another file (the Lighthouse
// run) clears the cookies of that context, so the app of these tests signs in through localStorage.
// A read that reaches the sign-in check runs in this process, with the shared browser as the check browser: the command
// refuses SMOKEJUMPER_BROWSER_WS, so the built CLI would launch a second Chromium. The built CLI has only the rows that
// launch none.
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net';
import { dirname, join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { ATTACH_HOOK_MS, ATTACH_TIMEOUT_MS, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { connectCdp, type CdpConnect } from '../src/auth/cdp';
import { ALLOW_PROMPT, CHROME_NOT_OPEN, ENDPOINT_HINT, importFromChrome, NO_ANSWER } from '../src/auth/chrome-attach';
import { refusalSentence } from '../src/auth/verify';
import { WS_REFUSAL } from '../src/auth/window';
import { register, TURN_OFF_HINT, type AuthDeps } from '../src/commands/auth';
import { fakeIo, programWith } from './fake-io';
import { configYaml, runCli } from './helpers';

const MARKER = 'SJ-MARKER-7f3a9c';
/** said before the copy when the typed --endpoint is a browser that names itself over http */
const NO_DIALOG = 'This browser may show no Allow dialog; the copy starts now.';
const OLD = '{"old":true}';

let chrome: Browser;
let person: BrowserContext;
let ENDPOINT: string;
beforeAll(async () => {
  // the headless browser gives its browser path at /json/version; the bare-port form is Chrome's remote-debugging toggle
  ENDPOINT = `http://127.0.0.1:${inject('cdpPort')}`;
  chrome = await chromium.connectOverCDP(ENDPOINT, { noDefaults: true, timeout: ATTACH_TIMEOUT_MS });
  person = chrome.contexts()[0]!;
  // this client sees the tabs of every other file: without a listener it would dismiss the dialog chrome-read holds open
  person.on('dialog', () => {});
}, ATTACH_HOOK_MS);
afterAll(async () => {
  // over CDP this only disconnects; there is nothing to close when the attach failed
  await chrome?.close();
});

const servers: TestServer[] = [];
const tcpServers: Server[] = [];
const tabs: Page[] = [];
afterEach(async () => {
  await Promise.all(tabs.splice(0).map((tab) => tab.close()));
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(tcpServers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function startApp(): Promise<TestServer> {
  const server = await startServer({
    routes: {
      '/app': respond.html(`<script>if (localStorage.getItem('sj_tok') !== '${MARKER}') location.replace('/login')</script>`),
      '/login': respond.html('<h1>sign in</h1>'),
      '/seed': respond.html('<h1>seed</h1>'),
    },
  });
  servers.push(server);
  return server;
}

/** Puts an entry into the person's localStorage of `origin`, through a tab of their own that is closed again. */
async function seed(origin: string, key: string, value: string): Promise<void> {
  const tab = await person.newPage();
  await tab.goto(`${origin}/seed`);
  await tab.evaluate(([k, v]) => localStorage.setItem(k!, v!), [key, value]);
  await tab.close();
}

/** `more`: more settings of the config. `path`: the path of baseURL. `base`: its origin. */
async function project(server: TestServer, more: Record<string, unknown> = {}, path = '/app', base = server.url): Promise<string> {
  const cwd = await makeTempDir('sj-auth-');
  await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: `${base}${path}`, ...more, auth: { user: { storageState: '.auth/user.json' } } }));
  return cwd;
}

/**
 * For a row of the built CLI that ends before the check: baseURL is a login path, so neither the preflight nor the check
 * starts a browser (the built CLI refuses the shared one, and a second Chromium beside it is not allowed).
 */
const projectWithoutVisit = async (server: TestServer): Promise<string> => project(server, {}, '/login');

async function withOldState(cwd: string): Promise<string> {
  const file = join(cwd, '.auth', 'user.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, OLD);
  return file;
}

async function fromChrome(cwd: string, args: string[] = []): Promise<{ code: number; stdout: string; stderr: string }> {
  const f = fakeIo(cwd);
  const deps: AuthDeps = {
    launch: connectBrowser,
    // a forced exit would end the test worker
    exit: (code) => {
      throw new Error(`forced exit ${code}`);
    },
  };
  const command = programWith((program, io, setCode) => register(program, io, setCode, deps), f.io);
  const code = await command.run(['auth', 'from-chrome', 'user', '--endpoint', ENDPOINT, ...args]);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

/** For a row that ends before the check: no browser is launched. */
const builtFromChrome = (cwd: string, endpoint: string, env: Record<string, string> = {}) =>
  runCli(['auth', 'from-chrome', 'user', '--endpoint', endpoint], { cwd, env: { SMOKEJUMPER_BROWSER_WS: '', ...env } });

/** An endpoint on a port just freed; not a fixed low one, which Node's own list of blocked ports would refuse. */
async function deadEndpoint(): Promise<string> {
  const free = createTcpServer();
  await new Promise<void>((done) => free.listen(0, '127.0.0.1', done));
  const { port } = free.address() as AddressInfo;
  await new Promise((done) => free.close(done));
  return `ws://127.0.0.1:${port}/devtools/browser/none`;
}

const stateFile = (cwd: string) => readFile(join(cwd, '.auth', 'user.json'), 'utf8');

describe('auth from-chrome against a real browser', () => {
  it('copies the localStorage of the kept origin from a real browser, checks it, and saves it 0600', async () => {
    const server = await startApp();
    const cwd = await project(server);
    await seed(server.url, 'sj_tok', MARKER);
    const own = await person.newPage();
    tabs.push(own);
    await own.goto(`${server.url}/seed`);

    const result = await fromChrome(cwd);

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(
      new RegExp(
        `^saved auth state "user" to \\.auth/user\\.json: \\d+ cookies?, 1 origin with localStorage \\(kept origins: ${server.url}\\)\\n$`,
      ),
    );
    const state = JSON.parse(await stateFile(cwd));
    expect(state.origins).toEqual([{ origin: server.url, localStorage: [{ name: 'sj_tok', value: MARKER }] }]);
    expect(state.cookies.filter((c: { domain: string }) => c.domain !== '127.0.0.1')).toEqual([]);
    expect((await stat(join(cwd, '.auth', 'user.json'))).mode & 0o777).toBe(0o600);
    // the typed http address names its browser over /json/version, which only a --remote-debugging-port browser does: no
    // dialog is promised (D323)
    expect(result.stderr).toContain(NO_DIALOG);
    expect(result.stderr).not.toContain(ALLOW_PROMPT);
    expect(result.stderr).toContain(TURN_OFF_HINT);
    expect(result.stdout + result.stderr).not.toContain(MARKER);
    // the preflight asked for the page once and the check twice (by hand first, F4, then loaded); the tab opened in Chrome sent nothing
    expect(server.requests.filter((r) => r.url === '/app').map((r) => r.method)).toEqual(['GET', 'HEAD', 'GET']);
    expect(server.requests.filter((r) => r.url === '/seed')).toHaveLength(2);
    expect(own.isClosed()).toBe(false);
    expect(own.url()).toBe(`${server.url}/seed`);
    const context = await (await connectBrowser()).newContext();
    expect(await (await context.newPage()).evaluate('1 + 1')).toBe(2);
    await context.close();
  });

  it('saves the session as the check left it, for a site that rotates its token on a visit', async () => {
    const server = await startServer({
      routes: {
        '/app': respond.html(
          `<script>if (localStorage.getItem('sj_tok') !== '${MARKER}') location.replace('/login'); else localStorage.setItem('sj_used', 'yes')</script>`,
        ),
        '/seed': respond.html('<h1>seed</h1>'),
      },
    });
    servers.push(server);
    const cwd = await project(server);
    await seed(server.url, 'sj_tok', MARKER);

    const result = await fromChrome(cwd);

    expect(result.code).toBe(0);
    const entries = JSON.parse(await stateFile(cwd)).origins[0].localStorage.map((e: { name: string }) => e.name);
    expect(entries.sort()).toEqual(['sj_tok', 'sj_used']);
  });

  it('--origin keeps a second origin, and without it that origin is left out', async () => {
    const server = await startApp();
    const cwd = await project(server);
    const second = `http://localhost:${server.port}`;
    await seed(server.url, 'sj_tok', MARKER);
    await seed(second, 'other', `${MARKER}-2`);

    const kept = await fromChrome(cwd, ['--origin', second]);
    const both = JSON.parse(await stateFile(cwd)).origins.map((o: { origin: string }) => o.origin);
    const alone = await fromChrome(cwd);
    const text = await stateFile(cwd);

    expect([kept.code, alone.code]).toEqual([0, 0]);
    expect(both.sort()).toEqual([server.url, second].sort());
    expect(JSON.parse(text).origins.map((o: { origin: string }) => o.origin)).toEqual([server.url]);
    expect(text).not.toContain(`${MARKER}-2`);
  });

  it('a stray entry that is no sign-in is refused, and the existing state file is left byte for byte', async () => {
    const server = await startApp();
    const cwd = await project(server);
    const file = await withOldState(cwd);
    await seed(server.url, 'analytics', 'a1');

    const result = await fromChrome(cwd);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`error: ${refusalSentence('chrome', 'login', server.url)}; nothing saved\n`);
    expect(result.stdout).toBe('');
    expect(await readFile(file, 'utf8')).toBe(OLD);
  });

});

/** A second loopback server: the identity provider of a sign-in, or any other origin the app reaches. */
async function startIdp(): Promise<TestServer> {
  const idp = await startServer({
    routes: { '/authorize': respond.html('<h1>identity provider</h1>'), '/pixel.svg': respond.status(200) },
  });
  servers.push(idp);
  return idp;
}

async function startOpenApp(): Promise<TestServer> {
  const server = await startServer({ routes: { '/app': respond.html('<h1>open to anyone</h1>') } });
  servers.push(server);
  return server;
}

describe('auth from-chrome says what baseURL does with no sign-in, before the Allow prompt', () => {
  const asks = 'baseURL asks for a sign-in: the copy can be checked';
  const opens = 'baseURL opens without a sign-in: the check after the copy cannot prove the sign-in works';
  /** the origin of the identity provider that the row "a login on another host" started */
  let idpBase = '';

  it.each([
    ['its own login page', startApp, () => asks],
    ['no sign-in', startOpenApp, () => opens],
    [
      'a login on another host',
      async () => {
        const idp = await startIdp();
        idpBase = idp.url;
        const server = await startServer({ routes: { '/app': respond.redirect(`${idp.url}/authorize`) } });
        servers.push(server);
        return server;
      },
      () => `the sign-in page is on ${idpBase}: ask the user whether to add --origin ${idpBase}`,
    ],
  ])('prints the preflight line for %s', async (_name, start, line) => {
    const server = await start();

    const result = await fromChrome(await project(server));

    const text = line();
    expect(result.stderr.indexOf(text)).toBeGreaterThanOrEqual(0);
    expect(result.stderr.indexOf(text)).toBeLessThan(result.stderr.indexOf(NO_DIALOG));
  });

  it('the preflight visit sends no cookie, though the person and the old state file have one; the check after the copy sends the copied one', async () => {
    const server = await startApp();
    // `localhost`, not 127.0.0.1: the Lighthouse file resets the storage of 127.0.0.1 pages in this shared browser
    const base = `http://localhost:${server.port}`;
    const cwd = await project(server, {}, '/app', base);
    const file = join(cwd, '.auth', 'user.json');
    await mkdir(dirname(file), { recursive: true });
    const old = { name: 'sj_old', value: '1', domain: 'localhost', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' };
    await writeFile(file, JSON.stringify({ cookies: [old], origins: [] }));
    await seed(base, 'sj_tok', MARKER);
    await person.addCookies([{ name: 'sj_person', value: '1', domain: 'localhost', path: '/' }]);

    try {
      await fromChrome(cwd);
    } finally {
      await person.clearCookies({ name: 'sj_person' });
    }

    const asked = server.requests.filter((r) => r.url === '/app');
    // the preflight asked once; the check asked twice (by hand first, F4, then loaded); only the check, whose state is the copy, carries a cookie
    expect(asked.map((r) => r.method)).toEqual(['GET', 'HEAD', 'GET']);
    expect(asked[0]!.headers.cookie).toBeUndefined();
    expect(asked[1]!.headers.cookie).toContain('sj_person=1');
    expect(asked[2]!.headers.cookie).toContain('sj_person=1');
  });

  it('an app that loads and then sends the browser to another host by script is "elsewhere", not "open"', async () => {
    const idp = await startIdp();
    // the move follows an answer that is held for 1.5 s: the network is busy until then, so the move comes before any idle
    const server = await startServer({
      routes: {
        '/app': respond.html(`<script>fetch('/ready').then(() => location.assign('${idp.url}/authorize'))</script>`),
        '/ready': respond.delay(1500, respond.status(200, 'ready')),
      },
    });
    servers.push(server);

    const result = await fromChrome(await project(server));

    expect(result.stderr).toContain(`the sign-in page is on ${idp.url}`);
    expect(result.stderr).not.toContain('opens without a sign-in');
  });

  it('a preview that answers 401 without the config header is reached with it, and a 401 reads as "asks"', async () => {
    const idp = await startIdp();
    const preview = await startServer({
      routes: {
        '/app': (req, res) => {
          if (req.headers['x-bypass'] !== 't') return respond.status(401)(req, res);
          return respond.html(`<img src="${idp.url}/pixel.svg">`)(req, res);
        },
      },
    });
    servers.push(preview);

    const withHeader = await fromChrome(await project(preview, { http: { headers: { 'x-bypass': 't' } } }));
    const without = await fromChrome(await project(preview));

    expect(withHeader.stderr).toContain(opens);
    expect(without.stderr).toContain(asks);
    // positive control: the page did load the image from the other origin, which got no bypass header
    const pixel = idp.requests.filter((r) => r.url === '/pixel.svg');
    expect(pixel.length).toBeGreaterThan(0);
    expect(pixel.map((r) => r.headers['x-bypass'])).toEqual(pixel.map(() => undefined));
  });
});

describe('auth from-chrome through the built CLI', () => {
  it.each([
    ['DEBUG', false],
    ['DEBUG and DEBUG_FILE', true],
  ])('%s set for the protocol log is cleared before the driver loads: not refused, no log file', async (_vars, toFile) => {
    const cwd = await projectWithoutVisit(await startApp());
    const log = join(cwd, 'debug.log');
    const env = { DEBUG: 'pw:protocol,pw:api', ...(toFile ? { DEBUG_FILE: log } : {}) };

    const result = await builtFromChrome(cwd, await deadEndpoint(), env);

    // left set, the command would refuse with exit 2 and never try the endpoint
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(CHROME_NOT_OPEN);
    expect(result.stderr).not.toMatch(/pw:(protocol|api)/);
    expect(existsSync(log)).toBe(false);
  });

  it('a port nothing listens on says Chrome is not open', async () => {
    const cwd = await projectWithoutVisit(await startApp());

    const result = await builtFromChrome(cwd, await deadEndpoint());

    expect(result.code).toBe(1);
    expect(result.stderr).toContain(CHROME_NOT_OPEN);
    expect(result.stderr).not.toContain(NO_ANSWER);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
  });

  it('a peer that hangs up says Chrome did not allow it, and where to look', async () => {
    const cwd = await projectWithoutVisit(await startApp());
    const peer = createTcpServer((socket) => socket.destroy());
    tcpServers.push(peer);
    await new Promise<void>((done) => peer.listen(0, '127.0.0.1', done));
    const { port } = peer.address() as AddressInfo;

    const result = await builtFromChrome(cwd, `ws://127.0.0.1:${port}/devtools/browser/x`);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Chrome did not allow the connection; nothing saved');
    expect(result.stderr).toContain(NO_ANSWER);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
  });

  it('an endpoint on another computer exits 2', async () => {
    const cwd = await project(await startApp());

    const result = await builtFromChrome(cwd, 'ws://example.test:9222/devtools/browser/x');

    expect(result.code).toBe(2);
    expect(result.stderr).toContain(ENDPOINT_HINT);
  });

  it('auth login through the built CLI refuses the connected test browser', async () => {
    const cwd = await project(await startApp());

    const result = await runCli(['auth', 'login', 'user'], { cwd });

    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${WS_REFUSAL}\n`);
  });
});

describe('a tab that opens after the read limit, over real CDP', () => {
  it('is closed in Chrome before the disconnect', async () => {
    let delivered: Promise<string> | undefined;
    // the real browser opens the tab at once; the code under test hears of it only after its limit of 100 ms
    const connect: CdpConnect = async (address) => {
      const connection = await connectCdp(address);
      return {
        ...connection,
        send: (method, params, sessionId) => {
          const reply = connection.send(method, params, sessionId);
          if (method !== 'Target.createTarget') return reply;
          delivered = reply.then((made) => String(made.targetId));
          return new Promise((resolve) => setTimeout(() => resolve(reply), 1_200));
        },
      };
    };

    const read = importFromChrome({ connect, endpoint: ENDPOINT, origins: ['http://127.0.0.1:1'], readTimeoutMs: 100 });

    await expect(read).rejects.toThrow('Chrome took too long to answer; nothing saved');
    const targetId = await delivered!;
    const session = await chrome.newBrowserCDPSession();
    const isOpen = async (): Promise<boolean> => (await session.send('Target.getTargets')).targetInfos.some((target) => target.targetId === targetId);
    try {
      // Chrome answers a close before the tab has left its list, so the list is read until it has
      await expect.poll(isOpen, { timeout: 10_000, message: 'the tab stays open in Chrome' }).toBe(false);
    } finally {
      // leave the shared browser clean; the tab may be gone by now
      if (await isOpen()) await session.send('Target.closeTarget', { targetId }).catch(() => undefined);
      await session.detach();
    }
  });
});
