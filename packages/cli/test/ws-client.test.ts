// The WebSocket client of the connection to Chrome, against servers made by hand: what it asks for, what it refuses,
// how it answers and how it ends. No wall-clock margin: an event, a promise or a fake timer ends every wait; a poll for
// bytes the peer has seen has a limit of EVENT_WAIT_MS, which only a run that has failed reaches.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONNECT_TIMEOUT_MS } from '../src/auth/chrome-attach';
import { CLOSE_WAIT_MS, failureCode, HANDSHAKE_TIMEOUT_MS, openWebSocket, type WebSocketClient } from '../src/auth/ws-client';
import { OPCODE } from '../src/auth/ws-frames';
import { accept, closePeers, serverFrame, startPeer, type Peer, type PeerOptions } from './ws-peer';

const MARKER = 'SJ-MARKER-7f3a9c';
/** How long a poll waits for what the peer or the client has been sent; vitest's default of 1 s is too short for a loaded CI runner. */
const EVENT_WAIT_MS = 10_000;

afterEach(async () => {
  vi.useRealTimers();
  await closePeers();
});

/** A client of `peer`, and what it has been told. */
async function connected(options: PeerOptions = {}) {
  const peer = await startPeer(options);
  const texts: string[] = [];
  let closes = 0;
  let isClosed = (): void => {};
  const closed = new Promise<void>((done) => (isClosed = done));
  const client: WebSocketClient = await openWebSocket(peer.url, {
    onText: (text) => void texts.push(text),
    onClose: () => {
      closes += 1;
      isClosed();
    },
  });
  const connection = await peer.connected;
  return { peer, client, connection, texts, closed, closes: () => closes };
}

const silent = { onText: () => {}, onClose: () => {} };
/** The error of an attempt that must fail. */
const refusal = (url: string): Promise<Error & { code?: string }> =>
  openWebSocket(url, silent).then(
    () => {
      throw new Error('connected, and it must not');
    },
    (error: Error) => error,
  );

const textFrame = (text: string): Buffer => serverFrame({ opcode: OPCODE.text, payload: Buffer.from(text) });

