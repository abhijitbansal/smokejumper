// Where the connection to Chrome may go: only the address on this computer that was asked. Real sockets, on loopback
// servers that stand in for a port something else has taken.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserVersionAt, connectCdp } from '../src/auth/cdp';
import {
  CHROME_NOT_OPEN,
  endpointOf,
  importFromChrome,
  NOT_ALLOWED,
  NOT_LOCAL,
  NOT_THE_PORT_ASKED,
} from '../src/auth/chrome-attach';

interface Peer {
  port: number;
  /** the path of each request and each WebSocket upgrade that arrived */
  asked: string[];
  upgrades: string[];
}

const servers: Array<{ server: Server; sockets: Set<Socket> }> = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(
    servers.splice(0).map(({ server, sockets }) => {
      for (const socket of sockets) socket.destroy();
      return new Promise((done) => server.close(done));
    }),
  );
});

/** A loopback server. An upgrade is answered with `upgradeReply` (a whole HTTP response head), else the socket is dropped. */
async function peer(
  answer: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => void res.writeHead(404).end(),
  upgradeReply?: () => string,
): Promise<Peer> {
  const asked: string[] = [];
  const upgrades: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((req, res) => {
    asked.push(req.url ?? '');
    answer(req, res);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket) => {
    upgrades.push(req.url ?? '');
    if (upgradeReply) socket.end(upgradeReply());
    else socket.destroy();
  });
  servers.push({ server, sockets });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { port: (server.address() as AddressInfo).port, asked, upgrades };
}

const versionNaming = (address: string) => (_req: IncomingMessage, res: ServerResponse) =>
  void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ webSocketDebuggerUrl: address }));

const read = (endpoint: string) => importFromChrome({ endpoint, origins: ['http://127.0.0.1:1'] });

/** For a child process of plain Node: the source names its neighbours without `.ts`, which only the hook resolves. */
const RESOLVE_TS = `
  const { registerHooks } = await import('node:module');
  registerHooks({ resolve: (name, context, next) => next(name.startsWith('./') && !name.endsWith('.ts') ? name + '.ts' : name, context) });`;

/** A server frame: final, text, unmasked, under 126 bytes. */
const textFrame = (text: string): Buffer => Buffer.concat([Buffer.from([0x81, Buffer.byteLength(text)]), Buffer.from(text)]);

describe('what the other side sends', () => {
  it('a frame that is no protocol message is dropped, and the reply after it is still read', async () => {
    const port = await peer();
    const server = servers[servers.length - 1]!.server;
    server.removeAllListeners('upgrade');
    server.on('upgrade', (req, socket) => {
      const accept = createHash('sha1')
        .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.once('data', () => {
        for (const text of ['cookie=SJ-MARKER-7f3a9c', 'null', '{"id":1,"result":{"ok":true}}']) socket.write(textFrame(text));
      });
    });
    const connection = await connectCdp(`ws://127.0.0.1:${port.port}/devtools/browser/x`);

    // a throw in the socket's own listener would be an uncaught exception, which fails the run of this file
    await expect(connection.send('Browser.getVersion')).resolves.toEqual({ ok: true });
  });
});

