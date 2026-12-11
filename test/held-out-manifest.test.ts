import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';
import { lintManifest, type ManifestItem } from '../scripts/eval-score.ts';

const heldOut = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'held-out-vite');
const manifest = JSON.parse(readFileSync(join(heldOut, 'manifest.json'), 'utf8')) as ManifestItem[];

function specRoutes(): string[] {
  const dir = join(heldOut, 'smokejumper', 'specs');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => /^route: (\S+)$/m.exec(readFileSync(join(dir, f), 'utf8'))?.[1] ?? `no route in ${f}`);
}

interface SpecRule {
  pattern: string;
  reason?: string;
}

/**
 * How the spec of the item's route silences the item's check on the item's request or url: `allowed` by an
 * `allow` entry, `ignored` by an `ignore` entry, `null` by neither. An entry counts only with a reason. A
 * wildcard pattern is refused, because comparing it to the manifest's literal target would read as "not covered".
 */
function suppression(item: ManifestItem): 'allowed' | 'ignored' | null {
  const dir = join(heldOut, 'smokejumper', 'specs');
  const target = item.match.request ?? item.match.url;
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.md'))) {
    const text = readFileSync(join(dir, f), 'utf8');
    const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
    const spec = parse(front) as { route?: string; checks?: Record<string, { allow?: SpecRule[]; ignore?: SpecRule[] }> };
    if (spec.route !== item.route) continue;
    const check = spec.checks?.[item.check];
    for (const [kind, rules] of [['allowed', check?.allow ?? []], ['ignored', check?.ignore ?? []]] as const) {
      for (const rule of rules) {
        if (rule.pattern.includes('*')) throw new Error(`${f}: the ${item.check} pattern "${rule.pattern}" has a wildcard; this label check compares literal patterns, so extend it before using one`);
        if (rule.pattern === target && (rule.reason ?? '').trim() !== '') return kind;
      }
    }
  }
  return null;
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

  // A trap that a spec `allow` or `ignore` suppresses tests the suppression, not the check's own rule (D165, P14).
  // Its id must say which, and an id must not claim it while the entry is gone.
  it('labels a trap "-allowed" or "-ignored" exactly when a spec allow or ignore with a reason suppresses it', () => {
    const wrong: string[] = [];
    for (const trap of manifest.filter((i) => i.expected === 'no-finding')) {
      const kind = suppression(trap);
      for (const label of ['allowed', 'ignored'] as const) {
        const hasLabel = trap.id.endsWith(`-${label}`);
        if (kind === label && !hasLabel) wrong.push(`${trap.id}: a spec ${label === 'allowed' ? 'allow' : 'ignore'} suppresses it but the id lacks "-${label}"`);
        if (kind !== label && hasLabel) wrong.push(`${trap.id}: the id says "-${label}" but no spec ${label === 'allowed' ? 'allow' : 'ignore'} with a reason covers it`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('plants one bug per check and route, so a finding can only be credited to one item', () => {
    const bugs = manifest.filter((i) => i.expected === 'finding').map((i) => `${i.check} ${i.route}`);
    expect(new Set(bugs).size).toBe(bugs.length);
  });
});
