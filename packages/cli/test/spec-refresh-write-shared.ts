import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { legendText, loadSpecs, type Spec, type SpecRefreshPatch } from '@smokejumper/spec';
import { expect } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { RefreshItem, RefreshStamp } from '../src/commands/spec-refresh-plan';
import { type WriteMode } from '../src/commands/spec-refresh-write';

export const STAMP: RefreshStamp = { at: '2026-12-19', model: 'claude-test', harness: 'claude-code' };

export const REVIEWED = { at: '2026-12-19', model: 'claude-test', harness: 'claude-code' };

export const MARK = '# from: ai (claude-code, 2026-12-19)';

export const LEGEND = legendText();

export const patchOfFields = (fields: Omit<SpecRefreshPatch, 'reviewed'>): SpecRefreshPatch => ({ ...fields, reviewed: REVIEWED });

/** A temp project with a specs folder holding `files`. Every test has its own. */
export async function project(files: Record<string, string>): Promise<{ root: string; specsDir: string }> {
  const root = await makeTempDir('sj-refwrite-');
  const specsDir = join(root, 'specs');
  await mkdir(specsDir);
  for (const [name, text] of Object.entries(files)) await writeFile(join(specsDir, name), text);
  return { root, specsDir };
}

export async function load(p: { root: string; specsDir: string }): Promise<Spec[]> {
  const loaded = await loadSpecs(p.specsDir, p.root);
  expect(loaded.errors).toEqual([]);
  return loaded.specs;
}

export function pick(specs: readonly Spec[], id: string): Spec {
  const found = specs.find((s) => s.id === id);
  if (found === undefined) throw new Error(`no spec ${id} in ${specs.map((s) => s.id).join(', ')}`);
  return found;
}

export const text = (p: { specsDir: string }, name: string): Promise<string> => readFile(join(p.specsDir, name), 'utf8');

export const SPECS_YAML = `home:
  route: /
  purpose: Old home # the landing page # from: ai (claude-code, 2026-01-01)
  status: draft
cart:
  route: /cart
  purpose: Old cart # from: ai (claude-code, 2026-01-01)
  invariants:
    # from: ai (claude-code, 2026-01-01)
    - Old fact
  status: draft
`;

export const ABOUT_MD = `---
route: /about
purpose: Old about # from: ai (claude-code, 2026-01-01)
status: draft
---
Body text of the about page.
`;

export const withMode = (mode: WriteMode) => ({ mode, stamp: STAMP });

// ---- the proposal file -------------------------------------------------------------------------------------------

export const BASE_A = 'a'.repeat(64);

export const BASE_B = 'b'.repeat(64);

export function item(specId: string, over: Partial<RefreshItem> = {}): RefreshItem {
  return {
    specId,
    relFile: `specs/${specId}.md`,
    status: 'draft',
    outcome: 'propose',
    why: 'approved',
    base: BASE_A,
    changes: [{ field: 'purpose', before: 'Old', after: 'New' }],
    patch: { purpose: 'New', reviewed: REVIEWED },
    ...over,
  };
}
