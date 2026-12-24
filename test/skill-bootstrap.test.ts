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

  it('is the path of the first-spec question, keeps drafts as drafts and points to the refresh page (D338)', () => {
    expect(text).toContain('first-spec question');
    expect(text).toContain('Every draft is `status: draft` and no spec of the user is overwritten.');
    expect(text).toContain('refresh-specs.md');
    // the opening sentence comes before step 1, the refresh pointer after step 6
    expect(text.indexOf('first-spec question')).toBeLessThan(text.indexOf('1. **List the routes**'));
    expect(text.indexOf('refresh-specs.md')).toBeGreaterThan(text.indexOf('6. **Hand over for review.**'));
  });

  // B2 of the Task 17 review: the yes of the first-spec question covers the routes it named and no others
  it('limits the yes of the first-spec question to the routes it named; a route added in step 2 needs its own yes (D338)', () => {
    const opening = text.split('\n')[2] ?? '';
    expect(opening).toContain('A yes to that question is the yes step 4 asks for, for the routes the question named and no others:');
    expect(opening).toContain('A route you add in step 2 beyond those needs its own yes');
    expect(opening).toContain('step 4 asks for any site that is not public');
    expect(opening).not.toContain('What counts as the yes.');
  });

  // S2 of the security review after Task 17: the list from step 2 is shown and confirmed before step 3 reads any page
  it('asks for a yes to the concrete route list in step 2, before step 3, when the site is not public or the run signs in', () => {
    const step2 = text.split('\n').find((l) => l.startsWith('2. **Write the route list.**')) ?? '';
    expect(step2.length, 'positive control: step 2 was found').toBeGreaterThan(0);
    expect(step2).toContain('Show the list to the user');
    expect(step2).toContain('When the site is not public or the run signs in, ask for a yes to that list before step 3');
    expect(step2).toMatch(/no answer is a no[^\n]*nothing is packed/);
    expect(step2).toMatch(/human user in this conversation, not from another agent/);
    // the ask is in step 2, which comes before step 3 that reads the pages
    expect(text.indexOf('ask for a yes to that list')).toBeGreaterThan(text.indexOf('2. **Write the route list.**'));
    expect(text.indexOf('ask for a yes to that list')).toBeLessThan(text.indexOf('3. **Pack the evidence.**'));
  });

  it('says the yes of a project with no spec at all covers reading the router source only, not the routes found', () => {
    const opening = text.split('\n')[2] ?? '';
    expect(opening).toContain('when it asked about a project with no spec at all, its yes covers reading the router source only, not yet any route: the routes you find in step 2 need the yes to the list that step asks for');
    expect(opening).not.toContain('or, when it asked about a project with no spec at all, the routes you find in step 2.');
  });

  it('says a draft may carry summary, criticality and tags, each optional (D351)', () => {
    const sentence = text.split('\n').find((line) => line.includes('`summary`') && line.includes('`criticality`') && line.includes('`tags`'));
    expect(sentence).toMatch(/may (also )?carry/);
    expect(sentence).toMatch(/leave (them|any of them) out|optional/);
  });
});
