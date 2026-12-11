import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding } from '../src/index';
import { carryOverEntries, createRunDir, pageKey, readBaseline, routeSlug, writeBaseline } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

describe('createRunDir', () => {
  it('creates a dated directory and records it in latest.txt', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const { runId, runDir } = await createRunDir(runsDir);
    expect(runId).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(runDir).toBe(join(runsDir, runId));
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`${runId}\n`);
    const second = await createRunDir(runsDir);
    expect(second.runId).not.toBe(runId);
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`${second.runId}\n`);
  });
});

describe('page keys', () => {
  it('uses the route slug and width, with a query suffix when the URL has one', () => {
    expect(routeSlug('/')).toBe('index');
    expect(routeSlug('/products/[id]')).toBe('products-id');
    expect(pageKey('/', 'http://x/', 375)).toBe('index@375');
    expect(pageKey('/products/[id]', 'http://x/products/1', 1440)).toBe('products-id@1440');
    expect(pageKey('/x', 'http://x/x?a=1', 375)).not.toBe(pageKey('/x', 'http://x/x?a=2', 375));
    expect(pageKey('/x', 'http://x/x?a=1', 375)).toMatch(/^x-q[0-9a-f]{6}@375$/);
  });
});

describe('baseline files', () => {
  const finding = (fingerprint: string, route: string): Finding => ({
    id: fingerprint.slice(0, 12), fingerprint, source: 'overflow', severity: 'high', status: 'new', gating: true,
    route, url: 'u', viewports: [375], message: `m ${fingerprint}`, evidence: {},
  });

  it('returns null when missing, and writes sorted, de-duplicated, stable JSON', async () => {
    const dir = await makeTempDir('sj-base-');
    const file = join(dir, 'smokejumper', 'baseline.json');
    expect(await readBaseline(file)).toBeNull();
    const written = await writeBaseline(file, [finding('bbb', '/b'), finding('aaa', '/a'), finding('bbb', '/b')]);
    expect(written.entries.map((e) => e.fingerprint)).toEqual(['aaa', 'bbb']);
    const text = await readFile(file, 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    expect(await readBaseline(file)).toEqual(written);
  });

  describe('merging a run into an existing baseline', () => {
    const entry = (fingerprint: string, route: string) => ({ fingerprint, source: 'overflow' as const, route, message: `m ${fingerprint}` });
    const existing = { version: 1 as const, createdAt: '2026-12-01T00:00:00.000Z', entries: [entry('a1', '/a'), entry('a2', '/a'), entry('b1', '/b'), entry('c1', '/c')] };

    it('keeps the entries of routes the run did not visit and drops those of routes it did', () => {
      expect(carryOverEntries(existing, new Set(['/a', '/c']), false)).toEqual({ kept: [entry('b1', '/b')], pruned: 0 });
    });

    it('keeps nothing with prune, and counts the entries it dropped from routes the run did not visit', () => {
      expect(carryOverEntries(existing, new Set(['/a']), true)).toEqual({ kept: [], pruned: 2 });
    });

    it('keeps every entry when the run visited no route in it, and none are pruned when every route was visited', () => {
      expect(carryOverEntries(existing, new Set(['/x']), false).kept).toEqual(existing.entries);
      expect(carryOverEntries(existing, new Set(['/a', '/b', '/c']), true)).toEqual({ kept: [], pruned: 0 });
    });

    it('has nothing to carry over without a baseline file', () => {
      expect(carryOverEntries(null, new Set(['/a']), false)).toEqual({ kept: [], pruned: 0 });
      expect(carryOverEntries(null, new Set(['/a']), true)).toEqual({ kept: [], pruned: 0 });
    });

    it('writeBaseline writes the new findings together with the kept entries, sorted by fingerprint, the new finding winning a shared fingerprint', async () => {
      const dir = await makeTempDir('sj-base-');
      const file = join(dir, 'b.json');
      const written = await writeBaseline(file, [finding('b2', '/b'), finding('a0', '/a')], [entry('c1', '/c'), entry('b2', '/stale')]);
      expect(written.entries).toEqual([
        { fingerprint: 'a0', source: 'overflow', route: '/a', message: 'm a0' },
        { fingerprint: 'b2', source: 'overflow', route: '/b', message: 'm b2' },
        { fingerprint: 'c1', source: 'overflow', route: '/c', message: 'm c1' },
      ]);
      expect(await readBaseline(file)).toEqual(written);
    });
  });

  it('rejects a file that is not a baseline', async () => {
    const dir = await makeTempDir('sj-base-');
    const file = join(dir, 'b.json');
    await writeFile(file, '{"version":2}');
    await expect(readBaseline(file)).rejects.toThrow(/baseline/);
  });

  it('rejects a file with entries missing even when the version is 1, and one with the wrong version but entries', async () => {
    const dir = await makeTempDir('sj-base-');
    await writeFile(join(dir, 'a.json'), '{"version":1}');
    await expect(readBaseline(join(dir, 'a.json'))).rejects.toThrow(/baseline/);
    await writeFile(join(dir, 'b.json'), '{"version":2,"entries":[]}');
    await expect(readBaseline(join(dir, 'b.json'))).rejects.toThrow(/baseline/);
  });

  it('rethrows a read error other than a missing file', async () => {
    const dir = await makeTempDir('sj-base-');
    await expect(readBaseline(dir)).rejects.toThrow();
  });

  it('orders entries by fingerprint text, ascending', async () => {
    const dir = await makeTempDir('sj-base-');
    const f = (fp: string): Finding => ({ id: fp.slice(0, 12), fingerprint: fp, source: 'overflow', severity: 'high', status: 'new', gating: true, route: '/', url: 'u', viewports: [375], message: 'm', evidence: {} });
    const written = await writeBaseline(join(dir, 'b.json'), [f('b2'), f('a9'), f('c1'), f('a10')]);
    expect(written.entries.map((e) => e.fingerprint)).toEqual(['a10', 'a9', 'b2', 'c1']);
  });

  it('reports a file that is not a baseline, or not JSON, as a ConfigError naming the file (Lane G item 16)', async () => {
    const dir = await makeTempDir('sj-base-');
    await writeFile(join(dir, 'bad.json'), '{"version":3}');
    await writeFile(join(dir, 'junk.json'), 'not json');
    for (const f of ['bad.json', 'junk.json']) {
      await expect(readBaseline(join(dir, f))).rejects.toMatchObject({ name: 'ConfigError', message: expect.stringContaining(f) });
    }
  });
});
