import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { TestProject } from 'vitest/node';
import { LOOPBACK_ONLY_ARG } from './helpers/loopback-only';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const cliDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'cli');
  // two parts of the browser tests at once on one computer would build over each other: `SMOKEJUMPER_TEST_BUILT=1` says that the build is there
  if (process.env.SMOKEJUMPER_TEST_BUILT !== '1') execFileSync(join(cliDir, 'node_modules', '.bin', 'tsup'), { cwd: cliDir, stdio: 'pipe' });
  // The resolver rule stops what the route of `blockNonLoopback` cannot see: the later hops of a redirect and WebSockets (D385).
  // No DevTools port: a test that attaches a second client starts a browser of its own (`launchOwnBrowser`, D697).
  const server = await chromium.launchServer({ headless: true, args: [LOOPBACK_ONLY_ARG] });
  project.provide('wsEndpoint', server.wsEndpoint());
  return async () => {
    await server.close();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    wsEndpoint: string;
  }
}
