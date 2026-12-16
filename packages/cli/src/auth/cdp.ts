// A connection to Chrome's DevTools endpoint over Node's own WebSocket. It attaches to nothing by itself, so the
// person's other tabs are not touched (D275). A WebSocket handshake follows no redirect, and no error made here carries
// what the other side sent (D276).
import { get } from 'node:http';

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

export const connectCdp: CdpConnect = (address) =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(address);
    const waiting = new Map<number, { resolve: (result: CdpMessage) => void; reject: (error: Error) => void }>();
    const listeners = new Map<string, Array<(params: CdpMessage, sessionId?: string) => void>>();
    let lastId = 0;
    let isOver = false;
    let ended = (): void => {};
    const closed = new Promise<void>((done) => (ended = done));

    const over = (): void => {
      isOver = true;
      for (const request of waiting.values()) request.reject(new Error('the connection is closed'));
      waiting.clear();
      ended();
    };
    socket.addEventListener('error', (event) => {
      reject(connectFailed((event as unknown as { error?: { cause?: unknown } }).error?.cause));
    });
    socket.addEventListener('close', () => {
      reject(connectFailed(undefined));
      over();
    });
    socket.addEventListener('message', (event) => {
      const reply = JSON.parse(String(event.data)) as Reply;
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

/**
 * The `webSocketDebuggerUrl` that the `http:` address `endpoint` gives for its browser, or undefined when it gives none.
 * A redirect is not followed and no proxy is asked. Rejects only when the request itself fails.
 */
export function browserAddressAt(endpoint: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    // a new agent of its own: the global one may be set up to go through a proxy
    const request = get(new URL('/json/version', endpoint), { agent: false }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => (body += chunk));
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
    request.on('error', reject);
  });
}
