import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** A private folder made for one test. Every site, build and finding in it is invented. */
export const newFolder = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'bench-')));

export function put(folder: string, name: string, value: unknown): string {
  const file = join(folder, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}

export const SCORING = {
  rubric: 1,
  sites: [
    { id: 'alpha', url: 'https://alpha.example/', routes: ['/', '/about'] },
    { id: 'beta', url: 'https://beta.example/', routes: ['/'] },
  ],
  repeats: ['alpha'],
  builds: { before: { folder: 'b987', runs: 'runs', tool: 'tools/b987' }, after: { folder: 'b990', runs: 'runs', tool: 'tools/b990' } },
  hide: ['the old one'],
};
