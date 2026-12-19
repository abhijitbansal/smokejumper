// The WebSocket client of the connection to Chrome, on node:http (D296). It asks for no extension, so nothing is ever
// inflated, and `ws-frames.ts` bounds what one message may hold. It asks no proxy, follows no redirect, and no error it
// makes carries what the other side sent (D276).
import { createHash, randomBytes } from 'node:crypto';
import { request, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { encodeFrame, frameReader, OPCODE } from './ws-frames';

/**
 * How long the reply to the handshake may take. Chrome holds it while its Allow dialog is open, and the command gives the
 * person 60 s for that (`CONNECT_TIMEOUT_MS`): this is the backstop behind it, not a tighter bound.
 */
export const HANDSHAKE_TIMEOUT_MS = 65_000;
/** How long the server may take to end the connection after a close frame, before the socket is cut. */
export const CLOSE_WAIT_MS = 2_000;
/** The most that may wait to be sent: a peer that reads nothing would otherwise fill the memory with pongs. */
export const MAX_UNSENT_BYTES = 1024 * 1024;
const ACCEPT_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const KEY_BYTES = 16;
/** Status 1000, "normal closure". */
const NORMAL_CLOSURE = Buffer.from([0x03, 0xe8]);

export interface WebSocketHandlers {
  /** A text message. False refuses it, and the socket is destroyed. */
  onText(text: string): boolean | void;
  /** Called once, when the connection is over, whoever ended it. */
  onClose(): void;
}

export interface WebSocketClient {
  /** Sends a text message. False when the connection is over or ending, and nothing was sent. */
  send(text: string): boolean;
  /** Sends a close frame and resolves once the socket is closed, within CLOSE_WAIT_MS. */
  close(): Promise<void>;
  /** Destroys the socket, so that nothing more is read from it. */
  cut(): void;
}

/**
 * The code of a failed connection. Node gives the attempts on the several addresses of a name (`localhost`) as one error
 * that holds them all, and its own code is that of the first: a refusal of any of them is the answer, because it is how
 * nothing listening is told.
 */
export function failureCode(cause: unknown): string | undefined {
  const failed = cause as { code?: string; errors?: Array<{ code?: string }> } | null | undefined;
  const codes = [failed?.code, ...(failed?.errors ?? []).map((attempt) => attempt.code)];
  return codes.includes('ECONNREFUSED') ? 'ECONNREFUSED' : codes.find(Boolean);
}

/** The error of a connection that could not be made: only whether anything listens is kept of what happened. */
function connectFailed(cause: unknown): Error {
  return Object.assign(new Error('the connection failed'), { code: failureCode(cause) });
}

/** True for a reply that upgrades to WebSocket, shows it read `key`, and adds nothing that was not asked for. */
function isAccepted({ statusCode, headers }: IncomingMessage, key: string): boolean {
  return (
    statusCode === 101 &&
    headers.upgrade?.toLowerCase() === 'websocket' &&
    headers['sec-websocket-accept'] === createHash('sha1').update(`${key}${ACCEPT_GUID}`).digest('base64') &&
    headers['sec-websocket-extensions'] === undefined &&
    headers['sec-websocket-protocol'] === undefined
  );
}

/** The upgraded socket of `address`, and the bytes that came after the reply. */
function handshake(address: string, signal?: AbortSignal): Promise<{ socket: Socket; head: Buffer }> {
  const url = new URL(address);
  // Chrome's DevTools is plain ws: on this computer; there is no TLS here
  if (url.protocol !== 'ws:' || signal?.aborted) return Promise.reject(connectFailed(undefined));
  url.protocol = 'http:';
  const key = randomBytes(KEY_BYTES).toString('base64');
  return new Promise((resolve, reject) => {
    // a new agent of its own: the global one may be set up to go through a proxy
    const attempt = request(url, {
      agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key },
    });
    // the wait is over: an abort from here on is not for the handshake, and the socket is left as it is
    const settled = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', giveUp);
    };
    const giveUp = (cause?: unknown): void => {
      settled();
      reject(connectFailed(cause));
      attempt.destroy();
    };
    const timer = setTimeout(giveUp, HANDSHAKE_TIMEOUT_MS);
    signal?.addEventListener('abort', giveUp);
    // any answer but the upgrade, a redirect included: its body is not read
    attempt.on('response', () => giveUp());
    attempt.on('error', giveUp);
    attempt.on('upgrade', (response, socket: Socket, head) => {
      settled();
      // a command is one small write that waits for its answer: held back by Nagle's algorithm, each would cost a delayed ACK
      socket.setNoDelay(true);
      if (isAccepted(response, key)) return resolve({ socket, head });
      socket.destroy();
      reject(connectFailed(undefined));
    });
    attempt.end();
  });
}