describe('the connection goes only where it was asked', () => {
  it('a redirect of the WebSocket handshake is refused', async () => {
    const elsewhere = await peer();
    const first = await peer(undefined, () =>
      ['HTTP/1.1 302 Found', `Location: ws://127.0.0.1:${elsewhere.port}/devtools/browser/x`, 'Connection: close', '', ''].join('\r\n'),
    );

    await expect(read(`ws://127.0.0.1:${first.port}/devtools/browser/x`)).rejects.toThrow('nothing saved');

    expect(first.upgrades).toHaveLength(1);
    expect(elsewhere.upgrades).toEqual([]);
    // an address with a browser id is the whole address: nothing is looked up after it was refused
    expect(first.asked).toEqual([]);
  });

  it('an http endpoint that names a Chrome on another host is refused without connecting to it', async () => {
    const elsewhere = await peer();
    // `localhost.` reaches this computer too, but it is not one of the names accepted: the check is on the name
    const first = await peer(versionNaming(`ws://localhost.:${elsewhere.port}/devtools/browser/x`));

    await expect(read(`http://127.0.0.1:${first.port}`)).rejects.toThrow('nothing saved');

    expect(elsewhere.upgrades).toEqual([]);
  });

  it('a redirect of the version lookup is not followed', async () => {
    const chrome = await peer();
    const elsewhere = await peer(versionNaming(`ws://127.0.0.1:${chrome.port}/devtools/browser/x`));
    const first = await peer((_req, res) => void res.writeHead(302, { location: `http://127.0.0.1:${elsewhere.port}/json/version` }).end());

    await expect(read(`http://127.0.0.1:${first.port}`)).rejects.toThrow('nothing saved');

    expect(elsewhere.asked).toEqual([]);
    expect(chrome.upgrades).toEqual([]);
  });

  /** `endpoint` as `--endpoint <port>` gives it. */
  const readPort = (port: number) => read(endpointOf({ endpoint: String(port), dir: null })!);

  /** A server whose `/json/version` answers with `answer`, told its own port. */
  async function answeringVersion(answer: (port: number) => (req: IncomingMessage, res: ServerResponse) => void): Promise<Peer> {
    const chrome: Peer = await peer((req, res) => answer(chrome.port)(req, res));
    return chrome;
  }

  it('a bare port whose lookup gives an address is connected to once, at that address', async () => {
    const chrome = await answeringVersion((port) => versionNaming(`ws://127.0.0.1:${port}/devtools/browser/x`));

    await expect(readPort(chrome.port)).rejects.toThrow('nothing saved');

    expect(chrome.asked).toEqual(['/json/version']);
    expect(chrome.upgrades).toEqual(['/devtools/browser/x']);
  });

  // a Deny and a path that is not there look the same from here, so there is no second attempt after either
  it('a bare port with no lookup is connected to once, and a refusal there is not reported as Chrome not open', async () => {
    const toggle = await peer(undefined, () => 'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');

    await expect(readPort(toggle.port)).rejects.toThrow(`${NOT_ALLOWED}; nothing saved`);

    expect(toggle.asked).toEqual(['/json/version']);
    expect(toggle.upgrades).toEqual(['/devtools/browser']);
  });

  it('a lookup that the server hangs up on still leaves the one attempt without an id', async () => {
    const chrome = await peer((req) => req.socket.destroy());

    await expect(readPort(chrome.port)).rejects.toThrow(NOT_ALLOWED);

    expect(chrome.upgrades).toEqual(['/devtools/browser']);
  });

  it('a bare port with nothing listening says Chrome is not open', async () => {
    const gone = await peer();
    const { server } = servers.pop()!;
    await new Promise((done) => server.close(done));

    await expect(readPort(gone.port)).rejects.toThrow(CHROME_NOT_OPEN);
  });

  it('an address without a browser id is looked up whichever name of this computer it gives', async () => {
    const chrome = await answeringVersion((port) => versionNaming(`ws://127.0.0.1:${port}/devtools/browser/x`));

    await expect(read(`ws://localhost:${chrome.port}/devtools/browser`)).rejects.toThrow('nothing saved');

    expect(chrome.upgrades).toEqual(['/devtools/browser/x']);
  });

  it('the lookup of a bare port accepts no address on another host, and follows no redirect', async () => {
    const elsewhere = await peer();
    const naming = await answeringVersion(() => versionNaming(`ws://localhost.:${elsewhere.port}/devtools/browser/x`));
    const redirecting = await answeringVersion(
      () => (_req, res) => void res.writeHead(302, { location: `http://127.0.0.1:${elsewhere.port}/json/version` }).end(),
    );

    await expect(readPort(naming.port)).rejects.toThrow(NOT_LOCAL);
    await expect(readPort(redirecting.port)).rejects.toThrow(NOT_ALLOWED);

    expect(naming.upgrades).toEqual([]);
    expect(elsewhere.asked).toEqual([]);
    expect(elsewhere.upgrades).toEqual([]);
  });

  it('an http endpoint that names itself on this computer is connected to (control)', async () => {
    const chrome = await answeringVersion((port) => versionNaming(`ws://127.0.0.1:${port}/devtools/browser/x`));

    await expect(read(`http://127.0.0.1:${chrome.port}`)).rejects.toThrow('nothing saved');

    expect(chrome.upgrades).toEqual(['/devtools/browser/x']);
  });

  // a real Chrome names the port it was asked on: another port is a program that points at one it is not (F7)
  it.each([
    ['an http endpoint', (port: number) => `http://127.0.0.1:${port}`],
    ['a bare port', (port: number) => endpointOf({ endpoint: String(port), dir: null })!],
    ['an address without a browser id', (port: number) => `ws://127.0.0.1:${port}/devtools/browser`],
  ])('%s whose answer names a Chrome on another port is refused without connecting to it', async (_how, endpoint) => {
    const real = await peer();
    const first = await peer(versionNaming(`ws://127.0.0.1:${real.port}/devtools/browser/x`));

    await expect(read(endpoint(first.port))).rejects.toThrow(NOT_THE_PORT_ASKED);

    expect(real.upgrades).toEqual([]);
    expect(first.upgrades).toEqual([]);
  });
});

