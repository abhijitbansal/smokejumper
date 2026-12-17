// What a port that is not Chrome can do to the connection (security review 3, F1): send a message without end, declare a
// huge frame, or send a small compressed frame that inflates to hundreds of MB. A loopback server that does so stands in
// for it. No wall-clock margin: the client's own answer ends each test.
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { constants, deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { connectCdp, type CdpConnection } from '../src/auth/cdp';
import { accept, closePeers, serverFrame as frame, startPeer } from './ws-peer';

const MIB = 1024 * 1024;
/** What the server is willing to send in all; more than the client may take, less than a CI machine can hold. */
const SERVER_TOTAL = 512 * MIB;
/** What the process may hold more than before the connection, for one message in flight (a limit, not a measurement). */
const GROWTH_LIMIT = 256 * MIB;
/** For a frame refused on its header: what the socket had read by then, and no payload. */
const HEADER_REFUSAL_LIMIT = 8 * MIB;
/** For a message that must not be inflated: nothing of its 256 MiB may be held. */
const INFLATE_LIMIT = 64 * MIB;

const OPCODE = { continuation: 0, text: 1 } as const;

interface Hostile {
  url: string;
  /** bytes written to the client after the handshake */
  sent: () => number;
  /** the extensions the client asked for */
  offered: () => string | undefined;
  /** resolves when the client's socket is gone, whoever ended it */
  gone: Promise<void>;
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

/**
 * A WebSocket server that, when the first message arrives, writes `chunks` and goes on until they are all out or the client
 * has gone, then ends the socket. It ignores a close frame, as a hostile one would, and it takes the compression that the
 * client offers, as Chrome does.
 */
async function hostile(chunks: () => Iterable<Buffer>, options: { keepOpen?: boolean } = {}): Promise<Hostile> {
  let sent = 0;
  let offered: string | undefined;
  let isGone = (): void => {};
  const gone = new Promise<void>((resolve) => (isGone = resolve));
  const sockets = new Set<Socket>();
  const server = createServer();
  server.on('upgrade', (req, upgraded) => {
    const socket = upgraded as Socket;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', isGone);
    offered = req.headers['sec-websocket-extensions'];
    const header = (name: string) => req.headers[name] as string | undefined;
    const extensions = offered?.includes('permessage-deflate') ? ['Sec-WebSocket-Extensions: permessage-deflate'] : [];
    socket.write(accept({ header } as Parameters<typeof accept>[0], extensions));
    socket.once('data', () => {
      void (async () => {
        for (const chunk of chunks()) {
          if (socket.destroyed) return;
          sent += chunk.length;
          if (!socket.write(chunk)) await Promise.race([new Promise((done) => socket.once('drain', done)), gone]);
        }
        // the client is told that nothing more comes, unless it must be left to work on what it has
        if (!options.keepOpen) socket.end();
      })();
    });
  });
  servers.push({ server, sockets });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/devtools/browser/x`;
  return { url, sent: () => sent, offered: () => offered, gone };
}

/** Writes `count` pieces of `size` bytes, made one at a time. */
function* pieces(count: number, make: (index: number) => Buffer): Generator<Buffer> {
  for (let index = 0; index < count; index += 1) yield make(index);
}

const spaces = Buffer.alloc(MIB, ' ');

/** The client asks one thing, which the server answers with `chunks`; what the client says then and how much it holds. */
async function flooded(chunks: () => Iterable<Buffer>, options: { keepOpen?: boolean } = {}) {
  const peer = await hostile(chunks, options);
  const before = process.memoryUsage();
  // the most the process held while the peer was sending: what it holds once the connection is gone says nothing
  let peak = 0;
  let rssPeak = 0;
  const sample = (): void => {
    const now = process.memoryUsage();
    peak = Math.max(peak, now.arrayBuffers - before.arrayBuffers);
    rssPeak = Math.max(rssPeak, now.rss - before.rss);
  };
  const sampler = setInterval(sample, 2);
  try {
    const connection: CdpConnection = await connectCdp(peer.url);
    const asked = connection.send('Browser.getVersion');
    const outcome = await asked.then(
      () => 'answered',
      (error: Error) => error.message,
    );
    sample();
    await connection.close();
    return { outcome, growth: peak, rssGrowth: rssPeak, sent: peer.sent(), offered: peer.offered() };
  } finally {
    clearInterval(sampler);
  }
}

/** A raw deflate stream that inflates to `megabytes` MiB of spaces, made from one block of 1 MiB written many times. */
function deflated(megabytes: number): Buffer {
  const block = deflateRawSync(spaces, { finishFlush: constants.Z_FULL_FLUSH });
  // without the 00 00 ff ff that ends it: permessage-deflate leaves it off the wire
  return Buffer.concat(new Array<Buffer>(megabytes).fill(block)).subarray(0, -4);
}

describe('a peer that sends more than Chrome would', () => {
  it('a message of endless continuation frames ends the connection, and the process does not hold it', async () => {
    const run = await flooded(function* () {
      yield frame({ fin: false, opcode: OPCODE.text, payload: spaces });
      yield* pieces(SERVER_TOTAL / MIB, () => frame({ fin: false, opcode: OPCODE.continuation, payload: spaces }));
    });

    expect(run.outcome).toBe('the connection is closed');
    expect(run.growth).toBeLessThan(GROWTH_LIMIT);
    expect(run.sent).toBeLessThan(SERVER_TOTAL);
  });

  it('a frame that declares 1 GiB ends the connection on its header, and none of what follows is held', async () => {
    const run = await flooded(function* () {
      yield frame({ fin: true, opcode: OPCODE.text, payload: Buffer.alloc(0), declared: 1024 * MIB });
      yield* pieces(SERVER_TOTAL / MIB, () => spaces);
    });

    expect(run.outcome).toBe('the connection is closed');
    expect(run.growth).toBeLessThan(HEADER_REFUSAL_LIMIT);
    expect(run.sent).toBeLessThan(SERVER_TOTAL);
  });

  it('a compressed frame that inflates to 256 MiB, from 260 KB on the wire, is never inflated', async () => {
    const squeezed = deflated(256);
    // not ended by the server: a text that was never delivered must not be what ends the wait
    const run = await flooded(() => [frame({ rsv1: true, opcode: OPCODE.text, payload: squeezed })], { keepOpen: true });

    expect(run.outcome).toBe('the connection is closed');
    expect(run.growth).toBeLessThan(INFLATE_LIMIT);
    expect(run.rssGrowth).toBeLessThan(GROWTH_LIMIT / 2);
    expect(run.offered).toBeUndefined();
    expect(squeezed.length).toBeLessThan(MIB);
  });

  // the budget of a connection is above what a large profile gives: every cookie in one reply, then each origin's storage
  it('a 30 MiB reply and five of 10 MiB are read on one connection (control)', async () => {
    const sizes = [30, 10, 10, 10, 10, 10];
    let asked = 0;
    const peer = await startPeer({
      onFrame: (_frame, { socket }) => {
        const body = JSON.stringify({ id: asked + 1, result: { pad: 'x'.repeat(sizes[asked]! * MIB) } });
        asked += 1;
        socket.write(frame({ opcode: OPCODE.text, payload: Buffer.from(body) }));
      },
    });
    const connection = await connectCdp(peer.url);

    const read: number[] = [];
    for (const _size of sizes) read.push(((await connection.send('Storage.getCookies')).pad as string).length / MIB);

    expect(read).toEqual(sizes);
    await closePeers();
  });

  // positive controls: the limits do not cut a reply of the size Chrome gives for a large profile
  it.each([
    ['in one frame', 1],
    ['in 1 MiB frames', 20],
  ] as const)('a 20 MiB reply %s is read', async (_how, frames) => {
    const body = JSON.stringify({ id: 1, result: { pad: 'x'.repeat(20 * MIB - 40) } });
    const bytes = Buffer.from(body);
    const size = Math.ceil(bytes.length / frames);
    const peer = await hostile(function* () {
      for (let index = 0; index < frames; index += 1) {
        yield frame({
          fin: index === frames - 1,
          opcode: index === 0 ? OPCODE.text : OPCODE.continuation,
          payload: bytes.subarray(index * size, (index + 1) * size),
        });
      }
    });
    const connection = await connectCdp(peer.url);

    const reply = await connection.send('Storage.getCookies');

    expect((reply.pad as string).length).toBe(20 * MIB - 40);
    await connection.close();
  });
});
