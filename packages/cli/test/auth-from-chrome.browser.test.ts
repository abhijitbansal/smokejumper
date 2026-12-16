// `auth from-chrome` as built, against a real browser over CDP. The "person's Chrome" is the default context of the
// shared browser, reached through its DevTools port. No test seeds a cookie: another file (the Lighthouse run) clears
// that context's cookies, so the app of these tests signs in through localStorage.
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net';
import { dirname, join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { connectCdp, type CdpConnect } from '../src/auth/cdp';
import { ALLOW_PROMPT, CHROME_NOT_OPEN, ENDPOINT_HINT, importFromChrome, NO_ANSWER } from '../src/auth/chrome-attach';
import { refusalSentence } from '../src/auth/verify';
import { WS_REFUSAL } from '../src/auth/window';
import { TURN_OFF_HINT } from '../src/commands/auth';
import { runCli } from './helpers';

const MARKER = 'SJ-MARKER-7f3a9c';
const OLD = '{"old":true}';

let chrome: Browser;
let person: BrowserContext;
let ENDPOINT: string;
beforeAll(async () => {
  // the headless browser gives its browser path at /json/version; the bare-port form is Chrome's remote-debugging toggle
  ENDPOINT = `http://127.0.0.1:${inject('cdpPort')}`;
  chrome = await chromium.connectOverCDP(ENDPOINT, { noDefaults: true });
  person = chrome.contexts()[0]!;
  // this client sees the tabs of every other file: without a listener it would dismiss the dialog chrome-read holds open
  person.on('dialog', () => {});
});
afterAll(async () => {
  await chrome.close(); // over CDP this only disconnects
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

async function project(server: TestServer): Promise<string> {
  const cwd = await makeTempDir('sj-auth-');
  await writeFile(
    join(cwd, 'smokejumper.config.mjs'),
    `export default { baseURL: '${server.url}/app', auth: { user: { storageState: '.auth/user.json' } } };\n`,
  );
  return cwd;
}

async function withOldState(cwd: string): Promise<string> {
  const file = join(cwd, '.auth', 'user.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, OLD);
  return file;
}

/**
 * from-chrome refuses the test seam SMOKEJUMPER_BROWSER_WS, so the built CLI launches its own headless Chromium for the
 * check, one at a time, as it does for a person.
 */
const fromChrome = (cwd: string, args: string[] = [], env: Record<string, string> = {}, endpoint = ENDPOINT) =>
  runCli(['auth', 'from-chrome', 'user', '--endpoint', endpoint, ...args], { cwd, env: { SMOKEJUMPER_BROWSER_WS: '', ...env } });

const stateFile = (cwd: string) => readFile(join(cwd, '.auth', 'user.json'), 'utf8');

describe('auth from-chrome through the built CLI', () => {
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
    expect(result.stderr).toContain(ALLOW_PROMPT);
    expect(result.stderr).toContain(TURN_OFF_HINT);
    expect(result.stdout + result.stderr).not.toContain(MARKER);
    // the check asked for the page once; the tab opened in Chrome sent nothing
    expect(server.requests.filter((r) => r.url === '/app')).toHaveLength(1);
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

  it('DEBUG=pw:protocol and DEBUG_FILE print and write nothing of the session', async () => {
    const server = await startApp();
    const cwd = await project(server);
    await seed(server.url, 'sj_tok', MARKER);
    const log = join(cwd, 'debug.log');

    const result = await fromChrome(cwd, [], { DEBUG: 'pw:protocol,pw:api', DEBUG_FILE: log });

    expect(existsSync(log)).toBe(false);
    expect(result.code).toBe(0); // the variables were cleared before the driver loaded, so the command did not refuse
    expect(result.stdout + result.stderr).not.toContain(MARKER);
  });

  it('DEBUG=pw:protocol alone logs nothing on stderr', async () => {
    const server = await startApp();
    const cwd = await project(server);
    await seed(server.url, 'sj_tok', MARKER);

    const result = await fromChrome(cwd, [], { DEBUG: 'pw:protocol,pw:api' });

    expect(result.stderr).not.toMatch(/pw:(protocol|api)/);
    expect(result.code).toBe(0);
    expect(result.stdout + result.stderr).not.toContain(MARKER);
  });

  it('a port nothing listens on says Chrome is not open', async () => {
    const cwd = await project(await startApp());

    // a port just freed; not a fixed low one, which Node's own list of blocked ports would refuse before trying
    const free = createTcpServer();
    await new Promise<void>((done) => free.listen(0, '127.0.0.1', done));
    const { port } = free.address() as AddressInfo;
    await new Promise((done) => free.close(done));

    const result = await fromChrome(cwd, [], {}, `ws://127.0.0.1:${port}/devtools/browser/none`);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain(CHROME_NOT_OPEN);
    expect(result.stderr).not.toContain(NO_ANSWER);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
  });

  it('a peer that hangs up says Chrome did not allow it, and where to look', async () => {
    const cwd = await project(await startApp());
    const peer = createTcpServer((socket) => socket.destroy());
    tcpServers.push(peer);
    await new Promise<void>((done) => peer.listen(0, '127.0.0.1', done));
    const { port } = peer.address() as AddressInfo;

    const result = await fromChrome(cwd, [], {}, `ws://127.0.0.1:${port}/devtools/browser/x`);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Chrome did not allow the connection; nothing saved');
    expect(result.stderr).toContain(NO_ANSWER);
    expect(existsSync(join(cwd, '.auth', 'user.json'))).toBe(false);
  });

  it('an endpoint on another computer exits 2', async () => {
    const cwd = await project(await startApp());

    const result = await fromChrome(cwd, [], {}, 'ws://example.test:9222/devtools/browser/x');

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
    const { targetInfos } = await session.send('Target.getTargets');
    const left = targetInfos.filter((target) => target.targetId === targetId);
    if (left.length > 0) await session.send('Target.closeTarget', { targetId }); // leave the shared browser clean
    await session.detach();
    expect(left).toEqual([]);
  });
});