describe('the lookup that is handed in', () => {
  const versionOf = (body: unknown) => (_req: IncomingMessage, res: ServerResponse) =>
    void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));

  it('a bare port is looked up through it, not over a socket, and connected to at the address it names', async () => {
    const connected: string[] = [];
    const looked: string[] = [];

    await expect(
      importFromChrome({
        endpoint: 'ws://127.0.0.1:45333/devtools/browser',
        origins: ['http://127.0.0.1:1'],
        addressAt: async (origin) => {
          looked.push(origin);
          return { ws: 'ws://127.0.0.1:45333/devtools/browser/named' };
        },
        connect: async (address) => {
          connected.push(address);
          throw new Error('stop here');
        },
      }),
    ).rejects.toThrow('nothing saved');

    expect(looked).toEqual(['http://127.0.0.1:45333']);
    expect(connected).toEqual(['ws://127.0.0.1:45333/devtools/browser/named']);
  });

  it('the address it names is still held to the port that was asked', async () => {
    const connected: string[] = [];

    await expect(
      importFromChrome({
        endpoint: 'http://127.0.0.1:45333',
        origins: ['http://127.0.0.1:1'],
        addressAt: async () => ({ ws: 'ws://127.0.0.1:45444/devtools/browser/named' }),
        connect: async (address) => {
          connected.push(address);
          throw new Error('stop here');
        },
      }),
    ).rejects.toThrow(NOT_THE_PORT_ASKED);

    expect(connected).toEqual([]);
  });

  it('the real lookup gives the address and the product name of a browser', async () => {
    const chrome = await peer(versionOf({ webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/x', Browser: 'Chrome/150.0.1' }));

    await expect(browserVersionAt(`http://127.0.0.1:${chrome.port}`)).resolves.toEqual({
      ws: 'ws://127.0.0.1:1/devtools/browser/x',
      product: 'Chrome/150.0.1',
    });
    expect(chrome.asked).toEqual(['/json/version']);
  });

  it.each([
    ['a Browser that is not text', { webSocketDebuggerUrl: 'ws://127.0.0.1:1/x', Browser: 7 }, { ws: 'ws://127.0.0.1:1/x' }],
    ['no Browser', { webSocketDebuggerUrl: 'ws://127.0.0.1:1/x' }, { ws: 'ws://127.0.0.1:1/x' }],
    ['no address', { Browser: 'Chrome/150' }, { product: 'Chrome/150' }],
  ])('the real lookup of %s leaves out what is not there', async (_what, body, expected) => {
    const chrome = await peer(versionOf(body));

    await expect(browserVersionAt(`http://127.0.0.1:${chrome.port}`)).resolves.toEqual(expected);
  });

  // An answer that cannot be read is not "answered with no address": only the second is the toggle, which asks (B3).
  it.each([
    ['a 404', (_req: IncomingMessage, res: ServerResponse) => void res.writeHead(404).end()],
    ['a 500 that carries an address', (_req: IncomingMessage, res: ServerResponse) => void res.writeHead(500).end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:1/x' }))],
    ['a body that is not JSON', (_req: IncomingMessage, res: ServerResponse) => void res.writeHead(200, { 'content-type': 'text/html' }).end('<html>hello</html>')],
    ['JSON that is a number', versionOf(7)],
    ['JSON that is null', versionOf(null)],
    ['JSON that is a list', versionOf([])],
    ['an address that is not text', versionOf({ webSocketDebuggerUrl: 7, Browser: 'Chrome/150' })],
  ])('the real lookup of %s says the answer could not be read, with no address and no name', async (_what, answer) => {
    const chrome = await peer(answer);

    await expect(browserVersionAt(`http://127.0.0.1:${chrome.port}`)).resolves.toEqual({ unreadable: true });
  });
});

describe('the version lookup is bounded', () => {
  /** An answer of exactly `length` characters that names `address`; `ends` false leaves the response open. */
  const sized = (address: string, length: number, ends = true) => (_req: IncomingMessage, res: ServerResponse) => {
    const body = JSON.stringify({ webSocketDebuggerUrl: address }).padEnd(length, ' ');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (ends) res.end(body);
    else res.write(body);
  };

  // NODE_USE_ENV_PROXY is read by Node 24 and later, for its default agent
  it.skipIf(Number(process.versions.node.split('.')[0]) < 24)('asks no proxy, also in a Node that is told to use one', async () => {
    const proxy = await peer();
    const chrome = await peer(versionNaming('ws://127.0.0.1:1/devtools/browser/x'));
    const module = new URL('../src/auth/cdp.ts', import.meta.url).href;
    // the first request is the control: it takes the default agent, and so the proxy
    const code = `${RESOLVE_TS}
      const { get } = await import('node:http');
      const { browserAddressAt } = await import(${JSON.stringify(module)});
      await new Promise((done) => get('http://127.0.0.1:${chrome.port}/control', (res) => res.resume().on('end', done)));
      console.log(await browserAddressAt('http://127.0.0.1:${chrome.port}'));`;

    const printed = await new Promise<string>((done, failed) =>
      execFile(
        process.execPath,
        ['--input-type=module', '-e', code],
        { env: { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://127.0.0.1:${proxy.port}` } },
        (error, stdout) => (error ? failed(error) : done(stdout)),
      ),
    );

    expect(printed).toBe('ws://127.0.0.1:1/devtools/browser/x\n');
    expect(proxy.asked).toEqual([`http://127.0.0.1:${chrome.port}/control`]);
    expect(chrome.asked).toEqual(['/json/version']);
  });

  // the same for the WebSocket itself, which is why from-chrome no longer refuses such a Node (D296)
  it.skipIf(Number(process.versions.node.split('.')[0]) < 24).each([
    ['NODE_USE_ENV_PROXY=1', { NODE_USE_ENV_PROXY: '1' }, []],
    ['--use-env-proxy', {}, ['--use-env-proxy']],
  ])('the connection asks no proxy either, in a Node told to use one with %s', async (_how, env, argv) => {
    const proxy = await peer();
    const chrome = await peer(undefined, () => 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    const module = new URL('../src/auth/cdp.ts', import.meta.url).href;
    const code = `${RESOLVE_TS}
      const { get } = await import('node:http');
      const { connectCdp } = await import(${JSON.stringify(module)});
      await new Promise((done) => get('http://127.0.0.1:${chrome.port}/control', (res) => res.resume().on('end', done)));
      console.log(await connectCdp('ws://127.0.0.1:${chrome.port}/devtools/browser/x').then(() => 'connected', (e) => e.message));`;

    const printed = await new Promise<string>((done, failed) =>
      execFile(
        process.execPath,
        [...argv, '--input-type=module', '-e', code],
        { env: { ...env, HTTP_PROXY: `http://127.0.0.1:${proxy.port}` } },
        (error, stdout) => (error ? failed(error) : done(stdout)),
      ),
    );

    expect(printed).toBe('the connection failed\n');
    // the control request took the proxy, the upgrade went straight to the port
    expect(proxy.asked).toEqual([`http://127.0.0.1:${chrome.port}/control`]);
    expect(chrome.upgrades).toEqual(['/devtools/browser/x']);
    expect(proxy.upgrades).toEqual([]);
  });

  /** A server that names itself, in an answer of `length` characters. */
  async function namingItself(length: number, ends = true): Promise<Peer> {
    const chrome: Peer = await peer((req, res) => sized(`ws://127.0.0.1:${chrome.port}/devtools/browser/x`, length, ends)(req, res));
    return chrome;
  }

  it('an answer of 64 KiB is read (control for the two below)', async () => {
    const chrome = await namingItself(65_536);

    await expect(read(`http://127.0.0.1:${chrome.port}`)).rejects.toThrow('nothing saved');

    expect(chrome.upgrades).toEqual(['/devtools/browser/x']);
  });

  it.each([
    ['ends', true],
    ['does not end', false],
  ])('a longer answer that %s is dropped with the fixed sentence, and nothing is connected to', async (_how, ends) => {
    const chrome = await namingItself(65_537, ends);

    await expect(read(`http://127.0.0.1:${chrome.port}`)).rejects.toThrow(NOT_LOCAL);

    expect(chrome.upgrades).toEqual([]);
  });

  it.each([
    ['ends', true],
    ['does not end', false],
  ])('the real lookup of an answer of more than 64 KiB that %s says it could not be read', async (_how, ends) => {
    const chrome = await namingItself(65_537, ends);

    await expect(browserVersionAt(`http://127.0.0.1:${chrome.port}`)).resolves.toEqual({ unreadable: true });
  });

  it('the real lookup of an answer that never comes says it could not be read after 5 seconds', async () => {
    let arrived = (): void => {};
    const asked = new Promise<void>((done) => (arrived = done));
    const silent = await peer(() => arrived());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let version: unknown;
    const done = browserVersionAt(`http://127.0.0.1:${silent.port}`).then((v) => void (version = v));

    await asked;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(version).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    await done;
    expect(version).toEqual({ unreadable: true });
  });

  it('a lookup that is not answered is given up after 5 seconds, not after the wait for the Allow dialog', async () => {
    let arrived = (): void => {};
    const asked = new Promise<void>((done) => (arrived = done));
    const silent = await peer(() => arrived());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let failure: Error | undefined;
    const done = read(`http://127.0.0.1:${silent.port}`).then(
      () => {},
      (error: Error) => void (failure = error),
    );

    await asked;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    await done;
    expect(failure?.message).toBe(`${NOT_LOCAL}; nothing saved`);
  });
});
