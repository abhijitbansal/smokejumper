import { execFileSync } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { TestProject } from 'vitest/node';
import { LOOPBACK_ONLY_ARG } from './helpers/loopback-only';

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

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const cliDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'cli');
  // two parts of the browser tests at once on one computer would build over each other: `SMOKEJUMPER_TEST_BUILT=1` says that the build is there
  if (process.env.SMOKEJUMPER_TEST_BUILT !== '1') execFileSync(join(cliDir, 'node_modules', '.bin', 'tsup'), { cwd: cliDir, stdio: 'pipe' });
  // A known DevTools port, so the one real Lighthouse test can attach to the browser the run uses (SMOKEJUMPER_BROWSER_CDP_PORT).
  const cdpPort = await freeLoopbackPort();
  // The resolver rule stops what the route of `blockNonLoopback` cannot see: the later hops of a redirect and WebSockets (D385).
  const server = await chromium.launchServer({ headless: true, args: [`--remote-debugging-port=${cdpPort}`, LOOPBACK_ONLY_ARG] });
  project.provide('wsEndpoint', server.wsEndpoint());
  project.provide('cdpPort', cdpPort);
  return async () => {
    await server.close();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    wsEndpoint: string;
    /** the DevTools port the shared browser listens on, on 127.0.0.1 */
    cdpPort: number;
  }
}
