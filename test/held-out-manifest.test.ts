import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lintManifest, type ManifestItem } from '../scripts/eval-score.ts';

const heldOut = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'held-out-vite');
const manifest = JSON.parse(readFileSync(join(heldOut, 'manifest.json'), 'utf8')) as ManifestItem[];

function specRoutes(): string[] {
  const dir = join(heldOut, 'smokejumper', 'specs');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => /^route: (\S+)$/m.exec(readFileSync(join(dir, f), 'utf8'))?.[1] ?? `no route in ${f}`);
}

describe('the held-out manifest', () => {
  it('passes the manifest lint that eval runs first', () => {
    expect(lintManifest(manifest)).toEqual([]);
  });

  it('keeps exactly these planted bugs pending, each for a reason that names the roadmap item', () => {
    const pending = manifest.filter((i) => i.pending);
    expect(pending.map((i) => i.id)).toEqual(['bug-cookie-banner-covers-cta', 'bug-soft-404-team-photo', 'bug-delete-confirm-throws']);
    for (const item of pending) expect(item.pendingReason).toMatch(/roadmap item [34]/);
  });

  it('names only routes that a spec covers, so a typo in a route cannot hide a bug as a miss or a trap as clean', () => {
    const routes = new Set(specRoutes());
    const unknown = manifest.filter((i) => !routes.has(i.route)).map((i) => `${i.id} -> ${i.route}`);
    expect(unknown).toEqual([]);
  });

  it('plants one bug per check and route, so a finding can only be credited to one item', () => {
    const bugs = manifest.filter((i) => i.expected === 'finding').map((i) => `${i.check} ${i.route}`);
    expect(new Set(bugs).size).toBe(bugs.length);
  });
});
