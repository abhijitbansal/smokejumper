import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CI_FILE = join(root, '.github', 'workflows', 'ci.yml');
const text = readFileSync(CI_FILE, 'utf8');
const ci = parse(text) as { on: Record<string, unknown>; permissions?: Record<string, string> };

describe('ci workflow', () => {
  it('only reads the repository, at the workflow level', () => {
    expect(ci.permissions).toEqual({ contents: 'read' });
  });

  it('pins every action to a full commit id with the tag in a comment (D153)', () => {
    const lines = text.split('\n').filter((l) => /^\s*-?\s*uses:/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/@[0-9a-f]{40} # v\d+/);
  });

  it('still runs on pull requests and on pushes to main, and on nothing else', () => {
    expect(Object.keys(ci.on).sort()).toEqual(['pull_request', 'push']);
    expect(ci.on.push).toEqual({ branches: ['main'] });
  });
});
