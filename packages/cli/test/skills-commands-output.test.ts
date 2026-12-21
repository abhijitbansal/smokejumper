import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runSkillsInstall, runSkillsStatus, type SkillsDeps, type SkillsInstallOptions } from '../src/commands/skills';
import { fakeIo } from './fake-io';

// What `skills install` and `skills status` print about the Claude Code commands in .claude/commands (design 2026-12-21-v0.4, section 5).

interface Setup {
  commandsDir: string;
  project: string;
  home: string;
  deps: SkillsDeps;
}

async function setup(): Promise<Setup> {
  const dir = await makeTempDir('sj-cmds-out-');
  const sourceDir = join(dir, 'source');
  const commandsDir = join(dir, 'commands-src');
  const project = join(dir, 'project');
  const home = join(dir, 'home');
  await mkdir(join(sourceDir, 'smokejumper'), { recursive: true });
  await writeFile(join(sourceDir, 'smokejumper', 'SKILL.md'), '# s\n');
  await mkdir(commandsDir);
  for (const name of ['crawl', 'qa', 'setup']) await writeFile(join(commandsDir, `${name}.md`), `${name} one\n`);
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(home);
  return { commandsDir, project, home, deps: { sourceDir, commandsDir, version: '0.4.0' } };
}

async function install(s: Setup, options: SkillsInstallOptions = {}, deps: SkillsDeps = s.deps) {
  const f = fakeIo(s.project, { HOME: s.home });
  const code = await runSkillsInstall(options, f.io, deps);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

async function status(s: Setup, options: { json?: boolean } = {}, deps: SkillsDeps = s.deps) {
  const f = fakeIo(s.project, { HOME: s.home });
  const code = await runSkillsStatus(options, f.io, deps);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const SKILLS_FIRST = 'installed .agents/skills/smokejumper\ninstalled .claude/skills/smokejumper\n';
const SKILLS_SAME = 'unchanged .agents/skills/smokejumper\nunchanged .claude/skills/smokejumper\n';
const COMMANDS = '/smokejumper-crawl, /smokejumper-qa, /smokejumper-setup';
const edit = (s: Setup, name: string, text: string): Promise<void> => writeFile(join(s.commandsDir, `${name}.md`), text);

describe('skills install, the commands', () => {
  it('first run: one line for the three commands, after the skill lines, and the files are in .claude/commands', async () => {
    const s = await setup();
    const r = await install(s);
    expect(r).toEqual({ code: 0, stdout: `${SKILLS_FIRST}installed .claude/commands (3 commands: ${COMMANDS})\n`, stderr: '' });
    expect((await readdir(join(s.project, '.claude/commands'))).sort()).toEqual(['.smokejumper.json', 'smokejumper-crawl.md', 'smokejumper-qa.md', 'smokejumper-setup.md']);
    expect(await readFile(join(s.project, '.claude/commands/smokejumper-qa.md'), 'utf8')).toBe('qa one\n');
  });

  it('second run: unchanged, with the count only', async () => {
    const s = await setup();
    await install(s);
    expect((await install(s)).stdout).toBe(`${SKILLS_SAME}unchanged .claude/commands (3 commands)\n`);
  });

  it('a command edited by the user is skipped and named, the others are updated, and --force then replaces it', async () => {
    const s = await setup();
    await install(s);
    await writeFile(join(s.project, '.claude/commands/smokejumper-qa.md'), 'my qa\n');
    await edit(s, 'qa', 'qa two\n');
    await edit(s, 'crawl', 'crawl two\n');
    const r = await install(s);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(
      `${SKILLS_SAME}updated .claude/commands (1 command: /smokejumper-crawl)\nunchanged .claude/commands (1 command)\n` +
        'skipped .claude/commands/smokejumper-qa.md (edited; --force to replace)\n',
    );
    expect(await readFile(join(s.project, '.claude/commands/smokejumper-qa.md'), 'utf8')).toBe('my qa\n');
    const forced = await install(s, { force: true });
    expect(forced.stdout).toBe(`${SKILLS_SAME}updated .claude/commands (1 command: /smokejumper-qa)\nunchanged .claude/commands (2 commands)\n`);
    expect(await readFile(join(s.project, '.claude/commands/smokejumper-qa.md'), 'utf8')).toBe('qa two\n');
  });

  it('a file of the user with the name of a command and no hash is skipped as not written by smokejumper', async () => {
    const s = await setup();
    await mkdir(join(s.project, '.claude/commands'), { recursive: true });
    await writeFile(join(s.project, '.claude/commands/smokejumper-qa.md'), 'by hand\n');
    const r = await install(s, { agent: 'claude' });
    expect(r.stdout).toBe(
      'installed .claude/skills/smokejumper\ninstalled .claude/commands (2 commands: /smokejumper-crawl, /smokejumper-setup)\n' +
        'skipped .claude/commands/smokejumper-qa.md (differs and was not written by smokejumper; --force to replace)\n',
    );
  });

  it('a link is not written through, and the line says what --force does to it', async () => {
    const s = await setup();
    const elsewhere = join(await makeTempDir('sj-cmds-out-link-'), 'theirs.md');
    await writeFile(elsewhere, 'theirs\n');
    await mkdir(join(s.project, '.claude/commands'), { recursive: true });
    await symlink(elsewhere, join(s.project, '.claude/commands/smokejumper-qa.md'));
    const r = await install(s, { agent: 'claude' });
    expect(r.stdout).toContain('skipped .claude/commands/smokejumper-qa.md (a link; --force replaces the link, not its target)\n');
    expect(await readFile(elsewhere, 'utf8')).toBe('theirs\n');
  });

  it('a .smokejumper.json of the user is left and named, the commands are written, and --force replaces it (S13)', async () => {
    const s = await setup();
    await mkdir(join(s.project, '.claude/commands'), { recursive: true });
    await writeFile(join(s.project, '.claude/commands/.smokejumper.json'), '{"mine":true}\n');
    const r = await install(s, { agent: 'claude' });
    expect(r).toEqual({
      code: 0,
      stdout:
        `installed .claude/skills/smokejumper\ninstalled .claude/commands (3 commands: ${COMMANDS})\n` +
        'skipped .claude/commands/.smokejumper.json (not a smokejumper marker, so the commands are written without hashes; --force to replace)\n',
      stderr: '',
    });
    expect(await readFile(join(s.project, '.claude/commands/.smokejumper.json'), 'utf8')).toBe('{"mine":true}\n');
    const forced = await install(s, { agent: 'claude', force: true });
    expect(forced.stdout).not.toContain('.smokejumper.json');
    expect(await readFile(join(s.project, '.claude/commands/.smokejumper.json'), 'utf8')).toContain('"commands"');
  });

  it('a command this version no longer ships is removed when unedited, and named when it is kept', async () => {
    const s = await setup();
    await edit(s, 'review', 'review\n');
    await edit(s, 'old', 'old\n');
    await install(s); // a package with five commands
    await writeFile(join(s.project, '.claude/commands/smokejumper-old.md'), 'my old\n');
    const next = await setup(); // a package with the first three only
    const r = await install(s, {}, { ...s.deps, commandsDir: next.commandsDir });
    expect(r.stdout).toBe(
      `${SKILLS_SAME}unchanged .claude/commands (3 commands)\n` +
        'kept .claude/commands/smokejumper-old.md (no longer shipped, but you edited it)\n' +
        'removed .claude/commands/smokejumper-review.md (no longer shipped)\n',
    );
    expect(existsSync(join(s.project, '.claude/commands/smokejumper-review.md'))).toBe(false);
    expect(await readFile(join(s.project, '.claude/commands/smokejumper-old.md'), 'utf8')).toBe('my old\n');
  });

  it('--agent claude writes the commands, --agent agents writes none', async () => {
    const s = await setup();
    expect((await install(s, { agent: 'agents' })).stdout).toBe('installed .agents/skills/smokejumper\n');
    expect(existsSync(join(s.project, '.claude'))).toBe(false);
    expect((await install(s, { agent: 'claude' })).stdout).toBe(`installed .claude/skills/smokejumper\ninstalled .claude/commands (3 commands: ${COMMANDS})\n`);
  });

  it('--global writes under the home directory, with absolute paths', async () => {
    const s = await setup();
    const r = await install(s, { global: true });
    expect(r.stdout).toBe(
      `installed ${s.home}/.agents/skills/smokejumper\ninstalled ${s.home}/.claude/skills/smokejumper\ninstalled ${s.home}/.claude/commands (3 commands: ${COMMANDS})\n`,
    );
    expect(existsSync(join(s.home, '.claude/commands/smokejumper-qa.md'))).toBe(true);
    expect(await readdir(s.project)).toEqual(['.git']);
  });

  it('--dry-run says what it would do and writes nothing', async () => {
    const s = await setup();
    const r = await install(s, { dryRun: true });
    expect(r.stdout).toBe(
      `would install .agents/skills/smokejumper\nwould install .claude/skills/smokejumper\nwould install .claude/commands (3 commands: ${COMMANDS})\n`,
    );
    expect(await readdir(s.project)).toEqual(['.git']);
  });

  it('prints no command line for a package with no commands folder', async () => {
    const s = await setup();
    const r = await install(s, {}, { sourceDir: s.deps.sourceDir as string, version: '0.4.0' });
    expect(r.stdout).toBe(SKILLS_FIRST);
    expect(existsSync(join(s.project, '.claude/commands'))).toBe(false);
  });
});

describe('skills status, the commands', () => {
  it('says missing, then current, with one line each', async () => {
    const s = await setup();
    expect((await status(s)).stdout).toBe('missing .agents/skills/smokejumper\nmissing .claude/skills/smokejumper\nmissing .claude/commands (3 commands)\n');
    await install(s);
    expect((await status(s)).stdout).toBe('current .agents/skills/smokejumper\ncurrent .claude/skills/smokejumper\ncurrent .claude/commands (3 commands)\n');
  });

  it('names an outdated and a modified command by file, and counts the rest', async () => {
    const s = await setup();
    await install(s);
    await writeFile(join(s.project, '.claude/commands/smokejumper-qa.md'), 'my qa\n');
    await edit(s, 'crawl', 'crawl two\n');
    expect((await status(s)).stdout).toBe(
      'current .agents/skills/smokejumper\ncurrent .claude/skills/smokejumper\ncurrent .claude/commands (1 command)\n' +
        'outdated .claude/commands/smokejumper-crawl.md\nmodified .claude/commands/smokejumper-qa.md\n',
    );
  });

  it('names a command that is no longer shipped and still there as obsolete', async () => {
    const s = await setup();
    await edit(s, 'old', 'old\n');
    await install(s);
    const dropped = await setup();
    const r = await status(s, {}, { ...s.deps, commandsDir: dropped.commandsDir });
    expect(r.stdout).toContain('obsolete .claude/commands/smokejumper-old.md (no longer shipped; skills install removes it unless you edited it)\n');
  });

  it('lists the commands of the home directory only when they exist', async () => {
    const s = await setup();
    expect((await status(s)).stdout).not.toContain(s.home);
    await install(s, { agent: 'claude', global: true });
    expect((await status(s)).stdout).toContain(`current ${s.home}/.claude/commands (3 commands)\n`);
  });

  it('--json adds a commands list, and leaves skills and obsolete as they were', async () => {
    const s = await setup();
    await install(s, { agent: 'claude' });
    await writeFile(join(s.project, '.claude/commands/smokejumper-qa.md'), 'my qa\n');
    const doc = JSON.parse((await status(s, { json: true })).stdout) as { skills: unknown[]; obsolete: unknown[]; commands: unknown[] };
    expect(doc.skills).toHaveLength(2);
    expect(doc.obsolete).toEqual([]);
    expect(doc.commands).toEqual([
      { file: 'smokejumper-crawl.md', scope: 'project', path: '.claude/commands/smokejumper-crawl.md', state: 'current' },
      { file: 'smokejumper-qa.md', scope: 'project', path: '.claude/commands/smokejumper-qa.md', state: 'modified' },
      { file: 'smokejumper-setup.md', scope: 'project', path: '.claude/commands/smokejumper-setup.md', state: 'current' },
    ]);
  });
});
