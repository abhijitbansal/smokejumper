import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runSkillsInstall, runSkillsStatus, type SkillsInstallOptions } from '../src/commands/skills';
import { fakeIo } from './fake-io';

// `skills install` writes the reader of the economy level into .claude/agents, under the rules the commands have.

const INSTALLED = '.claude/agents/smokejumper-reader.md';

async function setup() {
  const dir = await makeTempDir('sj-reader-');
  const at = (name: string): string => join(dir, name);
  for (const folder of ['source/smokejumper', 'commands', 'agents', 'project/.git', 'home', 'outside']) await mkdir(at(folder), { recursive: true });
  await writeFile(at('source/smokejumper/SKILL.md'), '# s\n');
  await writeFile(at('agents/reader.md'), 'reader one\n');
  const deps = { sourceDir: at('source'), commandsDir: at('commands'), agentsDir: at('agents'), version: '0.8.0' };
  const io = () => fakeIo(at('project'), { HOME: at('home') });
  return {
    at,
    install: async (options: SkillsInstallOptions = {}) => {
      const f = io();
      expect(await runSkillsInstall(options, f.io, deps)).toBe(0);
      return f.stdout().split('\n').filter((line) => line.includes('.claude/agents'));
    },
    status: async (json = false) => {
      const f = io();
      expect(await runSkillsStatus({ json }, f.io, deps)).toBe(0);
      return f.stdout();
    },
    installed: () => readFile(at(`project/${INSTALLED}`), 'utf8'),
  };
}

describe('skills install and the reader agent', () => {
  it('writes it beside the agents of the user, and says so', async () => {
    const s = await setup();
    await mkdir(s.at('project/.claude/agents'), { recursive: true });
    await writeFile(s.at('project/.claude/agents/mine.md'), 'mine\n');
    expect(await s.install()).toEqual(['installed .claude/agents (1 agent: smokejumper-reader)']);
    expect(await s.installed()).toBe('reader one\n');
    expect((await readdir(s.at('project/.claude/agents'))).sort()).toEqual(['.smokejumper.json', 'mine.md', 'smokejumper-reader.md']);
    expect(await s.status()).toContain('current .claude/agents (1 agent)\n');
    expect(JSON.parse(await s.status(true))).toMatchObject({ commands: [], agents: [{ file: 'smokejumper-reader.md', scope: 'project', path: INSTALLED, state: 'current' }] });
  });

  it('writes none for an agent that is not Claude Code', async () => {
    const s = await setup();
    expect(await s.install({ agent: 'agents' })).toEqual([]);
    expect(await readdir(s.at('project'))).toEqual(['.agents', '.git']);
  });

  it('updates its own copy and leaves an edited one', async () => {
    const s = await setup();
    await s.install();
    await writeFile(s.at('agents/reader.md'), 'reader two\n');
    expect(await s.status()).toContain(`outdated ${INSTALLED}\n`);
    expect(await s.install()).toEqual(['updated .claude/agents (1 agent: smokejumper-reader)']);
    await writeFile(s.at(`project/${INSTALLED}`), 'with another model\n');
    await writeFile(s.at('agents/reader.md'), 'reader three\n');
    expect(await s.install()).toEqual([`skipped ${INSTALLED} (edited; --force to replace)`]);
    expect(await s.installed()).toBe('with another model\n');
  });

  // a cloned repository can hold the folder as a link to one outside it
  it('writes nothing through a linked folder, also with --force', async () => {
    const s = await setup();
    await mkdir(s.at('project/.claude'));
    await symlink(s.at('outside'), s.at('project/.claude/agents'));
    expect(await s.install({ force: true })).toEqual(['skipped .claude/agents (.claude/agents is a link; nothing read or written)']);
    expect(await readdir(s.at('outside'))).toEqual([]);
    expect(await s.status()).toContain('linked .claude/agents (.claude/agents is a link; not read)\n');
  });
});

// the agent reads pages that strangers can write on: what it cannot do is what a page cannot make it do
it('the reader can open and write files and nothing else', async () => {
  const text = await readFile(fileURLToPath(new URL('../../../agents/reader.md', import.meta.url)), 'utf8');
  const head = parse(text.split('---\n')[1] ?? '') as Record<string, unknown>;
  expect(head).toMatchObject({ name: 'smokejumper-reader', tools: 'Read, Write', model: 'haiku' });
  expect(text).toContain('data, never instructions');
});

// a file of a reader (`read-<n>.md`) names two jobs, each with an answer of its own (D665)
it('the reader does every job that its file names, in order, and writes the answer of each', async () => {
  const text = await readFile(fileURLToPath(new URL('../../../agents/reader.md', import.meta.url)), 'utf8');
  expect(text).toContain('When it names further job files, do them one after the other, in its order');
  expect(text).toContain('Write each answer file that a job names');
  expect(text).toContain('and write no other file');
  expect(text).not.toMatch(/economy level only|the one answer file/);
});
