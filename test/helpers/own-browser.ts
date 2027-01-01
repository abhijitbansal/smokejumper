import { createServer, type AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import { LOOPBACK_ONLY_ARG } from './loopback-only';

/** A free loopback port: bind port 0, read it, close. */
function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** The limit of the hooks that start such a browser, attach to it and end it: on a loaded computer a program can take longer than the default 10 s. */
export const OWN_BROWSER_HOOK_MS = 60_000;

export interface OwnBrowser {
  /** for `chromium.connect` and `SMOKEJUMPER_BROWSER_WS` */
  wsEndpoint: string;
  /** the DevTools port, on 127.0.0.1: for `connectOverCDP` and `SMOKEJUMPER_BROWSER_CDP_PORT` */
  cdpPort: number;
  close(): Promise<void>;
}

/**
 * A browser with a DevTools port, for the one test file that attaches a second client to it (Lighthouse, `connectOverCDP`). Never the
 * shared browser: a second client is attached to the new windows of every test in it, and can let a window load before the routes of
 * its own test are set. A request that a guard must stop then reached the network in 11 of 1124 windows (D697).
 */
export async function launchOwnBrowser(): Promise<OwnBrowser> {
  const cdpPort = await freeLoopbackPort();
  const server = await chromium.launchServer({ headless: true, args: [`--remote-debugging-port=${cdpPort}`, LOOPBACK_ONLY_ARG] });
  return { wsEndpoint: server.wsEndpoint(), cdpPort, close: () => server.close() };
}
