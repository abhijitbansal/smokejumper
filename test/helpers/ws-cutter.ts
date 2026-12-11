import { createServer, connect, type Server, type Socket } from 'node:net';

export interface WsCutter {
  /** A websocket endpoint that reaches the same browser server as the target. */
  endpoint: string;
  /** Drops every open connection, as a browser that died or lost its socket would. */
  cut(): void;
  close(): Promise<void>;
}

/**
 * A plain TCP relay in front of the shared browser server. Playwright talks websocket over it unchanged;
 * `cut()` then destroys the sockets, which is a real browser disconnect for the client, while the shared
 * browser server and the other test files are untouched.
 */
export async function startWsCutter(target: string): Promise<WsCutter> {
  const url = new URL(target);
  const sockets = new Set<Socket>();
  const destroyAll = (): void => {
    for (const s of sockets) s.destroy();
    sockets.clear();
  };
  const server: Server = createServer((client) => {
    // the browser server listens on `[::1]`: net.connect wants the address without brackets
    const upstream = connect(Number(url.port), url.hostname.replace(/^\[|\]$/g, ''));
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on('error', () => s.destroy());
      s.on('close', () => sockets.delete(s));
    }
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('ws cutter has no port');
  return {
    endpoint: `ws://127.0.0.1:${address.port}${url.pathname}${url.search}`,
    cut: destroyAll,
    async close() {
      destroyAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
