import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderSkillCommands, SKILL_COMMAND_GUIDANCE } from '../scripts/skill-commands';
import { cliSurface, commandHelps, root } from './helpers/cli-docs';

const HELPS = [
  { path: '', help: 'P' },
  { path: 'run', help: 'R' },
  { path: 'skills', help: 'G' },
  { path: 'skills install', help: 'I' },
];

const HEADER = [
  '# Smokejumper commands',
  '',
  "<!-- Generated from the CLI's own --help by scripts/gen-skill-commands.ts. Do not edit by hand. -->",
  '',
  'Run every command as `npx --no-install smokejumper <command>`, from the project (the folder of its config or one below it). A flag that is not listed here does not exist: the CLI exits 2 and lists the accepted ones.',
  '',
].join('\n');

describe('renderSkillCommands', () => {
  it('writes the program help, then one section per leaf with its guidance line and help', () => {
    const text = renderSkillCommands(HELPS, { run: 'Run it.', 'skills install': 'Copy it.' });
    expect(text).toBe(
      `${HEADER}\n## Contents\n\n- [Global options](#global-options)\n- [run](#run)\n- [skills install](#skills-install)\n\n## Global options\n\n\`\`\`text\nP\n\`\`\`\n\n## run\n\nRun it.\n\n\`\`\`text\nR\n\`\`\`\n\n## skills install\n\nCopy it.\n\n\`\`\`text\nI\n\`\`\`\n`,
    );
    expect(text).not.toContain('\nG\n');
    expect(text).not.toContain('## skills\n');
  });

  it('trims trailing whitespace from a help text and ends with exactly one newline', () => {
    const text = renderSkillCommands([{ path: '', help: 'P  \n\n' }, { path: 'run', help: 'R \n' }], { run: 'Run it.' });
    expect(text).toContain('```text\nP\n```');
    expect(text).toContain('```text\nR\n```\n');
    expect(text.endsWith('```\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
  });

  it('throws naming a command with no guidance line', () => {
    expect(() => renderSkillCommands(HELPS, { run: 'Run it.' })).toThrow(/no guidance line for: skills install/);
  });

  it('throws naming a guidance line for a command that does not exist', () => {
    expect(() => renderSkillCommands(HELPS, { run: 'Run it.', 'skills install': 'Copy it.', routes: 'x' })).toThrow(/guidance for unknown command: routes/);
  });

  it('treats a group as no leaf: a guidance line for the group is an unknown command', () => {
    expect(() => renderSkillCommands(HELPS, { run: 'Run it.', 'skills install': 'Copy it.', skills: 'x' })).toThrow(/guidance for unknown command: skills/);
  });

  it('names every missing line and every unknown key in one error', () => {
    const helps = [...HELPS, { path: 'plan', help: 'L' }];
    expect(() => renderSkillCommands(helps, { run: 'Run it.', 'skills install': 'Copy it.', zap: 'x', zip: 'y' })).toThrow(
      /no guidance line for: plan[\s\S]*guidance for unknown command: zap, zip/,
    );
  });
});

describe('SKILL_COMMAND_GUIDANCE', () => {
  it('has one line of at most 250 characters for each of the 24 leaf commands, in the order of the CLI', () => {
    expect(Object.keys(SKILL_COMMAND_GUIDANCE)).toEqual([
      'init',
      'auth from-chrome',
      'auth login',
      'crawl',
      'impact',
      'routes',
      'run',
      'ci',
      'baseline',
      'ignore',
      'report',
      'runs',
      'logs list',
      'logs show',
      'review',
      'analyze',
      'compare',
      'history',
      'plan',
      'spec proposals',
      'spec accept',
      'comment',
      'skills install',
      'skills status',
    ]);
    for (const [path, line] of Object.entries(SKILL_COMMAND_GUIDANCE)) {
      expect(line.includes('\n'), `${path}: one line`).toBe(false);
      expect(line.length, `${path}: at most 250 characters`).toBeLessThanOrEqual(250);
    }
  });

  it('writes only flags that its own command accepts', () => {
    const cli = cliSurface();
    const flagsIn = (text: string) => [...text.matchAll(/(?<![\w-])--[a-z][\w-]*/g)].map((m) => m[0]);
    for (const [path, line] of Object.entries(SKILL_COMMAND_GUIDANCE)) {
      const accepted = cli.commands.get(path);
      expect(accepted, `${path} is a registered command`).toBeDefined();
      // a code span that starts with another command (`plan --pack`) is checked against that command, not this one
      const spans = [...line.matchAll(/`([^`]*)`/g)].map((m) => m[1] as string);
      const named = spans.filter((s) => cli.commands.has(s.split(' ')[0] as string) && s.split(' ')[0] !== path);
      const own = flagsIn(named.reduce((rest, s) => rest.replace(`\`${s}\``, ' '), line));
      expect(own.filter((flag) => !accepted?.has(flag)), `${path}: flags it does not have`).toEqual([]);
      for (const span of named) {
        const other = cli.commands.get(span.split(' ')[0] as string);
        expect(flagsIn(span).filter((flag) => !other?.has(flag)), `${path}: flags of \`${span}\` that ${span.split(' ')[0]} does not have`).toEqual([]);
      }
    }
    // positive control: the routes line points at plan's flags, and plan has them
    expect(flagsIn(SKILL_COMMAND_GUIDANCE.routes ?? '')).toEqual(['--crawl', '--pack', '--routes-file']);
    expect(cli.commands.get('plan')?.has('--routes-file')).toBe(true);
    expect(cli.commands.get('routes')?.has('--routes-file')).toBe(false);
    // positive control: the check reads flags from a line that has some
    expect([...(SKILL_COMMAND_GUIDANCE.run ?? '').matchAll(/--[a-z][\w-]*/g)].map((m) => m[0])).toEqual(['--changed', '--base', '--spec', '--tag', '--json']);
  });
});

describe('skills/smokejumper/references/commands.md', () => {
  it('is what the generator renders from the CLI', () => {
    const file = readFileSync(join(root, 'skills', 'smokejumper', 'references', 'commands.md'), 'utf8');
    expect(file, 'run: npx -y pnpm@12.23.0 gen:skill-commands').toBe(renderSkillCommands(commandHelps(80)));
  });
});
