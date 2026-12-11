import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { TestProject } from 'vitest/node';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const cliDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'cli');
  execFileSync(join(cliDir, 'node_modules', '.bin', 'tsup'), { cwd: cliDir, stdio: 'pipe' });
  const server = await chromium.launchServer({ headless: true });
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
