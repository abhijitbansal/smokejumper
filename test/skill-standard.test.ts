import { readFileSync } from 'node:fs';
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

describe('SKILL.md size', () => {
  it('is under 500 lines and under 5,000 tokens', () => {
    expect(skill.raw.trimEnd().split('\n').length).toBeLessThan(MAX_BODY_LINES);
    expect(Math.ceil(skill.raw.length / CHARS_PER_TOKEN)).toBeLessThan(MAX_TOKENS);
  });
});
