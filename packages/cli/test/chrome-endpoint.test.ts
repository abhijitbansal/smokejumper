// Where the connection to Chrome may go: only the address on this computer that was asked. Real sockets, on loopback
// servers that stand in for a port something else has taken.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { importFromChrome } from '../src/auth/chrome-attach';

interface Peer {
  port: number;
  /** the path of each request and each WebSocket upgrade that arrived */
  asked: string[];
  upgrades: string[];
}

const servers: Array<{ server: Server; sockets: Set<Socket> }> = [];
afterEach(async () => {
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

describe('the connection goes only where it was asked', () => {
  it('a redirect of the WebSocket handshake is refused', async () => {
    const elsewhere = await peer();
    const first = await peer(undefined, () =>
      ['HTTP/1.1 302 Found', `Location: ws://127.0.0.1:${elsewhere.port}/devtools/browser/x`, 'Connection: close', '', ''].join('\r\n'),
    );

    await expect(read(`ws://127.0.0.1:${first.port}/devtools/browser/x`)).rejects.toThrow('nothing saved');

    expect(first.upgrades).toHaveLength(1);
    expect(elsewhere.upgrades).toEqual([]);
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

  it('an http endpoint that names a Chrome on this computer is connected to (control)', async () => {
    const chrome = await peer();
    const first = await peer(versionNaming(`ws://127.0.0.1:${chrome.port}/devtools/browser/x`));

    await expect(read(`http://127.0.0.1:${first.port}`)).rejects.toThrow('nothing saved');

    expect(chrome.upgrades).toEqual(['/devtools/browser/x']);
  });
});