/** How the connection on `socket` is written to and ended: by a close frame, by a cut or by the other side. */
function lifeOf(socket: Socket, onClose: () => void) {
  let state: 'open' | 'closing' | 'closed' = 'open';
  let ended = (): void => {};
  const closed = new Promise<void>((done) => (ended = done));
  let timer: ReturnType<typeof setTimeout> | undefined;

  const over = (): void => {
    if (state === 'closed') return;
    state = 'closed';
    clearTimeout(timer);
    onClose();
    ended();
  };
  // the socket is destroyed, so nothing more is read from it
  const cut = (): void => {
    socket.destroy();
    over();
  };
  const write = (opcode: number, payload: Buffer): void => {
    if (socket.destroyed) return;
    if (socket.writableLength > MAX_UNSENT_BYTES) return cut();
    socket.write(encodeFrame(opcode, payload));
  };
  const sayClose = (status: Buffer): void => {
    if (state !== 'open') return;
    state = 'closing';
    timer = setTimeout(cut, CLOSE_WAIT_MS);
    write(OPCODE.close, status);
  };
  socket.on('error', () => {});
  socket.on('close', over);
  return { closed, write, sayClose, cut, state: () => state };
}

/** A close frame may say these statuses (RFC 6455 section 7.4): the rest are reserved, or are not to be sent. */
const isSendable = (status: number): boolean =>
  (status >= 1000 && status <= 1003) || (status >= 1007 && status <= 1011) || (status >= 3000 && status <= 4999);

/** The status to answer the close that says `payload`: its own where that may be sent, else 1000; none for none. */
function answerTo(payload: Buffer): Buffer {
  if (payload.length === 0) return payload;
  return isSendable(payload.readUInt16BE(0)) ? payload.subarray(0, NORMAL_CLOSURE.length) : NORMAL_CLOSURE;
}

/** The connection on an upgraded `socket`. */
function clientOf(socket: Socket, head: Buffer, handlers: WebSocketHandlers): WebSocketClient {
  const life = lifeOf(socket, handlers.onClose);
  const read = frameReader({
    text: (text) => {
      // a cut in the middle of a chunk ends the delivery too
      if (life.state() !== 'closed' && handlers.onText(text) === false) life.cut();
    },
    ping: (payload) => life.write(OPCODE.pong, payload),
    close: (payload) => {
      life.sayClose(answerTo(payload));
      socket.end();
    },
    fail: life.cut,
  });

  read(head);
  socket.on('data', read);
  return {
    send: (text) => {
      if (life.state() !== 'open') return false;
      life.write(OPCODE.text, Buffer.from(text));
      return !socket.destroyed;
    },
    close: () => {
      life.sayClose(NORMAL_CLOSURE);
      return life.closed;
    },
    cut: life.cut,
  };
}

/** Opens a WebSocket to a `ws:` address. Rejects with `the connection failed` and, where there is one, the error code. */
export async function openWebSocket(address: string, handlers: WebSocketHandlers, signal?: AbortSignal): Promise<WebSocketClient> {
  const { socket, head } = await handshake(address, signal);
  return clientOf(socket, head, handlers);
}