describe('the handshake', () => {
  it('asks to upgrade, with a key of 16 random bytes and no extension or subprotocol', async () => {
    const { connection } = await connected();

    expect(connection.request.split('\r\n')[0]).toBe('GET /devtools/browser/x?a=1 HTTP/1.1');
    expect(connection.header('upgrade')).toBe('websocket');
    expect(connection.header('connection')).toBe('Upgrade');
    expect(connection.header('sec-websocket-version')).toBe('13');
    expect(Buffer.from(connection.header('sec-websocket-key')!, 'base64')).toHaveLength(16);
    expect(connection.header('sec-websocket-extensions')).toBeUndefined();
    expect(connection.header('sec-websocket-protocol')).toBeUndefined();
    expect(connection.header('origin')).toBeUndefined();
  });

  it('sends a new key each time', async () => {
    const first = await connected();
    const second = await connected();

    expect(first.connection.header('sec-websocket-key')).not.toBe(second.connection.header('sec-websocket-key'));
  });

  it.each([
    ['with a wrong Sec-WebSocket-Accept', () => `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${MARKER}\r\n\r\n`],
    ['with no Sec-WebSocket-Accept', () => 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'],
    ['that is a 200', () => `HTTP/1.1 200 OK\r\nContent-Length: ${MARKER.length}\r\n\r\n${MARKER}`],
    ['that is a 403', () => 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'],
    ['that is no HTTP', () => `${MARKER}\r\n\r\n`],
  ])('refuses a reply %s, with a fixed text', async (_how, reply) => {
    const peer = await startPeer({ reply });

    const error = await refusal(peer.url);

    expect(error.message).toBe('the connection failed');
    expect(JSON.stringify(error)).not.toContain(MARKER);
    // the refused socket is not kept
    await (await peer.connected).gone;
  });

  it.each([
    ['permessage-deflate', 'Sec-WebSocket-Extensions: permessage-deflate'],
    ['an empty extension header', 'Sec-WebSocket-Extensions: '],
    ['a subprotocol', 'Sec-WebSocket-Protocol: chat'],
  ])('refuses a 101 that names %s, which it did not ask for', async (_what, line) => {
    const peer = await startPeer({ reply: (connection) => accept(connection, [line]) });

    expect((await refusal(peer.url)).message).toBe('the connection failed');
  });

  it('refuses a 101 that upgrades to another protocol', async () => {
    const peer = await startPeer({ reply: (connection) => accept(connection).replace('Upgrade: websocket', 'Upgrade: h2c') });

    expect((await refusal(peer.url)).message).toBe('the connection failed');
  });

  it('accepts the name of the protocol in any case (control)', async () => {
    const { client } = await connected({ reply: (connection) => accept(connection).replace('Upgrade: websocket', 'Upgrade: WebSocket') });

    expect(client.send('x')).toBe(true);
  });

  it('follows no redirect', async () => {
    const elsewhere = await startPeer();
    const peer = await startPeer({
      reply: () => `HTTP/1.1 302 Found\r\nLocation: ${elsewhere.url}\r\nContent-Length: 0\r\n\r\n`,
    });

    await refusal(peer.url);

    expect(elsewhere.connections).toEqual([]);
  });

  it('refuses a wss: address without connecting', async () => {
    const peer = await startPeer();

    expect((await refusal(peer.url.replace('ws:', 'wss:'))).message).toBe('the connection failed');
    expect(peer.connections).toEqual([]);
  });

  it('keeps the code of a port with nothing on it, which is how Chrome not open is told', async () => {
    const peer = await startPeer();
    await closePeers();

    expect((await refusal(peer.url)).code).toBe('ECONNREFUSED');
  });

  // `localhost` is one address or two, by the machine: Node then gives a plain error or one that holds several
  it('keeps that code for a name that has several addresses', async () => {
    const peer = await startPeer();
    await closePeers();

    expect((await refusal(`ws://localhost:${peer.port}/x`)).code).toBe('ECONNREFUSED');
  });

  const coded = (code: string): Error => Object.assign(new Error(code), { code });
  it.each([
    ['a plain error', coded('ECONNREFUSED'), 'ECONNREFUSED'],
    ['several attempts, refused, with no code on the whole', new AggregateError([coded('ECONNREFUSED'), coded('ECONNREFUSED')]), 'ECONNREFUSED'],
    ['several attempts, only the second refused', Object.assign(new AggregateError([coded('EADDRNOTAVAIL'), coded('ECONNREFUSED')]), { code: 'EADDRNOTAVAIL' }), 'ECONNREFUSED'],
    ['several attempts, none refused', new AggregateError([coded('ETIMEDOUT'), coded('EHOSTUNREACH')]), 'ETIMEDOUT'],
    ['an error with no code', new Error('x'), undefined],
    ['nothing', undefined, undefined],
  ])('failureCode reads the code of %s', (_what, error, code) => {
    expect(failureCode(error)).toBe(code);
  });

  // Chrome holds the reply while its Allow dialog is open, and the command waits 60 s for the person
  it('waits longer for the reply than the command waits for the Allow dialog, then gives up', async () => {
    const peer = await startPeer({ reply: () => null });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let failure: string | undefined;
    const attempt = openWebSocket(peer.url, silent).then(
      () => {},
      (error: Error) => void (failure = error.message),
    );
    await peer.connected;

    await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS - 1);
    const before = failure;
    await vi.advanceTimersByTimeAsync(1);
    await attempt;

    expect(HANDSHAKE_TIMEOUT_MS).toBeGreaterThan(CONNECT_TIMEOUT_MS);
    expect(before).toBeUndefined();
    expect(failure).toBe('the connection failed');
  });

  it('gives up the wait for the reply when it is aborted, and lets go of the socket', async () => {
    const peer = await startPeer({ reply: () => null });
    const stop = new AbortController();
    const attempt = openWebSocket(peer.url, silent, stop.signal).then(
      () => 'connected',
      (error: Error) => error.message,
    );
    const connection = await peer.connected;

    stop.abort();

    expect(await attempt).toBe('the connection failed');
    await connection.gone;
  });

  it('connects nowhere when it is aborted already', async () => {
    const peer = await startPeer();

    const error = await openWebSocket(peer.url, silent, AbortSignal.abort()).then(
      () => 'connected',
      (failed: Error) => failed.message,
    );

    expect(error).toBe('the connection failed');
    expect(peer.connections).toEqual([]);
  });

  // the tab of the read is closed over this connection after an interrupt
  it('keeps the connection when it is aborted after the reply (control)', async () => {
    const peer = await startPeer();
    const stop = new AbortController();
    const client = await openWebSocket(peer.url, silent, stop.signal);
    const connection = await peer.connected;

    stop.abort();

    expect(client.send('still here')).toBe(true);
    await expect.poll(() => connection.frames.length, { timeout: EVENT_WAIT_MS }).toBe(1);
  });

  it('reads a frame that arrives in the same bytes as the reply', async () => {
    const { texts } = await connected({ after: textFrame('early') });

    await expect.poll(() => texts, { timeout: EVENT_WAIT_MS }).toEqual(['early']);
  });
});

describe('messages', () => {
  it.each([
    ['of 200 bytes, a 16-bit length', 200],
    ['of 70000 bytes, a 64-bit length', 70_000],
  ])('%s go both ways whole, masked from the client', async (_what, size) => {
    const sent = JSON.stringify({ pad: 'é'.repeat(size / 2) });
    const { client, connection, texts } = await connected({
      onFrame: (frame, to) => void to.socket.write(serverFrame({ opcode: OPCODE.text, payload: frame.payload })),
    });

    client.send(sent);

    await expect.poll(() => texts, { timeout: EVENT_WAIT_MS }).toEqual([sent]);
    expect(connection.frames.map((frame) => [frame.opcode, frame.isMasked])).toEqual([[OPCODE.text, true]]);
  });

  it('a ping is answered with a pong that holds the same bytes', async () => {
    const { connection } = await connected({ after: serverFrame({ opcode: OPCODE.ping, payload: Buffer.from('are you there') }) });

    await expect.poll(() => connection.frames.length, { timeout: EVENT_WAIT_MS }).toBe(1);

    expect(connection.frames[0]).toEqual({ opcode: OPCODE.pong, isMasked: true, payload: Buffer.from('are you there') });
  });

  it.each([
    ['a masked frame', Buffer.from([0x81, 0x80, 0, 0, 0, 0])],
    ['a compressed frame', serverFrame({ rsv1: true, opcode: OPCODE.text, payload: Buffer.from('x') })],
    ['a fragmented ping', serverFrame({ fin: false, opcode: OPCODE.ping, payload: Buffer.alloc(0) })],
    ['a ping of 126 bytes', serverFrame({ opcode: OPCODE.ping, payload: Buffer.alloc(126) })],
    ['a text that is not UTF-8', serverFrame({ opcode: OPCODE.text, payload: Buffer.from([0xc3, 0x28]) })],
    ['a continuation of nothing', serverFrame({ opcode: OPCODE.continuation, payload: Buffer.alloc(0) })],
  ])('%s cuts the socket, and the client is told once', async (_what, bytes) => {
    const { client, connection, texts, closed, closes } = await connected({ after: Buffer.concat([bytes, textFrame('late')]) });

    await closed;
    await connection.gone;

    expect(client.send('x')).toBe(false);
    expect(texts).toEqual([]);
    expect(closes()).toBe(1);
  });

  // a peer that pings and never reads would otherwise fill the memory with pongs that wait to be sent
  it('a peer that reads nothing it is sent is cut before the unsent bytes pile up', async () => {
    const ping = serverFrame({ opcode: OPCODE.ping, payload: Buffer.alloc(125) });
    const pings = Buffer.concat(new Array<Buffer>(200_000).fill(ping));
    const peer = await startPeer({
      reply: (connection) => {
        const reply = accept(connection);
        connection.socket.write(reply);
        connection.socket.pause();
        connection.socket.write(pings);
        return null;
      },
    });
    let isClosed = (): void => {};
    const closed = new Promise<void>((done) => (isClosed = done));

    const client = await openWebSocket(peer.url, { onText: () => {}, onClose: () => isClosed() });
    await closed;

    expect(client.send('x')).toBe(false);
  });
});

describe('the end', () => {
  /** Answers a close frame the way a server does: its own close frame, then the end of the connection. */
  const closing: PeerOptions = {
    onFrame: (frame, to) => {
      if (frame.opcode === OPCODE.close) to.socket.end(serverFrame({ opcode: OPCODE.close, payload: frame.payload }));
    },
  };

  it('close sends status 1000, and resolves when the server has ended', async () => {
    const { client, connection, closes } = await connected(closing);

    await client.close();
    await connection.gone;

    expect(connection.frames).toEqual([{ opcode: OPCODE.close, isMasked: true, payload: Buffer.from([3, 232]) }]);
    expect(closes()).toBe(1);
    expect(client.send('x')).toBe(false);
  });

  it('a close from the server is answered with its status code, and the socket is ended', async () => {
    const payload = Buffer.concat([Buffer.from([3, 233]), Buffer.from('going away')]);
    const { connection, closed } = await connected({ after: serverFrame({ opcode: OPCODE.close, payload }) });

    await closed;
    await connection.gone;

    expect(connection.frames).toEqual([{ opcode: OPCODE.close, isMasked: true, payload: Buffer.from([3, 233]) }]);
  });

  /** The status the client answers a close with that says `status`. */
  async function answered(status: number): Promise<number> {
    const payload = Buffer.from([status >> 8, status & 255]);
    const { connection, closed } = await connected({ after: serverFrame({ opcode: OPCODE.close, payload }) });
    await closed;
    await connection.gone;
    return connection.frames[0]!.payload.readUInt16BE(0);
  }

  // RFC 6455 section 7.4: these may not be sent by an endpoint, or are not defined
  it.each([0, 999, 1004, 1005, 1006, 1012, 1015, 2000, 2999, 5000, 65_535])(
    'a close that says %i is answered with 1000, not with that code',
    async (status) => {
      expect(await answered(status)).toBe(1000);
    },
  );

  it.each([1000, 1003, 1007, 1011, 3000, 4999])('a close that says %i is answered with the same (control)', async (status) => {
    expect(await answered(status)).toBe(status);
  });

  it('a server that ignores close is cut after CLOSE_WAIT_MS', async () => {
    const { client, connection, closes } = await connected();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let isDone = false;
    const done = client.close().then(() => void (isDone = true));

    await vi.advanceTimersByTimeAsync(CLOSE_WAIT_MS - 1);
    const before = isDone;
    await vi.advanceTimersByTimeAsync(1);
    await done;

    // the command gives the disconnect 5 s before it ends the process by hand
    expect(CLOSE_WAIT_MS).toBeLessThan(5_000);
    expect(before).toBe(false);
    expect(closes()).toBe(1);
    await connection.gone;
  });

  it('a server that hangs up tells the client', async () => {
    const { connection, closed, client } = await connected();

    connection.socket.destroy();
    await closed;

    expect(client.send('x')).toBe(false);
    await client.close();
  });
});
