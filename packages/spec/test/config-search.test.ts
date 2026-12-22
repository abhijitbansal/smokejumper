// Where a config is looked for, and the safety rules of looking above the working directory: a config decides where a command
// goes and what it sends, and the walk takes a file that the person did not point at. Each rule has a test and, where it can, the control that shows the walk works
// without it. Folders are real temp folders; who owns them is a seam, so a test can make a folder another user's.
import { chmod, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIG_NAMES, findConfig, findGitRoot, LeftoverConfigError, loadConfig, type ConfigSeams } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

const CONFIG = 'baseURL: http://127.0.0.1:1\n';
const ME = 1000;
const OTHER = 2000;
/** The seams of a Linux user 1000 who owns every folder. */
const mine: ConfigSeams = { platform: 'linux', uid: ME, env: {}, fileOwner: async () => ME };
/** The seams of the same user when `path` itself belongs to user 2000. */
const ownedByOther = (path: string): ConfigSeams => ({ ...mine, fileOwner: async (p) => (p === path ? OTHER : ME) });

interface Tree {
  /** the folder that holds `.git` and is the project root */
  root: string;
  /** a folder two levels below it: where the command runs */
  sub: string;
}

/** `<base>/proj` holds the `.git` entry (a folder, or a file as in a linked work tree) and `<base>/proj/apps/web` is the working directory. */
async function tree(gitIs: 'folder' | 'file' | 'none' = 'folder'): Promise<Tree & { base: string }> {
  const base = await realpath(await makeTempDir('sj-search-'));
  const root = join(base, 'proj');
  const sub = join(root, 'apps', 'web');
  await mkdir(sub, { recursive: true });
  // the folders of a test are never group or world writable, whatever the umask of the machine is
  for (const dir of [base, root, join(root, 'apps'), sub]) await chmod(dir, 0o755);
  if (gitIs === 'folder') await mkdir(join(root, '.git'));
  if (gitIs === 'file') await writeFile(join(root, '.git'), 'gitdir: /elsewhere/.git/worktrees/x\n');
  return { base, root, sub };
}

/** A file that only its owner can write, whatever the umask of the machine is (the file rule of F12 looks at the mode). */
async function plainFile(path: string, text = CONFIG): Promise<void> {
  await writeFile(path, text);
  if (process.platform !== 'win32') await chmod(path, 0o644);
}

const put = (dir: string, name = 'smokejumper.config.yaml', text = CONFIG): Promise<void> => plainFile(join(dir, name), text);

