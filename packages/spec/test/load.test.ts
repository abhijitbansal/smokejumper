import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadSpecs } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

describe('loadSpecs', () => {
  it('collects specs, errors and warnings, and ignores non-markdown files', async () => {
    const root = await makeTempDir('sj-specs-');
    const dir = join(root, 'specs');
    await mkdir(dir);
    await writeFile(join(dir, 'a.md'), '---\nroute: /a\npurpose: A\nchecks:\n  console:\n    ignore: [foo]\n---\n');
    await writeFile(join(dir, 'b.md'), '---\nroute: /b\n---\n');
    await writeFile(join(dir, 'notes.txt'), 'x');
    const r = await loadSpecs(dir, root);
    expect(r.specs.map((s) => s.id)).toEqual(['a']);
    expect(r.specs[0]?.relFile).toBe('specs/a.md');
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]?.file).toBe('specs/b.md');
    expect(r.warnings).toHaveLength(1);
  });

  describe('duplicate targets', () => {
    const write = async (files: Record<string, string>) => {
      const root = await makeTempDir('sj-specs-dup-');
      const dir = join(root, 'specs');
      await mkdir(dir);
      for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), body);
      return { root, dir };
    };

    it('duplicate route and url across specs is a config error', async () => {
      const { root, dir } = await write({
        'a.md': '---\nroute: /products/[id]\nurl: /products/1\npurpose: A\n---\n',
        'b.md': '---\nroute: /products/[id]\nurl: /products/1\npurpose: B\n---\n',
      });
      const err = await loadSpecs(dir, root).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).message).toContain('specs/a.md');
      expect((err as ConfigError).message).toContain('specs/b.md');
      expect((err as ConfigError).message).toContain('/products/[id]');
    });

    it('two specs with the same route and no url are a duplicate too', async () => {
      const { root, dir } = await write({
        'a.md': '---\nroute: /checkout\npurpose: A\n---\n',
        'b.md': '---\nroute: /checkout\nurl: /checkout\npurpose: B\n---\n',
      });
      await expect(loadSpecs(dir, root)).rejects.toThrow(ConfigError);
    });

    it('the same route with different urls is allowed', async () => {
      const { root, dir } = await write({
        'a.md': '---\nroute: /products/[id]\nurl: /products/1\npurpose: A\n---\n',
        'b.md': '---\nroute: /products/[id]\nurl: /products/2\npurpose: B\n---\n',
      });
      const r = await loadSpecs(dir, root);
      expect(r.specs.map((s) => s.relFile)).toEqual(['specs/a.md', 'specs/b.md']);
      expect(r.errors).toEqual([]);
    });
  });

  it('returns nothing for a missing directory', async () => {
    const r = await loadSpecs(join(tmpdir(), 'sj-does-not-exist'), tmpdir());
    expect(r).toEqual({ specs: [], errors: [], warnings: [] });
  });
});
