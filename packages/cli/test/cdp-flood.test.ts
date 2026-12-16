// What a port that is not Chrome can do to the connection (security review 3, F1): Node's WebSocket buffers a whole
// message, however many frames it has, and inflates permessage-deflate without a limit. A loopback server that sends
// frames until the client goes away stands in for it. No wall-clock margin: the client's own answer ends each test.
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { constants, deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { connectCdp, type CdpConnection } from '../src/auth/cdp';

const MIB = 1024 * 1024;
/** What the server is willing to send in all; more than the client may take, less than a CI machine can hold. */
const SERVER_TOTAL = 512 * MIB;
/** What the process may hold more than before the connection, for one message in flight (a limit, not a measurement). */
const GROWTH_LIMIT = 256 * MIB;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const OPCODE = { continuation: 0, text: 1 } as const;

/** A server frame, unmasked. `declared` is the length the header claims, when it is not the length of the payload. */
function frame(input: { fin: boolean; rsv1?: boolean; opcode: number; payload: Buffer; declared?: number }): Buffer {
  const { fin, rsv1 = false, opcode, payload, declared = payload.length } = input;
  const first = (fin ? 0x80 : 0) | (rsv1 ? 0x40 : 0) | opcode;
  if (declared < 126) return Buffer.concat([Buffer.from([first, declared]), payload]);
  if (declared < 65536) return Buffer.concat([Buffer.from([first, 126, declared >> 8, declared & 255]), payload]);
  const head = Buffer.alloc(10);
  head[0] = first;
  head[1] = 127;
  head.writeUInt32BE(Math.floor(declared / 2 ** 32), 2);
  head.writeUInt32BE(declared % 2 ** 32, 6);
  return Buffer.concat([head, payload]);
}

interface Hostile {
  url: string;
  /** bytes written to the client after the handshake */
  sent: () => number;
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
 * has gone, then ends the socket. It ignores a close frame, as a hostile one would. `deflate` accepts the offer of the
 * extension.
 */
async function hostile(chunks: () => Iterable<Buffer>, options: { deflate?: boolean; keepOpen?: boolean } = {}): Promise<Hostile> {
  let sent = 0;
  let isGone = (): void => {};
  const gone = new Promise<void>((resolve) => (isGone = resolve));
  const sockets = new Set<Socket>();
  const server = createServer();
  server.on('upgrade', (req, upgraded) => {
    const socket = upgraded as Socket;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', isGone);
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}${GUID}`).digest('base64');
    const extension = options.deflate ? 'Sec-WebSocket-Extensions: permessage-deflate\r\n' : '';
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${extension}\r\n`);
    socket.once('data', () => {
      void (async () => {
        for (const chunk of chunks()) {
          if (socket.destroyed) return;
          sent += chunk.length;
          if (!socket.write(chunk)) await Promise.race([new Promise((done) => socket.once('drain', done)), gone]);
        }
        // the client is told that nothing more comes, unless it must be left to inflate what it has (Node's WebSocket
        // drops a message that is still being inflated when the socket closes)
        if (!options.keepOpen) socket.end();
      })();
    });
  });
  servers.push({ server, sockets });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/devtools/browser/x`, sent: () => sent, gone };
}

/** Writes `count` pieces of `size` bytes, made one at a time. */
function* pieces(count: number, make: (index: number) => Buffer): Generator<Buffer> {
  for (let index = 0; index < count; index += 1) yield make(index);
}

const spaces = Buffer.alloc(MIB, ' ');

/** The client asks one thing, which the server answers with `chunks`; what the client says then and how much it holds. */
async function flooded(chunks: () => Iterable<Buffer>, options: { deflate?: boolean } = {}) {
  const peer = await hostile(chunks, options);
  const before = process.memoryUsage().arrayBuffers;
  // the most the process held while the peer was sending: what it holds once the connection is gone says nothing
  let peak = 0;
  const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().arrayBuffers - before)), 2);
  try {
    const connection: CdpConnection = await connectCdp(peer.url);
    const asked = connection.send('Browser.getVersion');
    const outcome = await asked.then(
      () => 'answered',
      (error: Error) => error.message,
    );
    await connection.close();
    return { outcome, growth: peak, sent: peer.sent() };
  } finally {
    clearInterval(sampler);
  }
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

  it('a frame that declares 1 GiB ends the connection, and the process does not hold what came of it', async () => {
    const run = await flooded(function* () {
      yield frame({ fin: true, opcode: OPCODE.text, payload: Buffer.alloc(0), declared: 1024 * MIB });
      yield* pieces(SERVER_TOTAL / MIB, () => spaces);
    });

    expect(run.outcome).toBe('the connection is closed');
    expect(run.growth).toBeLessThan(GROWTH_LIMIT);
    expect(run.sent).toBeLessThan(SERVER_TOTAL);
  });

  it('a compressed message that inflates to 40 MiB, from 40 KB on the wire, ends the connection too', async () => {
    const squeezed = deflateRawSync(Buffer.alloc(40 * MIB, ' '), { finishFlush: constants.Z_SYNC_FLUSH }).subarray(0, -4);
    // not ended by the server: a text that was never delivered must not be what ends the wait
    const peer = await hostile(() => [frame({ fin: true, rsv1: true, opcode: OPCODE.text, payload: squeezed })], {
      deflate: true,
      keepOpen: true,
    });
    const connection = await connectCdp(peer.url);

    await expect(connection.send('Storage.getCookies')).rejects.toThrow('the connection is closed');

    expect(squeezed.length).toBeLessThan(MIB);
    await connection.close();
  });

  // NOT COVERED, and not fixed (P22, D294): a compressed message. Its frames are small on the wire, so no limit on the bytes
  // read sees them, and Node's WebSocket inflates every frame it holds before anything can be cut. Refusing the extension is
  // no way out either: Chrome negotiates permessage-deflate (measured on the headless Chromium of the tests). This control
  // only shows that the byte limit leaves a compressed reply alone.
  it('a reply compressed with permessage-deflate, which Chrome negotiates, is read', async () => {
    const body = Buffer.from(JSON.stringify({ id: 1, result: { cookies: 'x'.repeat(MIB) } }));
    // a sync flush, and the 00 00 ff ff that ends it is left off the wire: the client adds it back
    const squeezed = deflateRawSync(body, { finishFlush: constants.Z_SYNC_FLUSH }).subarray(0, -4);
    const peer = await hostile(() => [frame({ fin: true, rsv1: true, opcode: OPCODE.text, payload: squeezed })], {
      deflate: true,
      keepOpen: true,
    });
    const connection = await connectCdp(peer.url);

    const reply = await connection.send('Storage.getCookies');

    // no close here: this server ignores a close frame, and the afterEach drops its sockets
    expect((reply.cookies as string).length).toBe(MIB);
    expect(squeezed.length).toBeLessThan(MIB / 100);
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
