// A connection to Chrome's DevTools endpoint over Node's own WebSocket. It attaches to nothing by itself, so the
// person's other tabs are not touched (D275). A WebSocket handshake follows no redirect, and no error made here carries
// what the other side sent (D276).
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { get } from 'node:http';
import type { Socket } from 'node:net';

export type CdpMessage = Record<string, unknown>;

export interface CdpConnection {
  /** A protocol command, of the browser or of the attached session `sessionId`. Rejects with a fixed text. */
  send(method: string, params?: CdpMessage, sessionId?: string): Promise<CdpMessage>;
  /** Calls `handler` for every event `method`, of any session. */
  on(method: string, handler: (params: CdpMessage, sessionId?: string) => void): void;
  /** Resolves once the socket is closed. */
  close(): Promise<void>;
}

/** Opens the connection to a `ws:` address. */
export type CdpConnect = (address: string) => Promise<CdpConnection>;

/** The error of a connection that could not be made: only whether anything listens is kept of what happened. */
function connectFailed(cause: unknown): Error {
  const failed = cause as { code?: string; errors?: Array<{ code?: string }> } | undefined;
  return Object.assign(new Error('the connection failed'), { code: failed?.code ?? failed?.errors?.[0]?.code });
}

interface Reply {
  id?: number;
  method?: string;
  params?: CdpMessage;
  sessionId?: string;
  result?: CdpMessage;
  error?: unknown;
}

/** A frame as a protocol message, or undefined: a throw in the socket's listener would print what the frame holds. */
function replyOf(data: unknown): Reply | undefined {
  try {
    const reply: unknown = JSON.parse(String(data));
    return typeof reply === 'object' && reply !== null ? reply : undefined;
  } catch {
    return undefined;
  }
}

const PROXY_VARIABLES = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy'];
const PROXY_FLAG = '--use-env-proxy';

/** Node takes `_` for `-` in the name of an option. */
const asFlag = (option: string): string => option.replaceAll('_', '-');

/**
 * Whether Node was told to send its own connections through a proxy of the environment. Its WebSocket then asks the
 * proxy even for an address on this computer. A NO_PROXY that would cover it is not read.
 */
export function isProxiedByNode(env: Readonly<Record<string, string | undefined>>, execArgv = process.execArgv): boolean {
  const isAsked =
    env.NODE_USE_ENV_PROXY === '1' ||
    execArgv.some((argument) => asFlag(argument) === PROXY_FLAG) ||
    asFlag(env.NODE_OPTIONS ?? '').includes(PROXY_FLAG);
  return isAsked && PROXY_VARIABLES.some((name) => env[name]);
}

/**
 * The most that one message may hold, in bytes read from the socket and in characters once it is a text. Chrome's reply
 * to `Storage.getCookies` is a few MB for a large profile. Node's WebSocket has no such limit of its own: it buffers every
 * frame of a message, however many there are, and a frame may declare 2 GiB (security review 3, F1).
 */
export const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
/** undici's diagnostics channel: it publishes the socket of each connection it makes (documented in undici's docs). */
const CONNECTED_CHANNEL = 'undici:client:connected';

/**
 * Calls `onSocket` with the socket that Node's WebSocket opens to `port`, once. Node's WebSocket gives no way to reach its
 * socket, and so none to stop reading from a peer that never ends a message; this channel is the way to it. Returns what
 * stops the watch.
 */
function watchSocketTo(port: number, onSocket: (socket: Socket) => void): () => void {
  const listener = (message: unknown): void => {
    const { socket } = message as { socket?: Socket };
    if (socket?.remotePort !== port) return;
    unsubscribe(CONNECTED_CHANNEL, listener);
    onSocket(socket);
  };
  subscribe(CONNECTED_CHANNEL, listener);
  return () => unsubscribe(CONNECTED_CHANNEL, listener);
}

/** The port of a `ws:` or `wss:` address. */
const portOf = (address: URL): number => Number(address.port || (address.protocol === 'wss:' ? 443 : 80));