describe('findConfig', () => {
  it('finds the config of the working directory as it always did, with no real path taken and no folder above read', async () => {
    const t = await tree();
    await put(t.sub);
    await put(t.root);

    const found = await findConfig(t.sub, mine);

    expect(found).toEqual({ file: join(t.sub, 'smokejumper.config.yaml'), found: 'cwd', lookedUpTo: null });
  });

  it('keeps the name of the working directory as given, so a path that goes through a link is not rewritten', async () => {
    const t = await tree();
    await put(t.sub);
    const link = join(t.base, 'link');
    await symlink(t.sub, link);

    expect((await findConfig(link, mine)).file).toBe(join(link, 'smokejumper.config.yaml'));
  });

  it('finds the config of the folder that holds .git, from a folder below it', async () => {
    const t = await tree();
    await put(t.root);

    expect(await findConfig(t.sub, mine)).toEqual({ file: join(t.root, 'smokejumper.config.yaml'), found: 'above', lookedUpTo: t.root });
  });

  it('takes the nearest config when two folders have one', async () => {
    const t = await tree();
    await put(t.root);
    await put(join(t.root, 'apps'), 'smokejumper.config.yml');

    expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'apps', 'smokejumper.config.yml'));
  });

  it('takes the names of one folder in the order of the lookup', async () => {
    const t = await tree();
    await put(t.root, 'smokejumper.config.yml');
    await put(t.root, 'smokejumper.config.yaml');

    expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'smokejumper.config.yaml'));
  });

  // each row: the files of one folder, and the one that is taken; the YAML names come before every leftover code config (D428)
  it.each([
    [['smokejumper.config.yaml', 'smokejumper.config.yml', 'smokejumper.config.ts'], 'smokejumper.config.yaml'],
    [['smokejumper.config.yml', 'smokejumper.config.ts', 'smokejumper.config.mts'], 'smokejumper.config.yml'],
  ])('of %j takes %s, in the working directory and above it', async (names, taken) => {
    const t = await tree();
    for (const name of names) await put(t.sub, name);
    const above = await tree();
    for (const name of names) await put(above.root, name);

    expect((await findConfig(t.sub, mine)).file).toBe(join(t.sub, taken));
    expect((await findConfig(above.sub, mine)).file).toBe(join(above.root, taken));
  });

  it('loads a YAML config found above with the environment it is given', async () => {
    const t = await tree();
    await put(t.root, 'smokejumper.config.yaml', 'baseURL: ${SJ_ABOVE}\n');

    const config = await loadConfig(t.sub, undefined, { ...mine, env: { SJ_ABOVE: 'http://127.0.0.1:7' } });

    expect([config?.baseURL, config?.file]).toEqual(['http://127.0.0.1:7', join(t.root, 'smokejumper.config.yaml')]);
  });

  it('stops at a .git that is a file, as a linked work tree has', async () => {
    const t = await tree('file');
    await put(t.root);

    expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'smokejumper.config.yaml'));
  });

  it('never looks above the folder that holds .git', async () => {
    const t = await tree();
    await put(t.base);

    expect(await findConfig(t.sub, mine)).toEqual({ file: null, found: null, lookedUpTo: t.root });
  });

  it('does not walk when no .git is above, and does when one is (control)', async () => {
    const none = await tree('none');
    await put(none.root);
    const git = await tree('folder');
    await put(git.root);

    expect(await findConfig(none.sub, mine)).toEqual({ file: null, found: null, lookedUpTo: null });
    expect((await findConfig(git.sub, mine)).file).toBe(join(git.root, 'smokejumper.config.yaml'));
  });

  it('starts from the real path of the folder, so a link into a project walks the project and not the folder that holds the link', async () => {
    const t = await tree();
    await put(t.root);
    const elsewhere = join(t.base, 'elsewhere');
    await mkdir(elsewhere);
    await put(elsewhere, 'smokejumper.config.yaml', 'baseURL: http://127.0.0.1:2\n');
    const link = join(elsewhere, 'web');
    await symlink(t.sub, link);

    const found = await findConfig(link, mine);

    expect(found.file).toBe(join(t.root, 'smokejumper.config.yaml'));
  });

  describe('owner', () => {
    it('stops at a folder that another user owns and says which one', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, ownedByOther(join(t.root, 'apps')));

      expect(found).toEqual({ file: null, found: null, lookedUpTo: null, stopped: `the folders above were not searched: ${join(t.root, 'apps')} is owned by another user` });
    });

    it('does not trust a .git that sits in a folder of another user: the folder that holds it is not walked into', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, ownedByOther(t.root));

      expect(found).toEqual({ file: null, found: null, lookedUpTo: null, stopped: `the folders above were not searched: ${t.root} is owned by another user` });
    });

    it('goes above a folder of its own when the folders it passes are its own (control)', async () => {
      const t = await tree();
      await put(t.root);

      expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'smokejumper.config.yaml'));
    });

    it('does not walk at all from a working directory that another user owns', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, ownedByOther(t.sub));

      expect(found).toEqual({ file: null, found: null, lookedUpTo: null, stopped: `the folders above were not searched: ${t.sub} is owned by another user` });
    });

    it('still loads the config of the working directory when another user owns the folder, as before the walk existed', async () => {
      const t = await tree();
      await put(t.sub);

      expect((await findConfig(t.sub, ownedByOther(t.sub))).file).toBe(join(t.sub, 'smokejumper.config.yaml'));
    });

    it('refuses a config file that another user owns, in a folder that the user owns, and says so', async () => {
      const t = await tree();
      const file = join(t.root, 'smokejumper.config.yaml');
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, fileOwner: async (p) => (p === file ? OTHER : ME) });

      expect(found).toEqual({ file: null, found: null, lookedUpTo: t.root, stopped: `${file} was not loaded: it is owned by another user` });
    });

    it('does not go on to a config higher up after refusing one', async () => {
      const t = await tree();
      const refused = join(t.root, 'apps', 'smokejumper.config.yaml');
      await put(join(t.root, 'apps'));
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, fileOwner: async (p) => (p === refused ? OTHER : ME) });

      expect(found.file).toBeNull();
      expect(found.stopped).toBe(`${refused} was not loaded: it is owned by another user`);
    });

    it('does not walk when the owner of the working directory cannot be read', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, fileOwner: async () => null });

      expect(found.file).toBeNull();
      expect(found.stopped).toBe(`the folders above were not searched: the owner of ${t.sub} cannot be read`);
    });

    it('asks the real file system when no seam is given: a folder of the current user is walked', async () => {
      if (process.getuid === undefined) return;
      const t = await tree();
      await put(t.root);

      expect((await findConfig(t.sub, { env: {} })).file).toBe(join(t.root, 'smokejumper.config.yaml'));
    });
  });

  describe('a folder that others can write to (S10)', () => {
    const isolated = process.platform === 'win32';

    it.skipIf(isolated)('stops at a folder that everyone can write to, and says which one', async () => {
      const t = await tree();
      await put(t.root);
      const apps = join(t.root, 'apps');
      await chmod(apps, 0o777);

      const found = await findConfig(t.sub, mine);

      expect(found).toEqual({ file: null, found: null, lookedUpTo: null, stopped: `the folders above were not searched: ${apps} can be written by everyone` });
    });

    it.skipIf(isolated)('does not take the sticky bit as an excuse', async () => {
      const t = await tree();
      await put(t.root);
      await chmod(join(t.root, 'apps'), 0o1777);

      const found = await findConfig(t.sub, mine);

      expect(found.file).toBeNull();
      expect(found.stopped).toBe(`the folders above were not searched: ${join(t.root, 'apps')} can be written by everyone`);
    });

    it.skipIf(isolated)('also refuses the working directory and the folder that holds .git when everyone can write to it', async () => {
      for (const where of ['sub', 'root'] as const) {
        const t = await tree();
        await put(t.root);
        await chmod(t[where], 0o777);

        const found = await findConfig(t.sub, mine);

        expect(found.file, where).toBeNull();
        expect(found.stopped, where).toBe(`the folders above were not searched: ${t[where]} can be written by everyone`);
      }
    });

    it.skipIf(isolated)('still loads the config of a working directory that everyone can write to, as before the walk existed', async () => {
      const t = await tree();
      await put(t.sub);
      await chmod(t.sub, 0o777);

      expect((await findConfig(t.sub, mine)).file).toBe(join(t.sub, 'smokejumper.config.yaml'));
    });

    /** The folder `where` reads as mode `mode` and group `gid`, and every other folder as a plain one (0755, the user's group). */
    const modeOf = (where: string, mode: number, gid: number) => async (path: string) => ({ mode: path === where ? mode : 0o755, gid: path === where ? gid : ME });

    it('refuses a folder that its group can write to when the group is not the user\'s own', async () => {
      const t = await tree();
      await put(t.root);
      const apps = join(t.root, 'apps');

      const found = await findConfig(t.sub, { ...mine, gid: ME, fileMode: modeOf(apps, 0o775, 20) });

      expect(found).toEqual({ file: null, found: null, lookedUpTo: null, stopped: `the folders above were not searched: ${apps} can be written by its group, which is not your own` });
    });

    it('takes a folder that its group can write to when the group is the private group of the user (umask 002: group id and user id are one)', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, gid: ME, fileMode: modeOf(join(t.root, 'apps'), 0o775, ME) });

      expect(found.file).toBe(join(t.root, 'smokejumper.config.yaml'));
    });

    it('does not take a group that is the process group but not a private one (a shared group like staff, where group id and user id differ)', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, uid: ME, gid: 20, fileMode: modeOf(join(t.root, 'apps'), 0o775, 20) });

      expect(found.file).toBeNull();
      expect(found.stopped).toContain('can be written by its group');
    });

    it('does not walk when the mode of the working directory cannot be read', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, fileMode: async () => null });

      expect(found.stopped).toBe(`the folders above were not searched: the mode of ${t.sub} cannot be read`);
    });
  });

  describe('a config file that is a link (S10)', () => {
    const isolated = process.platform === 'win32';

    it.skipIf(isolated)('takes a link whose target is in the same folder and is the user\'s', async () => {
      const t = await tree();
      await plainFile(join(t.root, 'real.yaml'));
      await symlink(join(t.root, 'real.yaml'), join(t.root, 'smokejumper.config.yaml'));

      expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'smokejumper.config.yaml'));
    });

    it.skipIf(isolated)('takes a link whose target is in a folder below the one that holds the link', async () => {
      const t = await tree();
      await mkdir(join(t.root, 'tools'));
      await plainFile(join(t.root, 'tools', 'config.yaml'));
      await symlink(join(t.root, 'tools', 'config.yaml'), join(t.root, 'smokejumper.config.yaml'));

      expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'smokejumper.config.yaml'));
    });

    it.skipIf(isolated)('refuses a link to a file outside the folder that holds it, and says where it leads', async () => {
      const t = await tree();
      const target = join(t.base, 'elsewhere.yaml');
      await plainFile(target);
      const link = join(t.root, 'smokejumper.config.yaml');
      await symlink(target, link);

      const found = await findConfig(t.sub, mine);

      expect(found).toEqual({ file: null, found: null, lookedUpTo: t.root, stopped: `${link} was not loaded: it is a link to ${target}, which is not under ${t.root}` });
    });

    it.skipIf(isolated)('refuses a link whose target another user owns', async () => {
      const t = await tree();
      const target = join(t.root, 'real.yaml');
      await plainFile(target);
      const link = join(t.root, 'smokejumper.config.yaml');
      await symlink(target, link);

      const found = await findConfig(t.sub, { ...mine, fileOwner: async (p) => (p === target ? OTHER : ME) });

      expect(found.file).toBeNull();
      expect(found.stopped).toBe(`${link} was not loaded: its target ${target} is owned by another user`);
    });

    it.skipIf(isolated)('still loads a link in the working directory itself, as before', async () => {
      const t = await tree();
      const target = join(t.base, 'elsewhere.yaml');
      await writeFile(target, CONFIG);
      await symlink(target, join(t.sub, 'smokejumper.config.yaml'));

      expect((await findConfig(t.sub, mine)).file).toBe(join(t.sub, 'smokejumper.config.yaml'));
    });
  });

  describe('the mode of the config file, and of the folders of a link\'s target (F12)', () => {
    const isolated = process.platform === 'win32';
    const configIn = (t: Tree): string => join(t.root, 'smokejumper.config.yaml');
    /** `where` reads as mode `mode` and group `gid`; every other path as 0755 or 0644 of the user's own group. */
    const modeOf = (where: string, mode: number, gid: number) => async (path: string) => ({ mode: path === where ? mode : 0o755, gid: path === where ? gid : ME });

    it.skipIf(isolated)('refuses a config file that everyone can write to, in folders that others cannot write to, and says so', async () => {
      const t = await tree();
      await put(t.root);
      await chmod(configIn(t), 0o666);

      const found = await findConfig(t.sub, mine);

      expect(found).toEqual({ file: null, found: null, lookedUpTo: t.root, stopped: `${configIn(t)} was not loaded: it can be written by everyone` });
    });

    it.skipIf(isolated).each([0o644, 0o600, 0o755])('takes a config file of mode %o (control)', async (mode) => {
      const t = await tree();
      await put(t.root);
      await chmod(configIn(t), mode);

      expect((await findConfig(t.sub, mine)).file).toBe(configIn(t));
    });

    it('refuses a config file that a group can write to when the group is not the user\'s own', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, gid: ME, fileMode: modeOf(configIn(t), 0o664, 20) });

      expect(found.file).toBeNull();
      expect(found.stopped).toBe(`${configIn(t)} was not loaded: it can be written by its group, which is not your own`);
    });

    it('takes a config file of mode 0664 in the private group of the user (umask 002)', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, gid: ME, fileMode: modeOf(configIn(t), 0o664, ME) });

      expect(found.file).toBe(configIn(t));
    });

    it('refuses a config file whose mode cannot be read', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, fileMode: async (p) => (p === configIn(t) ? null : { mode: 0o755, gid: ME }) });

      expect(found.stopped).toBe(`${configIn(t)} was not loaded: the mode of ${configIn(t)} cannot be read`);
    });

    it('does not read the working directory\'s own config by this rule (it loads as before)', async () => {
      const t = await tree();
      await put(t.sub);

      const found = await findConfig(t.sub, { ...mine, fileMode: modeOf(join(t.sub, 'smokejumper.config.yaml'), 0o666, 20) });

      expect(found.file).toBe(join(t.sub, 'smokejumper.config.yaml'));
    });

    it.skipIf(isolated)('refuses a link whose target folder everyone can write to, and names that folder', async () => {
      const t = await tree();
      const pub = join(t.root, 'pub');
      await mkdir(pub);
      await plainFile(join(pub, 'c.yaml'));
      await chmod(pub, 0o777);
      await symlink(join(pub, 'c.yaml'), configIn(t));

      const found = await findConfig(t.sub, mine);

      expect(found).toEqual({ file: null, found: null, lookedUpTo: t.root, stopped: `${configIn(t)} was not loaded: ${pub} can be written by everyone` });
    });

    it.skipIf(isolated)('refuses a link when a folder between the config folder and the target can be written by everyone', async () => {
      const t = await tree();
      const outer = join(t.root, 'a');
      const inner = join(outer, 'b');
      await mkdir(inner, { recursive: true });
      await plainFile(join(inner, 'c.yaml'));
      await chmod(outer, 0o777);
      await chmod(inner, 0o755);
      await symlink(join(inner, 'c.yaml'), configIn(t));

      const found = await findConfig(t.sub, mine);

      expect(found.file).toBeNull();
      expect(found.stopped).toBe(`${configIn(t)} was not loaded: ${outer} can be written by everyone`);
    });

    it.skipIf(isolated)('refuses a link whose target file everyone can write to', async () => {
      const t = await tree();
      const target = join(t.root, 'real.yaml');
      await plainFile(target);
      await chmod(target, 0o666);
      await symlink(target, configIn(t));

      const found = await findConfig(t.sub, mine);

      expect(found.stopped).toBe(`${configIn(t)} was not loaded: it can be written by everyone`);
    });

    it.skipIf(isolated)('takes a link into a folder of the user that others cannot write to (control)', async () => {
      const t = await tree();
      const tools = join(t.root, 'tools');
      await mkdir(tools);
      await chmod(tools, 0o755);
      await plainFile(join(tools, 'c.yaml'));
      await symlink(join(tools, 'c.yaml'), configIn(t));

      expect((await findConfig(t.sub, mine)).file).toBe(configIn(t));
    });
  });

  describe('GIT_CEILING_DIRECTORIES', () => {
    it('does not go up into a folder it names, and says so', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, env: { GIT_CEILING_DIRECTORIES: t.root } });

      expect(found).toEqual({ file: null, found: null, lookedUpTo: null, stopped: `the folders above were not searched: GIT_CEILING_DIRECTORIES names ${t.root}` });
    });

    it('goes up to the folder under the one it names (control)', async () => {
      const t = await tree();
      await put(join(t.root, 'apps'));
      await put(t.root);

      // the ceiling is the project root: the search stops before it, and `apps` has no .git, so nothing is found above
      const ceiling = await findConfig(t.sub, { ...mine, env: { GIT_CEILING_DIRECTORIES: t.root } });
      const above = await findConfig(t.sub, { ...mine, env: { GIT_CEILING_DIRECTORIES: t.base } });

      expect(ceiling.file).toBeNull();
      expect(above.file).toBe(join(t.root, 'apps', 'smokejumper.config.yaml'));
    });

    it('lets a ceiling above the project stand, and reads a list with other entries, empty ones and relative ones', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, env: { GIT_CEILING_DIRECTORIES: `relative/path::/nowhere/at/all:${t.base}` } });

      expect(found.file).toBe(join(t.root, 'smokejumper.config.yaml'));
    });

    it('takes an entry that is a link to the folder as that folder', async () => {
      const t = await tree();
      await put(t.root);
      const link = join(t.base, 'proj-link');
      await symlink(t.root, link);

      const found = await findConfig(t.sub, { ...mine, env: { GIT_CEILING_DIRECTORIES: link } });

      expect(found.file).toBeNull();
      expect(found.stopped).toContain('GIT_CEILING_DIRECTORIES');
    });

    it('still loads the config of a working directory that the list names', async () => {
      const t = await tree();
      await put(t.sub);

      expect((await findConfig(t.sub, { ...mine, env: { GIT_CEILING_DIRECTORIES: t.sub } })).file).toBe(join(t.sub, 'smokejumper.config.yaml'));
    });
  });

  describe('where the owner cannot be told', () => {
    it('does not walk on Windows, and says so', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, platform: 'win32' });

      expect(found).toEqual({ file: null, found: null, lookedUpTo: null, stopped: 'the folders above are not searched on Windows' });
    });

    it('does not walk when the user id is unknown, and says so', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { platform: 'linux', uid: undefined, env: {}, fileOwner: async () => ME });

      expect(found.file).toBeNull();
      expect(found.stopped).toBe('the folders above are not searched: the user id of this process is not known');
    });
  });

  it.each([
    ['Windows', (): ConfigSeams => ({ ...mine, platform: 'win32' })],
    ['an unknown user id', (): ConfigSeams => ({ ...mine, uid: undefined })],
    ['a root of another user', (t: Tree): ConfigSeams => ownedByOther(t.root)],
    ['a ceiling at the folder above the root', (t: Tree): ConfigSeams => ({ ...mine, env: { GIT_CEILING_DIRECTORIES: join(t.root, '..') } })],
  ])('says nothing of a stop at %s in the folder that holds .git itself: there is no folder above to search, and a new project needs init', async (_label, seamsOf) => {
    const t = await tree();

    expect(await findConfig(t.root, seamsOf(t))).toEqual({ file: null, found: null, lookedUpTo: null });
  });

  it.each([
    ['a folder of another user', (t: Tree): ConfigSeams => ownedByOther(join(t.root, 'apps'))],
    ['a ceiling', (t: Tree): ConfigSeams => ({ ...mine, env: { GIT_CEILING_DIRECTORIES: join(t.root, 'apps') } })],
    ['Windows', (): ConfigSeams => ({ ...mine, platform: 'win32' })],
    ['an unknown user id', (): ConfigSeams => ({ ...mine, uid: undefined })],
  ])('says nothing of a stop at %s when no repository is above, because nothing was lost (control: it says it with a repository and a config)', async (_label, seamsOf) => {
    const without = await tree('none');
    await put(without.root);
    const within = await tree();
    await put(within.root);

    const quiet = await findConfig(without.sub, seamsOf(without));
    const said = await findConfig(within.sub, seamsOf(within));

    expect(quiet).toEqual({ file: null, found: null, lookedUpTo: null });
    expect(said.stopped).toMatch(/not searched/);
  });

  // R12: a stop is reported only when a file with a config name really stands in a folder above, up to the one that holds .git
  describe('a stop where no config stands above (R12)', () => {
    const stops: Array<[string, (t: Tree) => ConfigSeams]> = [
      ['a folder of another user', (t) => ownedByOther(join(t.root, 'apps'))],
      ['a folder that everyone can write to', (t) => ({ ...mine, fileMode: async (path) => ({ mode: path === t.root ? 0o777 : 0o755, gid: ME }) })],
      ['a ceiling', (t) => ({ ...mine, env: { GIT_CEILING_DIRECTORIES: t.root } })],
      ['Windows', () => ({ ...mine, platform: 'win32' })],
      ['an unknown user id', () => ({ ...mine, uid: undefined })],
      ['a working directory of another user', (t) => ownedByOther(t.sub)],
    ];

    it.each(stops)('says nothing of a stop at %s when the folders above hold no config', async (_label, seamsOf) => {
      const t = await tree();

      expect(await findConfig(t.sub, seamsOf(t))).toEqual({ file: null, found: null, lookedUpTo: null });
    });

    it.each(stops)('says the stop at %s when the folder that holds .git has a config', async (_label, seamsOf) => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, seamsOf(t));

      expect(found.file).toBeNull();
      expect(found.stopped).toMatch(/not searched/);
    });

    it('says it for a config in a folder between the working directory and the one that holds .git', async () => {
      const t = await tree();
      await put(join(t.root, 'apps'), 'smokejumper.config.yml');

      expect((await findConfig(t.sub, ownedByOther(t.root))).stopped).toMatch(/not searched/);
    });

    it('does not count a folder with the name of a config, nor a config above the folder that holds .git', async () => {
      const t = await tree();
      await mkdir(join(t.root, 'smokejumper.config.yaml'));
      await put(t.base);

      expect(await findConfig(t.sub, ownedByOther(join(t.root, 'apps')))).toEqual({ file: null, found: null, lookedUpTo: null });
    });
  });

  describe('a name that is a folder, or a link to nothing', () => {
    const links = process.platform === 'win32';

    it.skipIf(links).each(['smokejumper.config.yaml', 'smokejumper.config.ts'])('takes a link to nothing named %s for the config of its folder, which cannot be read', async (name) => {
      const t = await tree();
      await symlink(join(t.sub, 'gone'), join(t.sub, name));
      await put(t.root);

      expect((await findConfig(t.sub, mine)).file).toBe(join(t.sub, name));
      await expect(loadConfig(t.sub, undefined, mine)).rejects.toThrow(name);
    });

    it.skipIf(links)('does not go past a link to nothing above the working directory', async () => {
      const t = await tree();
      await put(t.root);
      const link = join(t.root, 'apps', 'smokejumper.config.yaml');
      await symlink(join(t.root, 'apps', 'gone'), link);

      const found = await findConfig(t.sub, { platform: 'linux', uid: process.getuid?.(), env: {} });

      expect([found.file, found.stopped]).toEqual([null, `${link} was not loaded: it is a link to nothing`]);
    });

    // something does stand behind this one, as far as anyone can tell, so "a link to nothing" would mislead
    it.skipIf(links)('says that a link loop above the working directory cannot be read, with the reason of the system', async () => {
      const t = await tree();
      const link = join(t.root, 'apps', 'smokejumper.config.yaml');
      await symlink(link, link);

      const found = await findConfig(t.sub, { platform: 'linux', uid: process.getuid?.(), env: {} });

      expect([found.file, found.stopped]).toEqual([null, `${link} was not loaded: it cannot be read (ELOOP)`]);
    });

    it.each(['smokejumper.config.yaml', 'smokejumper.config.ts'])('takes a folder named %s for no config, which hides no other name', async (name) => {
      const t = await tree();
      await mkdir(join(t.sub, name));
      await put(t.sub, 'smokejumper.config.yml');

      expect((await findConfig(t.sub, mine)).file).toBe(join(t.sub, 'smokejumper.config.yml'));
    });

    it('goes on above a working directory that holds only a folder of the name', async () => {
      const t = await tree();
      await mkdir(join(t.sub, 'smokejumper.config.yaml'));
      await put(t.root);

      expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'smokejumper.config.yaml'));
    });
  });

  it('finds nothing, and walks nowhere, from a folder that does not exist', async () => {
    const t = await tree();

    const found = await findConfig(join(t.sub, 'gone'), mine);

    expect(found).toEqual({ file: null, found: null, lookedUpTo: null });
  });
});

