import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// The root has no `yaml` dependency of its own (D10 gave it to @smokejumper/spec), so take that copy.
import { parse } from '../packages/spec/node_modules/yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_FILE = join(root, 'skills', 'smokejumper', 'SKILL.md');
const PLUGIN_FILE = join(root, '.claude-plugin', 'plugin.json');
const COMMANDS = ['init', 'crawl', 'plan', 'impact', 'run', 'baseline', 'report', 'comment'];

function splitFrontmatter(text: string): { frontmatter: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error('SKILL.md must start with a --- frontmatter block');
  return { frontmatter: parse(m[1] as string) as Record<string, unknown>, body: m[2] as string };
}

/**
 * The word after every `smokejumper ` in the text, prose included, so the skill never shows
 * an agent a command that does not exist. Paths such as `.smokejumper/runs` and
 * `smokejumper.config.ts` are not invocations.
 */
function invokedCommands(text: string): string[] {
  return [...text.matchAll(/(?<![\w./@-])smokejumper[ \t]+([a-z][\w-]*)/g)].map((m) => m[1] as string);
}

function loadSkill(): { raw: string; frontmatter: Record<string, unknown>; body: string } {
  const raw = readFileSync(SKILL_FILE, 'utf8');
  return { raw, ...splitFrontmatter(raw) };
}

