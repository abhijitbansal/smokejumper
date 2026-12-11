import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * The two servers the held-out app talks to besides its own preview server (D165): an API origin that is
 * listed in the fixture's `apiOrigins`, and a third party that is not. Both answer with CORS headers, so a
 * failure the page sees is the answer itself, never a CORS block. Each listens on a free port.
 */
export interface Backends {
  apiOrigin: string;
  thirdPartyOrigin: string;
  /** How many beacons the third party received so far. */
  beaconCount(): number;
  close(): Promise<void>;
}

const BEACONS_PER_LOAD = 2;

/**
 * Why `trap-third-party-beacon` would test nothing, or null when the trap is alive. The home page sends a pair of
 * beacons per load. The count is aggregated over the run and crawl modes, so this only proves that the page sent
 * beacons at all, not the pair per load.
 */
export function beaconTrapProblem(count: number): string | null {
  if (count >= BEACONS_PER_LOAD) return null;
  return `the held-out home page sent ${count} beacon(s), expected at least ${BEACONS_PER_LOAD} per load: trap-third-party-beacon tested nothing`;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status, CORS);
    res.end();
    return;
  }
  res.writeHead(status, { ...CORS, 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function preflight(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method !== 'OPTIONS') return false;
  send(res, 204);
  return true;
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

function stop(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

export async function startBackends(): Promise<Backends> {
  let beacons = 0;
  const api = createServer((req, res) => {
    if (preflight(req, res)) return;
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/api/projects') {
      send(res, 200, [
        { id: 'alpha', name: 'Alpha site' },
        { id: 'beta', name: 'Beta shop' },
      ]);
    } else if (path === '/api/inventory') {
      send(res, 500, { error: 'inventory service unavailable' });
    } else {
      send(res, 404, { error: 'not found' });
    }
  });
  const thirdParty = createServer((req, res) => {
    if (preflight(req, res)) return;
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/beacon') {
      beacons += 1;
      send(res, 204);
    } else {
      send(res, 404, { error: 'not found' });
    }
  });
  try {
    const [apiOrigin, thirdPartyOrigin] = await Promise.all([listen(api), listen(thirdParty)]);
    return {
      apiOrigin,
      thirdPartyOrigin,
      beaconCount: () => beacons,
      close: async () => {
        await Promise.all([stop(api), stop(thirdParty)]);
      },
    };
  } catch (e) {
    await Promise.all([stop(api), stop(thirdParty)]);
    throw e;
  }
}
