import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSpecs } from '../src/index';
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

  it('returns nothing for a missing directory', async () => {
    const r = await loadSpecs(join(tmpdir(), 'sj-does-not-exist'), tmpdir());
    expect(r).toEqual({ specs: [], errors: [], warnings: [] });
  });
});
