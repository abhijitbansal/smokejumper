import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const text = readFileSync(join(root, 'skills/smokejumper/references/bootstrap-specs.md'), 'utf8');

describe('skills/smokejumper/references/bootstrap-specs.md', () => {
  it('runs routes, then plan --pack --routes-file, then plan --ingest, in that order', () => {
    const at = ['smokejumper routes --json', 'smokejumper plan --pack --routes-file .smokejumper/routes.txt', 'smokejumper plan --ingest'].map((c) => text.indexOf(c));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('never lets npx fetch smokejumper from npm', () => {
    const calls = [...text.matchAll(/npx[ \t]+[^`\n]*?smokejumper\b(?![./-])/g)].map((m) => m[0]);
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(calls.filter((c) => !c.startsWith('npx --no-install smokejumper'))).toEqual([]);
  });

  it('shows the dynamic route form and says drafts are never approved by the agent', () => {
    expect(text).toContain('/products/[id]=/products/1');
    expect(text).toContain('status: draft');
    expect(text).toMatch(/[Nn]ever approve/);
  });

  it('says a draft may carry summary, criticality and tags, each optional (D351)', () => {
    const sentence = text.split('\n').find((line) => line.includes('`summary`') && line.includes('`criticality`') && line.includes('`tags`'));
    expect(sentence).toMatch(/may (also )?carry/);
    expect(sentence).toMatch(/leave (them|any of them) out|optional/);
  });
});