describe('findGitRoot', () => {
  it('returns the nearest folder at or above the start that holds a .git folder or file', async () => {
    const t = await tree('file');
    await mkdir(join(t.sub, '.git'));

    expect(await findGitRoot(t.sub)).toEqual({ root: t.sub });
    expect(await findGitRoot(join(t.root, 'apps'))).toEqual({ root: t.root });
  });

  it('stops where the guard says, and reports its reason', async () => {
    const t = await tree();

    expect(await findGitRoot(t.sub, async (parent) => (parent === t.root ? 'no entry' : null))).toEqual({ root: null, stopped: 'no entry' });
  });
});

describe('loadConfig', () => {
  it('loads the config of the project from a folder below it', async () => {
    const t = await tree();
    await put(t.root);

    const config = await loadConfig(t.sub, undefined, mine);

    expect(config).toMatchObject({ baseURL: 'http://127.0.0.1:1', file: join(t.root, 'smokejumper.config.yaml'), root: t.root });
  });

  it('never walks with an explicit file: a name that is not in the working directory is an error, whatever lies above', async () => {
    const t = await tree();
    await put(t.root);

    await expect(loadConfig(t.sub, 'smokejumper.config.yaml', mine)).rejects.toThrow(`config file not found: ${join(t.sub, 'smokejumper.config.yaml')}`);
  });

  // "not found" sends the person to look for a file that stands there, and `init` had just said that it exists
  it.each<[string, string, (file: string) => Promise<unknown>]>([
    ['a link to nothing', 'ENOENT', (file) => symlink('nothing-stands-here', file)],
    ['a folder', 'a folder', (file) => mkdir(file)],
  ])('reads an explicit file that is %s, and says why it cannot', async (_what, why, make) => {
    const t = await tree('none');
    await make(join(t.sub, 'smokejumper.config.yaml'));

    await expect(loadConfig(t.sub, 'smokejumper.config.yaml', mine)).rejects.toThrow(new RegExp(`^could not load .*smokejumper\\.config\\.yaml: .*${why}`));
  });

  it('is null with no config, as before', async () => {
    const t = await tree('none');

    expect(await loadConfig(t.sub, undefined, mine)).toBeNull();
  });
});

