import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const SOURCE_DIRS = ['app', 'lib', 'public'];
const SOURCE_FILES = ['next.config.ts', 'package.json', 'tsconfig.json'];
const STAMP = join('.next', '.smokejumper-build-stamp');

async function filesUnder(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const nested = await Promise.all(
    entries.map((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : Promise.resolve([join(dir, e.name)]))),
  );
  return nested.flat();
}

export async function hashFixtureSources(fixtureDir: string, lockfile: string): Promise<string> {
  const files = [
    ...(await Promise.all(SOURCE_DIRS.map((d) => filesUnder(join(fixtureDir, d))))).flat(),
    ...SOURCE_FILES.map((f) => join(fixtureDir, f)).filter((f) => existsSync(f)),
  ].sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(`file:${relative(fixtureDir, file).split(sep).join('/')}\0`);
    hash.update(await readFile(file));
    hash.update('\0');
  }
  hash.update('lockfile\0');
  if (existsSync(lockfile)) hash.update(await readFile(lockfile));
  return hash.digest('hex');
}

export async function isBuildCurrent(fixtureDir: string, lockfile: string): Promise<boolean> {
  const stamp = join(fixtureDir, STAMP);
  if (!existsSync(stamp) || !existsSync(join(fixtureDir, '.next', 'BUILD_ID'))) return false;
  return (await readFile(stamp, 'utf8')) === (await hashFixtureSources(fixtureDir, lockfile));
}

export async function writeBuildStamp(fixtureDir: string, lockfile: string): Promise<void> {
  await writeFile(join(fixtureDir, STAMP), await hashFixtureSources(fixtureDir, lockfile));
}
