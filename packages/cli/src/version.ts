import { createRequire } from 'node:module';

declare const __SMOKEJUMPER_VERSION__: string | undefined;

/** The build injects the version (tsup `define`); from source (tests) it is read from package.json. */
export function cliVersion(): string {
  if (typeof __SMOKEJUMPER_VERSION__ === 'string') return __SMOKEJUMPER_VERSION__;
  return (createRequire(import.meta.url)('../package.json') as { version: string }).version;
}

