import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runSkillsInstall, type SkillsDeps, type SkillsInstallOptions } from '../src/commands/skills';
import { fakeIo } from './fake-io';

// F15 of the 0.4.0 review: `.claude/skills -> ../.agents/skills` is a set-up that projects use to share skills. Nothing is written
// through a link (S1), so the skill of the link's side is skipped, and the line says whether it is there anyway or what to do.

interface Setup {
  project: string;
  deps: SkillsDeps;
}

async function setup(): Promise<Setup> {
  const dir = await makeTempDir('sj-folder-links-');
  const sourceDir = join(dir, 'source');
  await mkdir(join(sourceDir, 'smokejumper'), { recursive: true });
  await writeFile(join(sourceDir, 'smokejumper', 'SKILL.md'), '# s\n');
  const project = join(dir, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  return { project, deps: { sourceDir, commandsDir: join(dir, 'no-commands'), version: '0.4.0' } };
}

/** `<project>/<folder>` as a relative link to `target` (a path from the folder that holds it), the real parents made first. */
async function link(s: Setup, folder: string, target: string): Promise<void> {
  await mkdir(join(s.project, folder, '..'), { recursive: true });
  await symlink(target, join(s.project, folder));
}

async function install(s: Setup, options: SkillsInstallOptions = {}) {
  const f = fakeIo(s.project, { HOME: join(s.project, '..', 'home') });
  const code = await runSkillsInstall(options, f.io, s.deps);
  return { code, lines: f.stdout().split('\n').filter(Boolean), stderr: f.stderr() };
}

const skillOf = (s: Setup, folder: string): Promise<string> => readFile(join(s.project, folder, 'smokejumper', 'SKILL.md'), 'utf8');

describe('skills install, a skills folder that is a link to the skills folder of the same project', () => {
  it('says that the skill is already there through the link when this command installed it there', async () => {
    const s = await setup();
    await link(s, '.claude/skills', '../.agents/skills');

    const r = await install(s);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.lines).toEqual([
      'installed .agents/skills/smokejumper',
      'unchanged .claude/skills/smokejumper (already there through the link .claude/skills)',
    ]);
    expect(await skillOf(s, '.agents/skills')).toBe('# s\n');
  });

  it('says so too when the skill was there already and is up to date, with --agent claude alone', async () => {
    const s = await setup();
    await link(s, '.claude/skills', '../.agents/skills');
    await install(s);

    const r = await install(s, { agent: 'claude' });

    expect(r.code).toBe(0);
    expect(r.lines).toEqual(['unchanged .claude/skills/smokejumper (already there through the link .claude/skills)']);
  });

  it('says it for a whole linked .claude as well', async () => {
    const s = await setup();
    await link(s, '.claude', '.agents');

    const r = await install(s);

    expect(r.lines).toEqual(['installed .agents/skills/smokejumper', 'unchanged .claude/skills/smokejumper (already there through the link .claude)']);
  });

  it('says what a dry run would do: the skill would be there', async () => {
    const s = await setup();
    await link(s, '.claude/skills', '../.agents/skills');

    const r = await install(s, { dryRun: true });

    expect(r.lines).toEqual([
      'would install .agents/skills/smokejumper',
      'unchanged .claude/skills/smokejumper (would be there through the link .claude/skills)',
    ]);
    expect(await readdir(join(s.project))).not.toContain('.agents');
  });

  it('says what to do when the skill is not there and the agent of the folder was not asked for (--agent claude)', async () => {
    const s = await setup();
    await link(s, '.claude/skills', '../.agents/skills');
    await mkdir(join(s.project, '.agents', 'skills'), { recursive: true });

    const r = await install(s, { agent: 'claude' });

    expect(r.code).toBe(0);
    expect(r.lines).toEqual([
      'skipped .claude/skills/smokejumper (.claude/skills is a link; nothing read or written): it leads to .agents/skills/smokejumper; install there with --agent agents',
    ]);
    expect(await readdir(join(s.project, '.agents', 'skills'))).toEqual([]);
  });

  it('does not say it is there when the skill of the folder it leads to was edited and was skipped', async () => {
    const s = await setup();
    await link(s, '.claude/skills', '../.agents/skills');
    await mkdir(join(s.project, '.agents', 'skills', 'smokejumper'), { recursive: true });
    await writeFile(join(s.project, '.agents', 'skills', 'smokejumper', 'SKILL.md'), '# mine\n');

    const r = await install(s);

    expect(r.code).toBe(0);
    expect(r.lines[0]).toMatch(/^skipped \.agents\/skills\/smokejumper \(modified; --force to replace\)/);
    expect(r.lines[1]).toBe('skipped .claude/skills/smokejumper (.claude/skills is a link; nothing read or written): it leads to .agents/skills/smokejumper, which is skipped above');
    expect(await skillOf(s, '.agents/skills')).toBe('# mine\n');
  });

  it('says what to do when the link leads to a folder of the project that is not an agent folder', async () => {
    const s = await setup();
    await link(s, '.claude/skills', '../shared');
    await mkdir(join(s.project, 'shared'));

    const r = await install(s);

    expect(r.lines[1]).toBe(
      'skipped .claude/skills/smokejumper (.claude/skills is a link; nothing read or written): it leads to shared/smokejumper; remove the link, or point it at .agents/skills or .claude/skills',
    );
    expect(await readdir(join(s.project, 'shared'))).toEqual([]);
  });

  it('says what to do when the link leads outside the project, and writes nothing there', async () => {
    const s = await setup();
    const outside = join(s.project, '..', 'outside');
    await mkdir(outside);
    await link(s, '.claude/skills', outside);

    const r = await install(s, { force: true });

    expect(r.code).toBe(0);
    expect(r.lines).toEqual([
      'installed .agents/skills/smokejumper',
      'skipped .claude/skills/smokejumper (.claude/skills is a link; nothing read or written): remove the link, or point it inside the project, to install here',
    ]);
    expect(await readdir(outside)).toEqual([]);
  });

  it('says what to do when the link leads to a folder that is not there, and is not an agent folder', async () => {
    const s = await setup();
    await link(s, '.claude/skills', '../nowhere/at/all');

    const r = await install(s, { agent: 'claude' });

    expect(r.lines).toEqual([
      'skipped .claude/skills/smokejumper (.claude/skills is a link; nothing read or written): it leads to nowhere/at/all/smokejumper; remove the link, or point it at .agents/skills or .claude/skills',
    ]);
  });

  it('is not said when no folder is a link (control)', async () => {
    const s = await setup();

    const r = await install(s);

    expect(r.lines).toEqual(['installed .agents/skills/smokejumper', 'installed .claude/skills/smokejumper']);
  });
});
