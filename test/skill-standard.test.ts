import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSkill, root } from './skill-shared';

/** The rules of agentskills.io/specification and of the skill best practices, for the one skill the repository ships. */
const ALLOWED_KEYS = ['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'];
const MAX_DESCRIPTION = 1024;
const MAX_COMPATIBILITY = 500;
const MAX_BODY_LINES = 500;
const MAX_TOKENS = 5000;
/** A rough, common estimate: four characters to a token. */
const CHARS_PER_TOKEN = 4;

const skill = loadSkill();
const description = String(skill.frontmatter.description);

describe('SKILL.md frontmatter', () => {
  it('has only the keys of the Agent Skills specification, and no allowed-tools: the skill asks before it installs or signs in', () => {
    const keys = Object.keys(skill.frontmatter);
    expect(keys.filter((key) => !ALLOWED_KEYS.includes(key))).toEqual([]);
    expect(keys).not.toContain('allowed-tools');
  });

  it('names the licence of the repository', () => {
    const plugin = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8')) as { license: string };
    expect(skill.frontmatter.license).toBe(plugin.license);
  });

  it('says in compatibility which Node, browser and shell it needs, in at most 500 characters', () => {
    const compatibility = String(skill.frontmatter.compatibility);
    expect(compatibility.length).toBeLessThanOrEqual(MAX_COMPATIBILITY);
    const cli = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')) as { engines: { node: string } };
    // the lower bounds of the package's own engines range, as `major.minor`
    const floors = [...cli.engines.node.matchAll(/>=(\d+\.\d+)/g)].map((m) => m[1] as string);
    expect(floors.length, 'positive control: the engines range was read').toBe(2);
    for (const floor of floors) expect(compatibility, `Node ${floor}`).toContain(floor);
    for (const need of ['Playwright', 'Chromium', 'POSIX', 'PowerShell']) expect(compatibility, need).toContain(need);
  });

  it('has a description of at most 1024 characters with no XML tag or angle bracket', () => {
    expect(description.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
    expect(description).not.toMatch(/[<>]/);
  });

  it('describes the skill in the third person (the words a user says, in quotes, are the user\'s own)', () => {
    const ownWords = description.replace(/"[^"]*"/g, '');
    expect([...ownWords.matchAll(/\b(I|we|you|your)\b/gi)].map((m) => m[0])).toEqual([]);
  });

  it('puts the key use case first: QA of a web app', () => {
    const first = description.split('. ')[0] ?? '';
    expect(first).toContain('QA');
    expect(first).toContain('web app');
  });

  // site/scripts/check-commands.mjs reads the description out of the first five lines of the file
  it('keeps the whole description on one of the first five lines', () => {
    expect(skill.raw.split('\n').slice(0, 5).join('\n')).toContain(description.slice(-80));
  });
});

const referencesDir = join(root, 'skills', 'smokejumper', 'references');
const references = readdirSync(referencesDir).filter((file) => file.endsWith('.md')).sort();
const reference = (file: string): string => readFileSync(join(referencesDir, file), 'utf8');
const lineCount = (text: string): number => text.trimEnd().split('\n').length;
const LONG_REFERENCE = 100;
const longReferences = references.filter((file) => lineCount(reference(file)) > LONG_REFERENCE);
/** The anchor GitHub gives a heading: lowercase, spaces to hyphens, other signs dropped. */
const anchor = (heading: string): string => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-');

describe('the reference files', () => {
  it.each(references)('%s is linked from "What to do" in SKILL.md, with when to read it', (file) => {
    const table = skill.body.split('\n## What to do\n')[1]?.split('\n## ')[0] ?? '';
    const row = table.split('\n').find((line) => line.startsWith('|') && line.includes(`(references/${file})`)) ?? '';
    const when = row.split('|')[1]?.trim() ?? '';
    expect(when.length, 'the cell that says when').toBeGreaterThan(10);
  });

  it('has long reference files to check (positive control)', () => {
    expect(longReferences).toEqual(expect.arrayContaining(['commands.md', 'qa-change.md']));
  });

  it.each(longReferences)('%s is over 100 lines, so it starts with a table of contents that names every section', (file) => {
    const headings = [...reference(file).matchAll(/^## (.+)$/gm)].map((m) => m[1] as string);
    expect(headings[0]).toBe('Contents');
    const contents = reference(file).split('\n## Contents\n')[1]?.split('\n## ')[0] ?? '';
    for (const heading of headings.slice(1)) expect(contents, heading).toContain(`[${heading}](#${anchor(heading)})`);
  });

  it('qa-change.md has a checklist an agent can copy, with a box for every numbered step', () => {
    const list = reference('qa-change.md').split('\n## Checklist\n')[1]?.split('\n## ')[0] ?? '';
    const boxes = list.split('\n').filter((line) => line.startsWith('- [ ] '));
    for (const step of [0, 1, 2, 3, 4, 5, 6, 7, 8]) expect(boxes.some((line) => new RegExp(`\\bsteps?\\b[^:]*\\b${step}\\b`, 'i').test(line)), `step ${step}`).toBe(true);
    // the fix loop is check, fix, check again
    expect(boxes.some((line) => /check, fix[^.]*check again/i.test(line))).toBe(true);
  });
});

describe('the size of the browser download', () => {
  const sizes = ['SKILL.md', ...references.map((file) => `references/${file}`)].flatMap((file) =>
    [...readFileSync(join(root, 'skills', 'smokejumper', file), 'utf8').matchAll(/[a-z]+ \d+ ?MB/g)].map((m) => `${file}: ${m[0]}`),
  );

  it('is given as about 300 MB wherever the skill gives it: in the compatibility line and in the two questions', () => {
    expect(sizes).toEqual(['SKILL.md: about 300 MB', 'SKILL.md: about 300 MB', 'references/ci.md: about 300 MB']);
  });
});

describe('SKILL.md size', () => {
  it('is under 500 lines and under 5,000 tokens', () => {
    expect(skill.raw.trimEnd().split('\n').length).toBeLessThan(MAX_BODY_LINES);
    expect(Math.ceil(skill.raw.length / CHARS_PER_TOKEN)).toBeLessThan(MAX_TOKENS);
  });
});