// A config of 0.3 is a code file. It is found, so that its settings are not lost unseen, and it is never read or run.
describe('a leftover code config (D428)', () => {
  const LEFTOVERS = ['smokejumper.config.ts', 'smokejumper.config.mts', 'smokejumper.config.mjs', 'smokejumper.config.js'];
  const says = (file: string): string => `${file}: configs are YAML since 0.4.0; run \`smokejumper init\` and copy your settings into the new file`;

  it('has two names a config can have: the YAML ones', () => {
    expect(CONFIG_NAMES).toEqual(['smokejumper.config.yaml', 'smokejumper.config.yml']);
  });

  it.each(LEFTOVERS)('finds %s in the working directory and above it, and loading it is the error', async (name) => {
    const here = await tree();
    await put(here.sub, name);
    const above = await tree();
    await put(above.root, name);

    expect(await findConfig(here.sub, mine)).toEqual({ file: join(here.sub, name), found: 'cwd', lookedUpTo: null });
    expect(await findConfig(above.sub, mine)).toEqual({ file: join(above.root, name), found: 'above', lookedUpTo: above.root });
    await expect(loadConfig(here.sub, undefined, mine)).rejects.toThrow(new LeftoverConfigError(says(join(here.sub, name))));
    await expect(loadConfig(above.sub, undefined, mine)).rejects.toThrow(says(join(above.root, name)));
  });

  it('is ignored beside a YAML config, in the working directory and above it', async () => {
    const t = await tree();
    await put(t.root, 'smokejumper.config.ts', 'not read');
    await put(t.root, 'smokejumper.config.yaml');

    const config = await loadConfig(t.sub, undefined, mine);

    expect(config?.file).toBe(join(t.root, 'smokejumper.config.yaml'));
  });

  it('in the working directory counts before a YAML config above, as any config of that folder does', async () => {
    const t = await tree();
    await put(t.root, 'smokejumper.config.yaml');
    await put(t.sub, 'smokejumper.config.ts');

    await expect(loadConfig(t.sub, undefined, mine)).rejects.toThrow(says(join(t.sub, 'smokejumper.config.ts')));
  });

  it('above the working directory stops the walk: a YAML config higher up is not taken instead', async () => {
    const t = await tree();
    await put(t.root, 'smokejumper.config.yaml');
    await put(join(t.root, 'apps'), 'smokejumper.config.mjs');

    await expect(loadConfig(t.sub, undefined, mine)).rejects.toThrow(says(join(t.root, 'apps', 'smokejumper.config.mjs')));
  });

  it('of another user is refused by the ownership rule first: not found, no error of its own', async () => {
    const t = await tree();
    const file = join(t.root, 'smokejumper.config.ts');
    await put(t.root, 'smokejumper.config.ts');

    const seams = { ...mine, fileOwner: async (p: string) => (p === file ? OTHER : ME) };

    expect((await findConfig(t.sub, seams)).stopped).toBe(`${file} was not loaded: it is owned by another user`);
    expect(await loadConfig(t.sub, undefined, seams)).toBeNull();
  });

  it('above a folder that a safety rule does not pass is the stop, not the leftover error', async () => {
    const t = await tree();
    await put(t.root, 'smokejumper.config.ts');

    const found = await findConfig(t.sub, ownedByOther(join(t.root, 'apps')));

    expect(found.file).toBeNull();
    expect(found.stopped).toBe(`the folders above were not searched: ${join(t.root, 'apps')} is owned by another user`);
  });
});
