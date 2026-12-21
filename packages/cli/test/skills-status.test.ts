import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SKILL_AGENTS, installSkills, obsoleteSkillDirs, skillStatus } from '../src/skills/install';
import { projectRoot } from '../src/skills/root';
import { type SkillTree } from '../src/skills/tree';
import { tree, NEW, OLD, OLD_MINUS_GONE, NEWER, RELEASE_010, freshRoot, optionsFor, skillDir, write, text } from './skills-install-shared';

describe('skillStatus', () => {
  const statusRows: {
    name: string;
    prepare: (root: string) => Promise<void>;
    bundle: ReadonlyMap<string, SkillTree>;
    state: string;
    installedVersion: string | null;
  }[] = [
    {
      name: 'nothing installed',
      prepare: async () => {},
      bundle: NEW,
      state: 'missing',
      installedVersion: null,
    },
    {
      name: 'the bundled copy installed',
      prepare: async (root) => {
        await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));
      },
      bundle: NEW,
      state: 'current',
      installedVersion: '0.2.0',
    },
    {
      name: 'a pristine older copy',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
      },
      bundle: NEW,
      state: 'outdated',
      installedVersion: '0.1.0',
    },
    {
      name: 'an edited copy',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
        await writeFile(join(skillDir(root, 'claude'), 'SKILL.md'), '# mine\n');
      },
      bundle: NEW,
      state: 'modified',
      installedVersion: '0.1.0',
    },
    {
      name: 'an unmarked hand copy of the 0.1.0 skill',
      prepare: async (root) => {
        await write(join(skillDir(root, 'claude'), 'SKILL.md'), await text(RELEASE_010));
      },
      bundle: NEW,
      state: 'outdated',
      installedVersion: '0.1.0',
    },
    {
      name: 'a hand copy that differs',
      prepare: async (root) => {
        await write(join(skillDir(root, 'claude'), 'SKILL.md'), '# old\n');
        await write(join(skillDir(root, 'claude'), 'references/a.md'), 'a\n');
      },
      bundle: NEW,
      state: 'modified',
      installedVersion: null,
    },
    {
      name: 'a CRLF copy of the bundled files',
      prepare: async (root) => {
        await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));
        await writeFile(join(skillDir(root, 'claude'), 'SKILL.md'), '# s\r\n');
        await writeFile(join(skillDir(root, 'claude'), 'references/a.md'), 'a\r\n');
      },
      bundle: NEW,
      state: 'current',
      installedVersion: '0.2.0',
    },
    {
      name: 'the bundled copy plus the user\'s own file',
      prepare: async (root) => {
        await installSkills(NEW, optionsFor(root, { agents: ['claude'] }));
        await write(join(skillDir(root, 'claude'), 'notes.md'), 'mine\n');
      },
      bundle: NEW,
      state: 'current',
      installedVersion: '0.2.0',
    },
    {
      name: 'a pristine older copy plus the user\'s own file',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
        await write(join(skillDir(root, 'claude'), '.DS_Store'), 'finder\n');
      },
      bundle: NEW,
      state: 'outdated',
      installedVersion: '0.1.0',
    },
    {
      name: 'a pristine older copy plus a different user file where the bundle adds one',
      prepare: async (root) => {
        await installSkills(OLD_MINUS_GONE, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
        await write(join(skillDir(root, 'claude'), 'references/b.md'), 'mine\n');
      },
      bundle: NEWER,
      state: 'modified',
      installedVersion: '0.1.0',
    },
    {
      name: 'an edited older copy plus the user\'s own file',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
        await write(join(skillDir(root, 'claude'), '.DS_Store'), 'finder\n');
        await writeFile(join(skillDir(root, 'claude'), 'SKILL.md'), '# mine\n');
      },
      bundle: NEW,
      state: 'modified',
      installedVersion: '0.1.0',
    },
    {
      name: 'a pristine copy against a bundle that only drops a file',
      prepare: async (root) => {
        await installSkills(OLD, optionsFor(root, { agents: ['claude'], version: '0.1.0' }));
      },
      bundle: OLD_MINUS_GONE,
      state: 'outdated',
      installedVersion: '0.1.0',
    },
    {
      name: 'a copy that lacks a bundled file',
      prepare: async (root) => {
        await write(join(skillDir(root, 'claude'), 'SKILL.md'), '# s\n');
      },
      bundle: NEW,
      state: 'modified',
      installedVersion: null,
    },
  ];

  it.each(statusRows)('skillStatus is $state for $name', async ({ prepare, bundle, state, installedVersion }) => {
    const root = await freshRoot();
    await prepare(root);

    const statuses = await skillStatus(bundle, { root, agents: ['claude'] });

    expect(statuses).toEqual([
      { skill: 'smokejumper', agent: 'claude', dir: skillDir(root, 'claude'), state, installedVersion },
    ]);
  });

  it('skillStatus calls a dangling link missing and a plain file at the folder path modified', async () => {
    const root = await freshRoot();
    await mkdir(join(root, '.claude/skills'), { recursive: true });
    await mkdir(join(root, '.agents/skills'), { recursive: true });
    await symlink(join(root, 'nowhere'), skillDir(root, 'claude'), 'dir');
    await writeFile(skillDir(root, 'agents'), 'a file, not a folder\n');

    const statuses = await skillStatus(NEW, { root, agents: SKILL_AGENTS });

    expect(statuses.map((s) => [s.agent, s.state, s.installedVersion])).toEqual([
      ['agents', 'modified', null],
      ['claude', 'missing', null],
    ]);
  });

  it('skillStatus reads through a link and reports agents before claude', async () => {
    const root = await freshRoot();
    await installSkills(NEW, optionsFor(root, { agents: ['agents'] }));
    await mkdir(join(root, '.claude/skills'), { recursive: true });
    await symlink('../../.agents/skills/smokejumper', skillDir(root, 'claude'), 'dir');

    const statuses = await skillStatus(NEW, { root, agents: ['claude', 'agents'] });

    expect(statuses.map((s) => [s.agent, s.state, s.installedVersion])).toEqual([
      ['agents', 'current', '0.2.0'],
      ['claude', 'current', '0.2.0'],
    ]);
  });
});