describe('skills/smokejumper/SKILL.md', () => {
  it('has frontmatter with the name smokejumper and a description that carries the triggers', () => {
    const { frontmatter } = loadSkill();
    expect(frontmatter.name).toBe('smokejumper');
    const description = frontmatter.description;
    expect(typeof description).toBe('string');
    expect((description as string).length).toBeLessThanOrEqual(1024);
    for (const phrase of ['test this page', 'QA my change', 'check the preview', 'smokejumper.config.ts', '.mts']) {
      expect(description, phrase).toContain(phrase);
    }
  });

  it('names only real smokejumper commands', () => {
    const { body } = loadSkill();
    const used = invokedCommands(body);
    expect(used.filter((c) => !COMMANDS.includes(c))).toEqual([]);
    expect(used).toEqual(expect.arrayContaining(['impact', 'run']));
  });

  it('never lets npx fetch a package named smokejumper from npm, and checks the CLI is there first', () => {
    const { body } = loadSkill();
    // every invocation carries --no-install, so a missing local install fails instead of running whatever npm serves
    const invocations = [...body.matchAll(/npx[ \t]+[^`\n]*?smokejumper\b(?![./-])/g)].map((m) => m[0]);
    expect(invocations.length).toBeGreaterThanOrEqual(8);
    expect(invocations.filter((i) => !i.startsWith('npx --no-install smokejumper'))).toEqual([]);
    // the version check comes before the first real command; what happens when it fails is in test/skills.test.ts (D235)
    const check = body.indexOf('npx --no-install smokejumper --version');
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(body.indexOf('npx --no-install smokejumper impact'));
  });

  it('the command check fires on a made-up command, in code or in prose', () => {
    const body = [
      'Run `npx smokejumper deploy --prod` first.',
      'Then smokejumper finds the bugs.',
      'Config lives in smokejumper.config.ts and runs in .smokejumper/runs/; see @smokejumper/core.',
      'npx smokejumper run --json',
    ].join('\n');
    expect(invokedCommands(body)).toEqual(['deploy', 'finds', 'run']);
  });

  it('gives the exact impact and run commands, and how to find and read the report', () => {
    const { body } = loadSkill();
    for (const text of [
      'npx --no-install smokejumper impact --base <base> --json',
      'npx --no-install smokejumper run --changed --base <base> --dev-server',
      'report.json',
      'gating: true',
      'npx playwright show-trace',
      'status: approved',
    ]) {
      expect(body, text).toContain(text);
    }
    const exitCodes: Array<[string, string]> = [['0', 'pass'], ['1', 'gating'], ['2', 'config'], ['3', 'budget']];
    for (const [code, meaning] of exitCodes) expect(body).toMatch(new RegExp(`\x60${code}\x60[^\\n]*${meaning}`, 'i'));
  });

  it('never has a run, a re-check or a crawl print the whole report on stdout: only the small impact result is read as JSON', () => {
    const { body } = loadSkill();
    const lines = body.split('\n');
    // positive control: the checked lines exist (the run, the re-check and the crawl) and the impact command keeps its flag
    const printed = lines.filter((l) => /npx --no-install smokejumper (run|crawl)\b/.test(l));
    expect(printed).toHaveLength(3);
    for (const line of printed) expect(line, line).not.toContain('--json');
    expect(lines.filter((l) => l.includes('npx --no-install smokejumper impact'))).toEqual([expect.stringContaining('npx --no-install smokejumper impact --base <base> --json')]);
    expect(body).toContain('Do not add `--json`');
  });

  it('finds the run directory from the report: line the run prints, never from latest.txt that a parallel run can overwrite', () => {
    const { body } = loadSkill();
    expect(body).toContain('`report: <path>/report.html`');
    expect(body).toMatch(/run directory is the folder of that path/i);
    expect(body).not.toContain('latest.txt');
  });

  it('tells the agent to stop the dev server it started and to check for another browser run first', () => {
    const { body } = loadSkill();
    expect(body).toContain('Stop the dev server you started');
    expect(body).toContain('pgrep -fl chrome-headless-shell');
    // the check comes before the run it protects
    expect(body.indexOf('pgrep -fl chrome-headless-shell')).toBeLessThan(body.indexOf('npx --no-install smokejumper run --changed'));
  });

  it('warns that crawl is anonymous on another origin and names --project', () => {
    const { body } = loadSkill();
    const lines = body.split('\n');
    const at = lines.findIndex((l) => l.includes('npx --no-install smokejumper crawl'));
    expect(at).toBeGreaterThanOrEqual(0);
    const after = lines.slice(at + 1, at + 4).join('\n');
    expect(after).toContain('anonymously');
    expect(after).toContain('--project');
    expect(after).toContain('baseURL');
  });

  it('lists the flow status error beside the other statuses', () => {
    const { body } = loadSkill();
    const line = body.split('\n').find((l) => l.includes('`flows[]`'));
    expect(line).toBeDefined();
    for (const status of ['`passed`', '`healed`', '`failed`', '`skipped-budget`', '`skipped-no-model`', '`error`']) expect(line, status).toContain(status);
  });

  it('explains the partial report of a run that stopped early in the exit 2 line', () => {
    const { body } = loadSkill();
    const section = body.slice(body.indexOf('## Exit codes'), body.indexOf('## Rules'));
    const exit2 = section.split('\n').find((l) => l.startsWith('- `2`'));
    expect(exit2).toContain('partial');
    expect(exit2).toContain('run stopped early');
  });

  it('gives all three causes of exit 3 in its bullet', () => {
    const { body } = loadSkill();
    const exit3 = body.split('\n').find((l) => l.startsWith('- `3`'));
    expect(exit3).toContain('budget');
    expect(exit3).toContain('pages[].incomplete');
    expect(exit3).toContain('approved spec');
  });

  it('opens the trace from the run directory of step 5, not a hard-coded runs path', () => {
    const { body } = loadSkill();
    const line = body.split('\n').find((l) => l.includes('show-trace'));
    expect(line).toBeDefined();
    expect(line).toContain('<run directory>');
    expect(line).not.toContain('.smokejumper/runs');
  });

  it('stays under 120 lines', () => {
    const { raw } = loadSkill();
    expect(raw.trimEnd().split('\n').length).toBeLessThan(120);
  });
});

describe('.claude-plugin/plugin.json', () => {
  it('parses, names the plugin smokejumper like its skill, and carries the release fields', () => {
    const plugin = JSON.parse(readFileSync(PLUGIN_FILE, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(plugin).sort()).toEqual(['description', 'keywords', 'license', 'name', 'repository', 'version']);
    expect(plugin.name).toBe('smokejumper');
    expect(plugin.name).toBe(loadSkill().frontmatter.name);
    // the package version, which changesets sets; the plugin manifest is bumped by hand to match (docs/releasing.md)
    expect(plugin.version).toBe((JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')) as { version: string }).version);
    expect(plugin.license).toBe('Apache-2.0');
    expect(plugin.repository).toBe('https://github.com/abhijitbansal/smokejumper');
    expect(typeof plugin.description === 'string' && plugin.description.length > 0).toBe(true);
    expect(Array.isArray(plugin.keywords) && plugin.keywords.length > 0).toBe(true);
    for (const k of plugin.keywords as unknown[]) expect(typeof k).toBe('string');
  });
});
