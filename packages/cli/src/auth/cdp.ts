// A connection to Chrome's DevTools endpoint over a WebSocket client of our own (ws-client.ts, D296). It attaches to
// nothing by itself, so the person's other tabs are not touched (D275). Neither the handshake nor the version lookup
// follows a redirect or asks a proxy, and no error made here carries what the other side sent (D276).
import { get } from 'node:http';
import { hasTooManyValues } from './chrome-reply';
import { openWebSocket } from './ws-client';

export { MAX_MESSAGE_BYTES } from './ws-frames';

export type CdpMessage = Record<string, unknown>;

export interface CdpConnection {
  /** A protocol command, of the browser or of the attached session `sessionId`. Rejects with a fixed text. */
  send(method: string, params?: CdpMessage, sessionId?: string): Promise<CdpMessage>;
  /** Calls `handler` for every event `method`, of any session. */
  on(method: string, handler: (params: CdpMessage, sessionId?: string) => void): void;
  /** Resolves once the socket is closed. */
  close(): Promise<void>;
}

/** Opens the connection to a `ws:` address; aborting `signal` ends the wait for it, not a connection that is made. */
export type CdpConnect = (address: string, signal?: AbortSignal) => Promise<CdpConnection>;

/**
 * The most commands that may wait for an answer. A read has one of its own at a time and answers each paused request of
 * one empty page; a peer that pauses requests and answers nothing would otherwise make this process keep them all.
 */
export const MAX_WAITING_COMMANDS = 256;

interface Reply {
  id?: number;
  method?: string;
  params?: CdpMessage;
  sessionId?: string;
  result?: CdpMessage;
  error?: unknown;
}

/** A frame as a protocol message, or undefined: a throw in the socket's listener would print what the frame holds. */
function replyOf(data: string): Reply | undefined {
  try {
    const reply: unknown = JSON.parse(data);
    return typeof reply === 'object' && reply !== null ? reply : undefined;
  } catch {
    return undefined;
  }
}

interface Waiting {
  resolve: (result: CdpMessage) => void;
  reject: (error: Error) => void;
}

const closedError = (): Error => new Error('the connection is closed');

export const connectCdp: CdpConnect = async (address, signal) => {
  const waiting = new Map<number, Waiting>();
  const listeners = new Map<string, Array<(params: CdpMessage, sessionId?: string) => void>>();
  let lastId = 0;

  const dispatch = (reply: Reply): void => {
    if (reply.id === undefined) {
      for (const handler of listeners.get(reply.method ?? '') ?? []) handler(reply.params ?? {}, reply.sessionId);
      return;
    }
    const request = waiting.get(reply.id);
    waiting.delete(reply.id);
    if (reply.error === undefined) request?.resolve(reply.result ?? {});
    else request?.reject(new Error('Chrome refused a command'));
  };
  /** False ends the connection: the message is not parsed. */
  const receive = (text: string): boolean => {
    if (hasTooManyValues(text)) return false;
    const reply = replyOf(text);
    if (reply) dispatch(reply);
    return true;
  };
  const onClose = (): void => {
    for (const request of waiting.values()) request.reject(closedError());
    waiting.clear();
  };
  const socket = await openWebSocket(address, { onText: receive, onClose }, signal);

  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        if (waiting.size >= MAX_WAITING_COMMANDS) {
          socket.cut();
          return reject(closedError());
        }
        lastId += 1;
        waiting.set(lastId, { resolve, reject });
        if (socket.send(JSON.stringify({ id: lastId, method, params, ...(sessionId ? { sessionId } : {}) }))) return;
        waiting.delete(lastId);
        reject(closedError());
      }),
    on: (method, handler) => void listeners.set(method, [...(listeners.get(method) ?? []), handler]),
    close: () => socket.close(),
  };
};

/** The most of a `/json/version` answer that is read: Chrome's is a few hundred characters. */
const MAX_VERSION_LENGTH = 64 * 1024;
/** How long `/json/version` may take to answer in full. */
const VERSION_TIMEOUT_MS = 5_000;

/**
 * What `/json/version` says of a browser: the address of its WebSocket and its own name (the `Browser` field), each when given.
 * `unreadable`: something answered that could not be read as a version (not a 200, not JSON, not an object, an address that
 * is not text, more than MAX_VERSION_LENGTH, or no answer within VERSION_TIMEOUT_MS). That is not the same as an answer
 * with no address, which is what Chrome's own toggle gives; nothing can be said of what such a program does next (B3).
 */
export interface BrowserVersion {
  ws?: string;
  product?: string;
  unreadable?: true;
}

const UNREADABLE: BrowserVersion = { unreadable: true };

/**
 * The `webSocketDebuggerUrl` that the `http:` address `endpoint` gives for its browser, or undefined when it gives none,
 * answers with more than MAX_VERSION_LENGTH or takes longer than VERSION_TIMEOUT_MS. A redirect is not followed and no
 * proxy is asked. Rejects only when the request itself fails.
 */
export async function browserAddressAt(endpoint: string): Promise<string | undefined> {
  return (await browserVersionAt(endpoint)).ws;
}

/** The same lookup as `browserAddressAt`, with the browser's name as well. `product` is as the browser wrote it: not cut or cleaned. */
export function browserVersionAt(endpoint: string): Promise<BrowserVersion> {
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
        if (response.statusCode !== 200) return resolve({ ...UNREADABLE });
        try {
          const parsed: unknown = JSON.parse(body);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return resolve({ ...UNREADABLE });
          const { webSocketDebuggerUrl: ws, Browser: product } = parsed as { webSocketDebuggerUrl?: unknown; Browser?: unknown };
          // an address that is there and is not text is an answer that cannot be read, not one with no address
          if (ws !== undefined && typeof ws !== 'string') return resolve({ ...UNREADABLE });
          resolve({
            ...(typeof ws === 'string' ? { ws } : {}),
            ...(typeof product === 'string' ? { product } : {}),
          });
        } catch {
          resolve({ ...UNREADABLE });
        }
      });
    });
    // resolved first: what destroying the request raises then changes nothing
    const giveUp = (): void => {
      resolve({ ...UNREADABLE });
      request.destroy();
    };
    const timer = setTimeout(giveUp, VERSION_TIMEOUT_MS);
    request.on('close', () => clearTimeout(timer));
    request.on('error', reject);
  });
}