export const connectCdp: CdpConnect = (address) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(address);
    const waiting = new Map<number, { resolve: (result: CdpMessage) => void; reject: (error: Error) => void }>();
    const listeners = new Map<string, Array<(params: CdpMessage, sessionId?: string) => void>>();
    let lastId = 0;
    let isOver = false;
    let ended = (): void => {};
    const closed = new Promise<void>((done) => (ended = done));
    let raw: Socket | undefined;
    // bytes read from the socket, and the count when the last message was delivered: the difference is what a message
    // that has not ended holds
    let received = 0;
    let delivered = 0;

    const over = (): void => {
      isOver = true;
      stopWatching();
      for (const request of waiting.values()) request.reject(new Error('the connection is closed'));
      waiting.clear();
      ended();
    };
    // the peer is not Chrome, or not well: the socket is cut, which frees what Node's WebSocket holds, and the reads fail
    const cut = (): void => {
      if (raw) raw.destroy();
      else socket.close();
      over();
    };
    const stopWatching = watchSocketTo(portOf(new URL(address)), (opened) => {
      raw = opened;
      opened.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received - delivered > MAX_MESSAGE_BYTES) cut();
      });
    });
    socket.addEventListener('error', (event) => {
      reject(connectFailed((event as unknown as { error?: { cause?: unknown } }).error?.cause));
    });
    socket.addEventListener('close', () => {
      reject(connectFailed(undefined));
      over();
    });
    socket.addEventListener('message', (event) => {
      delivered = received;
      if (typeof event.data === 'string' && event.data.length > MAX_MESSAGE_BYTES) return cut();
      const reply = replyOf(event.data);
      if (!reply) return;
      if (reply.id === undefined) {
        for (const handler of listeners.get(reply.method ?? '') ?? []) handler(reply.params ?? {}, reply.sessionId);
        return;
      }
      const request = waiting.get(reply.id);
      waiting.delete(reply.id);
      if (reply.error === undefined) request?.resolve(reply.result ?? {});
      else request?.reject(new Error('Chrome refused a command'));
    });
    socket.addEventListener('open', () =>
      resolve({
        send: (method, params = {}, sessionId) =>
          new Promise((done, fail) => {
            if (isOver) return fail(new Error('the connection is closed'));
            lastId += 1;
            waiting.set(lastId, { resolve: done, reject: fail });
            socket.send(JSON.stringify({ id: lastId, method, params, ...(sessionId ? { sessionId } : {}) }));
          }),
        on: (method, handler) => void listeners.set(method, [...(listeners.get(method) ?? []), handler]),
        close: () => {
          socket.close();
          return closed;
        },
      }),
    );
  });

/** The most of a `/json/version` answer that is read: Chrome's is a few hundred characters. */
const MAX_VERSION_LENGTH = 64 * 1024;
/** How long `/json/version` may take to answer in full. */
const VERSION_TIMEOUT_MS = 5_000;

/**
 * The `webSocketDebuggerUrl` that the `http:` address `endpoint` gives for its browser, or undefined when it gives none,
 * answers with more than MAX_VERSION_LENGTH or takes longer than VERSION_TIMEOUT_MS. A redirect is not followed and no
 * proxy is asked. Rejects only when the request itself fails.
 */
export function browserAddressAt(endpoint: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    // a new agent of its own: the global one may be set up to go through a proxy
    const request = get(new URL('/json/version', endpoint), { agent: false }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > MAX_VERSION_LENGTH) giveUp();
      });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode !== 200) return resolve(undefined);
        try {
          const address = (JSON.parse(body) as { webSocketDebuggerUrl?: unknown }).webSocketDebuggerUrl;
          resolve(typeof address === 'string' ? address : undefined);
        } catch {
          resolve(undefined);
        }
      });
    });
    // resolved first: what destroying the request raises then changes nothing
    const giveUp = (): void => {
      resolve(undefined);
      request.destroy();
    };
    const timer = setTimeout(giveUp, VERSION_TIMEOUT_MS);
    request.on('close', () => clearTimeout(timer));
    request.on('error', reject);
  });
}