describe('obsoleteSkillDirs', () => {
  it('obsoleteSkillDirs lists the smokejumper-review folders that exist and deletes nothing', async () => {
    const root = await freshRoot();
    const old = join(root, '.claude/skills/smokejumper-review');
    await write(join(old, 'SKILL.md'), '# old review\n');

    const found = await obsoleteSkillDirs(NEW, root, SKILL_AGENTS);

    expect(found).toEqual([old]);
    expect(await text(join(old, 'SKILL.md'))).toBe('# old review\n');

    const holding = new Map([...NEW, ['smokejumper-review', tree({ 'SKILL.md': 'r\n' })]]);
    expect(await obsoleteSkillDirs(holding, root, SKILL_AGENTS)).toEqual([]);
  });
});

describe('projectRoot', () => {
  it('projectRoot is the nearest folder with a .git entry, else the folder itself', async () => {
    const withDir = await freshRoot();
    await mkdir(join(withDir, '.git'));
    await mkdir(join(withDir, 'apps/web'), { recursive: true });
    expect(await projectRoot(join(withDir, 'apps/web'))).toBe(withDir);

    const withFile = await freshRoot();
    await writeFile(join(withFile, '.git'), 'gitdir: /elsewhere\n');
    await mkdir(join(withFile, 'apps/web'), { recursive: true });
    expect(await projectRoot(join(withFile, 'apps/web'))).toBe(withFile);

    const none = await freshRoot();
    await mkdir(join(none, 'apps/web'), { recursive: true });
    expect(await projectRoot(join(none, 'apps/web'))).toBe(join(none, 'apps/web'));
  });

  it('projectRoot prefers the nearest .git when a parent folder has one too', async () => {
    const outer = await freshRoot();
    await mkdir(join(outer, '.git'));
    await mkdir(join(outer, 'inner/.git'), { recursive: true });
    await mkdir(join(outer, 'inner/src'));

    expect(await projectRoot(join(outer, 'inner/src'))).toBe(join(outer, 'inner'));
  });
});
