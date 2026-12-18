// A WebSocket server made by hand on node:net, for what a real one would never send. It reads the client's frames with
// its own small decoder, so no test checks the client with the client.
import { createHash } from 'node:crypto';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** A server frame, unmasked. `declared` is the length the header claims, when it is not the length of the payload. */
export function serverFrame(input: { fin?: boolean; rsv1?: boolean; opcode: number; payload: Buffer; declared?: number }): Buffer {
  const { fin = true, rsv1 = false, opcode, payload, declared = payload.length } = input;
  const first = (fin ? 0x80 : 0) | (rsv1 ? 0x40 : 0) | opcode;
  if (declared < 126) return Buffer.concat([Buffer.from([first, declared]), payload]);
  if (declared < 65_536) return Buffer.concat([Buffer.from([first, 126, declared >> 8, declared & 255]), payload]);
  const head = Buffer.alloc(10);
  head[0] = first;
  head[1] = 127;
  head.writeBigUInt64BE(BigInt(declared), 2);
  return Buffer.concat([head, payload]);
}

export interface ClientFrame {
  opcode: number;
  isMasked: boolean;
  payload: Buffer;
}

/** The whole frames at the start of `bytes`, and what is left of it. */
function clientFrames(bytes: Buffer): { frames: ClientFrame[]; rest: Buffer } {
  const frames: ClientFrame[] = [];
  let at = 0;
  for (;;) {
    if (bytes.length - at < 2) break;
    const short = bytes[at + 1]! & 0x7f;
    const headLength = short === 126 ? 4 : short === 127 ? 10 : 2;
    const isMasked = (bytes[at + 1]! & 0x80) !== 0;
    const start = at + headLength + (isMasked ? 4 : 0);
    if (bytes.length < start) break;
    const length = short === 126 ? bytes.readUInt16BE(at + 2) : short === 127 ? Number(bytes.readBigUInt64BE(at + 2)) : short;
    if (bytes.length < start + length) break;
    const mask = bytes.subarray(at + headLength, start);
    const payload = Buffer.from(bytes.subarray(start, start + length));
    if (isMasked) for (let index = 0; index < length; index += 1) payload[index] = payload[index]! ^ mask[index % 4]!;
    frames.push({ opcode: bytes[at]! & 0x0f, isMasked, payload });
    at = start + length;
  }
  return { frames, rest: bytes.subarray(at) };
}

export interface Connection {
  socket: Socket;
  /** the request line and headers, without the empty line */
  request: string;
  /** the value of a request header, by its lower-case name */
  header: (name: string) => string | undefined;
  /** the whole frames the client has sent so far */
  frames: ClientFrame[];
  /** resolves once the socket is gone, whoever ended it */
  gone: Promise<void>;
}

export interface PeerOptions {
  /** the whole reply to the handshake; default: a correct 101 */
  reply?: (connection: Connection) => string | null;
  /** bytes written in the same write as the reply */
  after?: Buffer;
  /** called for every frame of the client */
  onFrame?: (frame: ClientFrame, connection: Connection) => void;
}

/** The reply that accepts `connection`, with `extra` header lines. */
export function accept(connection: Connection, extra: string[] = []): string {
  const key = connection.header('sec-websocket-key') ?? '';
  const value = createHash('sha1').update(`${key}${GUID}`).digest('base64');
  return [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${value}`,
    ...extra,
    '',
    '',
  ].join('\r\n');
}

export interface Peer {
  port: number;
  url: string;
  connections: Connection[];
  /** the first connection, once its request has arrived */
  connected: Promise<Connection>;
}

const open = new Set<{ server: Server; sockets: Set<Socket> }>();

/** Ends every server of the file: call in afterEach. */
export async function closePeers(): Promise<void> {
  await Promise.all(
    [...open].map((peer) => {
      open.delete(peer);
      for (const socket of peer.sockets) socket.destroy();
      return new Promise((done) => peer.server.close(done));
    }),
  );
}

/** Reads the request of `socket`, answers it, then collects frames. */
function serve(socket: Socket, options: PeerOptions, arrived: (connection: Connection) => void): void {
  let buffered: Buffer = Buffer.alloc(0);
  let connection: Connection | undefined;
  let isGone = (): void => {};
  const gone = new Promise<void>((done) => (isGone = done));
  socket.on('error', () => {});
  socket.on('close', () => isGone());
  socket.on('data', (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    if (!connection) {
      const end = buffered.indexOf('\r\n\r\n');
      if (end === -1) return;
      const request = buffered.subarray(0, end).toString('latin1');
      const headers = new Map(
        request.split('\r\n').slice(1).map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]),
      );
      buffered = buffered.subarray(end + 4);
      connection = { socket, request, header: (name) => headers.get(name), frames: [], gone };
      const reply = options.reply ? options.reply(connection) : accept(connection);
      if (reply !== null) socket.write(Buffer.concat([Buffer.from(reply, 'latin1'), options.after ?? Buffer.alloc(0)]));
      arrived(connection);
    }
    const read = clientFrames(buffered);
    buffered = read.rest;
    for (const frame of read.frames) {
      connection.frames.push(frame);
      options.onFrame?.(frame, connection);
    }
  });
}

/** A loopback server on port 0 that speaks as `options` say. */
export async function startPeer(options: PeerOptions = {}): Promise<Peer> {
  const sockets = new Set<Socket>();
  const connections: Connection[] = [];
  let arrived = (_connection: Connection): void => {};
  const connected = new Promise<Connection>((done) => (arrived = done));
  const server = createServer((socket) => {
    // as Chrome does: without it a peer that answers in two small writes waits about 40 ms on Linux for each (measured on CI: 1,000 round trips did not end in 3 s)
    socket.setNoDelay(true);
    sockets.add(socket);
    serve(socket, options, (connection) => {
      connections.push(connection);
      arrived(connection);
    });
  });
  open.add({ server, sockets });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return { port, url: `ws://127.0.0.1:${port}/devtools/browser/x?a=1`, connections, connected };
}
