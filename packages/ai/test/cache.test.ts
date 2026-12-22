import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ActionCache, CacheError, cacheKey } from '../src/index';
import type { CacheEntry } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

const ROUTE = '/checkout';

async function tmp(): Promise<string> {
  return makeTempDir('sj-cache-');
}

function stepEntry(stepIndex: number, stepText: string, over: Partial<CacheEntry> = {}): CacheEntry {
  return {
    key: cacheKey(ROUTE, 'place-order', stepIndex, stepText),
    flowId: 'place-order',
    stepIndex,
    stepText,
    kind: 'step',
    actions: [{ kind: 'click', target: { role: 'button', name: 'Place order' } }],
    resolvedBy: 'rules',
    updatedAt: '2026-12-03T10:00:00.000Z',
    ...over,
  };
}

function assertSortedDeep(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertSortedDeep(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    expect(keys, path).toEqual([...keys].sort());
    for (const k of keys) assertSortedDeep((value as Record<string, unknown>)[k], `${path}.${k}`);
  }
}

describe('cacheKey', () => {
  it('is the first 16 hex of sha256 over route, flow id, step index and text joined by NUL', () => {
    const expected = createHash('sha256')
      .update('/checkout\u0000place-order\u00002\u0000Click Place order')
      .digest('hex')
      .slice(0, 16);
    expect(cacheKey('/checkout', 'place-order', 2, 'Click Place order')).toBe(expected);
  });

  it('is stable and changes with every input', () => {
    const k = cacheKey('/checkout', 'place-order', 0, 'Click Place order');
    expect(k).toMatch(/^[0-9a-f]{16}$/);
    expect(cacheKey('/checkout', 'place-order', 0, 'Click Place order')).toBe(k);
    expect(cacheKey('/cart', 'place-order', 0, 'Click Place order')).not.toBe(k);
    expect(cacheKey('/checkout', 'apply-coupon', 0, 'Click Place order')).not.toBe(k);
    expect(cacheKey('/checkout', 'place-order', 1, 'Click Place order')).not.toBe(k);
    expect(cacheKey('/checkout', 'place-order', 0, 'Click Place Order')).not.toBe(k);
  });

  it('keeps the fields apart', () => {
    expect(cacheKey('/ab', 'c', 0, 'x')).not.toBe(cacheKey('/a', 'bc', 0, 'x'));
    expect(cacheKey('/a', 'b', 1, '2x')).not.toBe(cacheKey('/a', 'b', 12, 'x'));
  });
});

