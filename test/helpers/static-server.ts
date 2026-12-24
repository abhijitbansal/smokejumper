import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';

export type RouteHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

export interface ServerOptions {
  dir?: string;
  routes?: Record<string, RouteHandler>;
  port?: number;
  /** Send `DOCUMENT_HEADERS` with a document request. Default true; false for a page that must lack them. */
  documentHeaders?: boolean;
}

/**
 * What a real site sends with a page, so the `security` check finds nothing on a test server's page by accident.
 * `frame-ancestors` restricts nothing a page loads.
 */
export const DOCUMENT_HEADERS = {
  'content-security-policy': "frame-ancestors 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
} as const;

export interface TestServer {
  url: string;
  port: number;
  requests: Array<{ method: string; url: string; headers: IncomingMessage['headers'] }>;
  close(): Promise<void>;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

export const respond = {
  status(code: number, body = ''): RouteHandler {
    return (_req, res) => {
      res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(body);
    };
  },
  json(code: number, body: unknown, headers: Record<string, string> = {}): RouteHandler {
    return (_req, res) => {
      res.writeHead(code, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
  },
  text(code: number, body: string, contentType = 'text/plain; charset=utf-8'): RouteHandler {
    return (_req, res) => {
      res.writeHead(code, { 'content-type': contentType });
      res.end(body);
    };
  },
  html(body: string, code = 200): RouteHandler {
    return respond.text(code, body, TYPES['.html'] as string);
  },
  cookie(name: string, value: string, inner: RouteHandler = respond.status(200, 'ok')): RouteHandler {
    return (req, res) => {
      res.setHeader('set-cookie', `${name}=${value}; Path=/`);
      return inner(req, res);
    };
  },
  delay(ms: number, inner: RouteHandler): RouteHandler {
    return async (req, res) => {
      await new Promise((r) => setTimeout(r, ms));
      return inner(req, res);
    };
  },
  redirect(location: string, code = 302): RouteHandler {
    return (_req, res) => {
      res.writeHead(code, { location });
      res.end();
    };
  },
};

/** Codes of a computer without IPv6: there `localhost` is 127.0.0.1 alone. */
const NO_IPV6 = ['EADDRNOTAVAIL', 'EAFNOSUPPORT'];

const listen = (server: Server, port: number, host: string): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

/**
 * Listens on one port of both addresses of `localhost`. With 127.0.0.1 alone, the browser server of Playwright, which
 * listens on `[::1]`, could hold the same number there and answer `http://localhost:<port>` in place of the test's page.
 * Port 0 is any port that is free on both; a port asked for that is taken on either is an error.
 */
async function listenOnLocalhost(make: () => Server, port: number): Promise<{ servers: Server[]; port: number }> {
  for (;;) {
    const [v4, v6] = [make(), make()];
    const taken = await listen(v4, port, '127.0.0.1');
    try {
      await listen(v6, taken, '::1');
      return { servers: [v4, v6], port: taken };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (NO_IPV6.includes(code)) return { servers: [v4], port: taken };
      await closeServer(v4);
      if (code !== 'EADDRINUSE' || port !== 0) throw e;
    }
  }
}

export async function startServer(opts: ServerOptions = {}): Promise<TestServer> {
  const requests: TestServer['requests'] = [];
  const routes = opts.routes ?? {};
  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const url = req.url ?? '/';
    requests.push({ method, url, headers: req.headers });
    // set before the handler runs, so a handler's own header of the same name replaces it
    if ((opts.documentHeaders ?? true) && req.headers['sec-fetch-dest'] === 'document') {
      for (const [name, value] of Object.entries(DOCUMENT_HEADERS)) res.setHeader(name, value);
    }
    const pathname = url.split('?')[0] as string;
    const handler = routes[`${method} ${pathname}`] ?? routes[pathname];
    if (handler) {
      await handler(req, res);
      return;
    }
    if (opts.dir) {
      const safe = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
      let file = join(opts.dir, safe);
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
      if (existsSync(file) && statSync(file).isFile()) {
        // `no-cache`: a request always reaches the server, and the `perf` check sees a cache policy on every static file
        res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
        createReadStream(file).pipe(res);
        return;
      }
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-cache' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  };
  const { servers, port } = await listenOnLocalhost(() => createServer(answer), opts.port ?? 0);
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    close: async () => void (await Promise.all(servers.map(closeServer))),
  };
}
