import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { hashFixtureSources, isBuildCurrent, writeBuildStamp } from '../scripts/fixture-build-cache.ts';
import { makeTempDir } from './helpers/tmp';

async function put(root: string, rel: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), content);
}

describe('fixture build cache', () => {
  let fixture: string;
  let lockfile: string;
  beforeEach(async () => {
    const root = await makeTempDir('sj-fxcache-');
    fixture = join(root, 'fixture');
    lockfile = join(root, 'pnpm-lock.yaml');
    await put(fixture, 'app/page.tsx', 'export default function Page() { return null; }');
    await put(fixture, 'app/api/x/route.ts', 'export const GET = () => new Response("a");');
    await put(fixture, 'lib/products.ts', 'export const x = 1;');
    await put(fixture, 'public/images/a.svg', '<svg/>');
    await put(fixture, 'next.config.ts', 'export default {};');
    await put(fixture, 'package.json', '{"name":"f"}');
    await put(fixture, 'tsconfig.json', '{}');
    await writeFile(lockfile, 'lockfileVersion: 9');
  });

  const hash = () => hashFixtureSources(fixture, lockfile);

  it('hashFixtureSources is stable for unchanged sources', async () => {
    expect(await hash()).toBe(await hash());
    expect(await hash()).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    ['an edited source', (r: string) => put(r, 'app/page.tsx', 'export default function Page() { return 1; }')],
    ['a new file under app', (r: string) => put(r, 'app/about/page.tsx', 'x')],
    ['a changed public asset', (r: string) => put(r, 'public/images/a.svg', '<svg width="2"/>')],
    ['a changed lib file', (r: string) => put(r, 'lib/products.ts', 'export const x = 2;')],
    ['a changed next.config.ts', (r: string) => put(r, 'next.config.ts', 'export default { poweredByHeader: false };')],
    ['a changed package.json', (r: string) => put(r, 'package.json', '{"name":"g"}')],
    ['a changed tsconfig.json', (r: string) => put(r, 'tsconfig.json', '{"a":1}')],
    ['a renamed file', (r: string) => rename(join(r, 'lib/products.ts'), join(r, 'lib/items.ts'))],
  ])('hashFixtureSources changes with %s', async (_name, change) => {
    const before = await hash();
    await change(fixture);
    expect(await hash()).not.toBe(before);
  });

  it('hashFixtureSources changes when the lockfile changes', async () => {
    const before = await hash();
    await writeFile(lockfile, 'lockfileVersion: 10');
    expect(await hash()).not.toBe(before);
  });

  it('hashFixtureSources ignores files that do not feed the build', async () => {
    const before = await hash();
    await put(fixture, 'smokejumper/specs/a.md', 'spec');
    await put(fixture, 'manifest.json', '[]');
    await put(fixture, '.next/server/x.js', 'built');
    await put(fixture, '.smokejumper/runs/r/report.json', '{}');
    await put(fixture, 'node_modules/pkg/index.js', 'x');
    expect(await hash()).toBe(before);
  });

  it('hashFixtureSources tells apart contents swapped between two files', async () => {
    await put(fixture, 'lib/a.ts', 'AAA');
    await put(fixture, 'lib/b.ts', 'BBB');
    const before = await hash();
    await put(fixture, 'lib/a.ts', 'BBB');
    await put(fixture, 'lib/b.ts', 'AAA');
    expect(await hash()).not.toBe(before);
  });

  it('hashFixtureSources still works without a public directory', async () => {
    const root = await makeTempDir('sj-fxcache-');
    await put(root, 'package.json', '{}');
    await writeFile(join(root, 'lock'), 'x');
    expect(await hashFixtureSources(root, join(root, 'lock'))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('isBuildCurrent is false before any build and true after the stamp is written for a finished build', async () => {
    expect(await isBuildCurrent(fixture, lockfile)).toBe(false);
    await put(fixture, '.next/BUILD_ID', 'abc');
    expect(await isBuildCurrent(fixture, lockfile)).toBe(false);
    await writeBuildStamp(fixture, lockfile);
    expect(await isBuildCurrent(fixture, lockfile)).toBe(true);
    expect(await readFile(join(fixture, '.next', '.smokejumper-build-stamp'), 'utf8')).toBe(await hash());
  });

  it('isBuildCurrent turns false after a source change or when the build output is gone', async () => {
    await put(fixture, '.next/BUILD_ID', 'abc');
    await writeBuildStamp(fixture, lockfile);
    await put(fixture, 'app/page.tsx', 'changed');
    expect(await isBuildCurrent(fixture, lockfile)).toBe(false);
    await writeBuildStamp(fixture, lockfile);
    expect(await isBuildCurrent(fixture, lockfile)).toBe(true);
    await rename(join(fixture, '.next', 'BUILD_ID'), join(fixture, '.next', 'BUILD_ID.moved'));
    expect(await isBuildCurrent(fixture, lockfile)).toBe(false);
  });
});