describe('ActionCache', () => {
  it('starts empty when the file is absent, and saving no change writes nothing', async () => {
    const root = await tmp();
    const cache = await ActionCache.load(join(root, 'cache'), 'checkout', ROUTE);
    expect(cache.file).toBe(join(root, 'cache', 'checkout.json'));
    expect(cache.get(stepEntry(0, 'Click Place order').key)).toBeUndefined();
    expect(cache.warnings).toEqual([]);
    expect(await cache.save()).toBe(false);
    expect(await readdir(root)).toEqual([]); // not even the directory
  });

  it('writes sorted keys, 2-space JSON and a trailing newline, creating the directory', async () => {
    const dir = join(await tmp(), 'nested', 'cache');
    const cache = await ActionCache.load(dir, 'checkout', ROUTE);
    const later = stepEntry(1, 'Click Place order', { domFingerprint: 'f'.repeat(64) });
    const earlier = stepEntry(0, 'Fill Email with a@b.co', {
      actions: [{ kind: 'fill', target: { label: 'Email' }, value: 'a@b.co' }],
    });
    cache.set(later);
    cache.set(earlier);
    expect(await cache.save()).toBe(true);

    const text = await readFile(join(dir, 'checkout.json'), 'utf8');
    const data = JSON.parse(text);
    expect(text).toBe(`${JSON.stringify(data, null, 2)}\n`);
    expect(Object.keys(data)).toEqual(['entries', 'route', 'specId', 'version']);
    expect(Object.keys(data.entries)).toEqual([earlier.key, later.key].sort());
    assertSortedDeep(data);
    expect(data).toEqual({ version: 1, specId: 'checkout', route: ROUTE, entries: { [earlier.key]: earlier, [later.key]: later } });
  });

  it('is byte-stable: a second save returns false and leaves the file as it was', async () => {
    const dir = await tmp();
    const cache = await ActionCache.load(dir, 'checkout', ROUTE);
    cache.set(stepEntry(0, 'Click Place order'));
    expect(await cache.save()).toBe(true);
    const file = join(dir, 'checkout.json');
    const before = await readFile(file);
    const mtime = (await stat(file)).mtimeMs;
    expect(await cache.save()).toBe(false);
    cache.set(stepEntry(0, 'Click Place order')); // same entry again: no change
    expect(await cache.save()).toBe(false);
    expect(await readFile(file)).toEqual(before);
    expect((await stat(file)).mtimeMs).toBe(mtime);

    const reloaded = await ActionCache.load(dir, 'checkout', ROUTE);
    expect(await reloaded.save()).toBe(false);
    expect(await readFile(file)).toEqual(before);
  });

  it('round-trips entries through load, and saves a changed entry', async () => {
    const dir = await tmp();
    const first = await ActionCache.load(dir, 'checkout', ROUTE);
    const entry = stepEntry(2, 'Click Place order');
    first.set(entry);
    await first.save();

    const second = await ActionCache.load(dir, 'checkout', ROUTE);
    expect(second.get(entry.key)).toEqual(entry);
    const healed = {
      ...entry,
      actions: [{ kind: 'click' as const, target: { text: 'Place order' } }],
      healedFrom: entry.actions,
      resolvedBy: 'model' as const,
      model: 'claude-haiku-4-5',
    };
    second.set(healed);
    expect(await second.save()).toBe(true);
    expect((await ActionCache.load(dir, 'checkout', ROUTE)).get(entry.key)).toEqual(healed);
  });

  it('hands out copies, so editing a returned entry changes nothing until set', async () => {
    const dir = await tmp();
    const cache = await ActionCache.load(dir, 'checkout', ROUTE);
    const entry = stepEntry(0, 'Click Place order');
    cache.set(entry);
    entry.stepText = 'mutated after set';
    const got = cache.get(entry.key)!;
    expect(got.stepText).toBe('Click Place order');
    got.stepText = 'mutated after get';
    expect(cache.get(entry.key)!.stepText).toBe('Click Place order');
  });

  it('writes through a temp file and leaves only the cache file behind', async () => {
    const dir = await tmp();
    const cache = await ActionCache.load(dir, 'checkout', ROUTE);
    cache.set(stepEntry(0, 'Click Place order'));
    await cache.save();
    cache.set(stepEntry(1, 'Click Apply coupon'));
    await cache.save();
    expect(await readdir(dir)).toEqual(['checkout.json']);
  });

  it('throws CacheError naming the file for unreadable JSON or an invalid cache file', async () => {
    const dir = await tmp();
    const file = join(dir, 'checkout.json');
    const valid = { version: 1, specId: 'checkout', route: ROUTE, entries: { [stepEntry(0, 'Click A').key]: stepEntry(0, 'Click A') } };

    const cases: Array<[string, string]> = [
      ['{ not json', 'not valid JSON'],
      [JSON.stringify({ ...valid, version: 2 }), 'version'],
      [
        JSON.stringify({ ...valid, entries: { [stepEntry(0, 'Click A').key]: stepEntry(0, 'Click A', { actions: [{ kind: 'goto', path: '//evil.example' }] }) } }),
        'goto path must not start with "//"',
      ],
      [JSON.stringify({ ...valid, extra: 1 }), 'Unrecognized key'],
    ];
    for (const [content, detail] of cases) {
      await writeFile(file, content);
      const err = await ActionCache.load(dir, 'checkout', ROUTE).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err, content).toBeInstanceOf(CacheError);
      expect((err as CacheError).file).toBe(file);
      expect((err as CacheError).message).toContain(file);
      expect((err as CacheError).message).toContain(detail);
      expect((err as CacheError).message).toContain('delete it to rebuild');
    }
  });

  it('reads a file with a UTF-8 byte order mark', async () => {
    const dir = await tmp();
    const entry = stepEntry(0, 'Click A');
    await writeFile(join(dir, 'checkout.json'), `\uFEFF${JSON.stringify({ version: 1, specId: 'checkout', route: ROUTE, entries: { [entry.key]: entry } })}`);
    expect((await ActionCache.load(dir, 'checkout', ROUTE)).get(entry.key)).toEqual(entry);
  });

  it('starts over, with a warning, when the file was written for another route', async () => {
    const dir = await tmp();
    const old = { ...stepEntry(0, 'Click A'), key: cacheKey('/old-checkout', 'place-order', 0, 'Click A') };
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'checkout.json'), JSON.stringify({ version: 1, specId: 'checkout', route: '/old-checkout', entries: { [old.key]: old } }));

    const cache = await ActionCache.load(dir, 'checkout', ROUTE);
    expect(cache.get(old.key)).toBeUndefined();
    expect(cache.warnings).toHaveLength(1);
    expect(cache.warnings[0]).toContain('/old-checkout');
    expect(cache.warnings[0]).toContain(ROUTE);
    expect(await cache.save()).toBe(true);
    const rewritten = JSON.parse(await readFile(join(dir, 'checkout.json'), 'utf8'));
    expect(rewritten).toEqual({ version: 1, specId: 'checkout', route: ROUTE, entries: {} });
    expect((await ActionCache.load(dir, 'checkout', ROUTE)).warnings).toEqual([]);
  });

  it('refuses a spec id that is not a plain file name', async () => {
    const dir = await tmp();
    for (const specId of ['../escape', 'a/b', 'a\\b', '', '.', '..']) {
      await expect(ActionCache.load(dir, specId, ROUTE), JSON.stringify(specId)).rejects.toThrow('spec id must be a plain file name');
    }
  });

  it('rejects an invalid entry, or one whose key does not match its step, on set', async () => {
    const cache = await ActionCache.load(await tmp(), 'checkout', ROUTE);
    expect(() => cache.set(stepEntry(0, 'Go home', { actions: [{ kind: 'goto', path: 'https://evil.example/' }] }))).toThrow(CacheError);
    expect(() => cache.set(stepEntry(0, 'Click A', { key: cacheKey('/elsewhere', 'place-order', 0, 'Click A') }))).toThrow(
      /does not match cacheKey/,
    );
    expect(await cache.save()).toBe(false);
  });

  it('keeps neither an entry it is told to refuse nor the one of before under that key (D427)', async () => {
    const dir = await tmp();
    const clicking = (name: string): Partial<CacheEntry> => ({ actions: [{ kind: 'click', target: { role: 'button', name } }] });
    const first = await ActionCache.load(dir, 'checkout', ROUTE);
    first.set(stepEntry(0, 'Click A', clicking('A')));
    first.set(stepEntry(1, 'Click B', clicking('B')));
    await first.save();

    const cache = await ActionCache.load(dir, 'checkout', ROUTE, (entry) => JSON.stringify(entry).includes('made-up-value'));
    cache.set(stepEntry(0, 'Click A', clicking('made-up-value')));
    cache.set(stepEntry(2, 'Click C', clicking('C'))); // control: what it is not told to refuse is kept
    await cache.save();

    const kept = JSON.parse(await readFile(cache.file, 'utf8')) as { entries: Record<string, CacheEntry> };
    expect(Object.values(kept.entries).map((e) => e.stepText).sort()).toEqual(['Click B', 'Click C']);
  });
});
