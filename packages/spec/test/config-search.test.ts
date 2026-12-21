// Where a config is looked for, and the safety rules of looking above the working directory: a config is code, and the walk
// runs a file that the person did not point at. Each rule has a test and, where it can, the control that shows the walk works
// without it. Folders are real temp folders; who owns them is a seam, so a test can make a folder another user's.
import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, findConfig, findGitRoot, loadConfig, missingPackageHint, type ConfigSeams } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

const CONFIG = "export default { baseURL: 'http://127.0.0.1:1' };\n";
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
  if (gitIs === 'folder') await mkdir(join(root, '.git'));
  if (gitIs === 'file') await writeFile(join(root, '.git'), 'gitdir: /elsewhere/.git/worktrees/x\n');
  return { base, root, sub };
}

const put = (dir: string, name = 'smokejumper.config.mjs', text = CONFIG): Promise<void> => writeFile(join(dir, name), text);

describe('findConfig', () => {
  it('finds the config of the working directory as it always did, with no real path taken and no folder above read', async () => {
    const t = await tree();
    await put(t.sub);
    await put(t.root);

    const found = await findConfig(t.sub, mine);

    expect(found).toEqual({ file: join(t.sub, 'smokejumper.config.mjs'), found: 'cwd', lookedUpTo: null });
  });

  it('keeps the name of the working directory as given, so a path that goes through a link is not rewritten', async () => {
    const t = await tree();
    await put(t.sub);
    const link = join(t.base, 'link');
    await symlink(t.sub, link);

    expect((await findConfig(link, mine)).file).toBe(join(link, 'smokejumper.config.mjs'));
  });

  it('finds the config of the folder that holds .git, from a folder below it', async () => {
    const t = await tree();
    await put(t.root);

    expect(await findConfig(t.sub, mine)).toEqual({ file: join(t.root, 'smokejumper.config.mjs'), found: 'above', lookedUpTo: t.root });
  });

  it('takes the nearest config when two folders have one', async () => {
    const t = await tree();
    await put(t.root);
    await put(join(t.root, 'apps'), 'smokejumper.config.mts');

    expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'apps', 'smokejumper.config.mts'));
  });

  it('takes the names of one folder in the order of the lookup', async () => {
    const t = await tree();
    await put(t.root, 'smokejumper.config.mjs');
    await put(t.root, 'smokejumper.config.ts');

    expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'smokejumper.config.ts'));
  });

  it('stops at a .git that is a file, as a linked work tree has', async () => {
    const t = await tree('file');
    await put(t.root);

    expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'smokejumper.config.mjs'));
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
    expect((await findConfig(git.sub, mine)).file).toBe(join(git.root, 'smokejumper.config.mjs'));
  });

  it('starts from the real path of the folder, so a link into a project walks the project and not the folder that holds the link', async () => {
    const t = await tree();
    await put(t.root);
    const elsewhere = join(t.base, 'elsewhere');
    await mkdir(elsewhere);
    await put(elsewhere, 'smokejumper.config.mjs', "export default { baseURL: 'http://127.0.0.1:2' };\n");
    const link = join(elsewhere, 'web');
    await symlink(t.sub, link);

    const found = await findConfig(link, mine);

    expect(found.file).toBe(join(t.root, 'smokejumper.config.mjs'));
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

      expect((await findConfig(t.sub, mine)).file).toBe(join(t.root, 'smokejumper.config.mjs'));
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

      expect((await findConfig(t.sub, ownedByOther(t.sub))).file).toBe(join(t.sub, 'smokejumper.config.mjs'));
    });

    it('refuses a config file that another user owns, in a folder that the user owns, and says so', async () => {
      const t = await tree();
      const file = join(t.root, 'smokejumper.config.mjs');
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, fileOwner: async (p) => (p === file ? OTHER : ME) });

      expect(found).toEqual({ file: null, found: null, lookedUpTo: t.root, stopped: `${file} was not loaded: it is owned by another user` });
    });

    it('does not go on to a config higher up after refusing one', async () => {
      const t = await tree();
      const refused = join(t.root, 'apps', 'smokejumper.config.mjs');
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

      expect((await findConfig(t.sub, { env: {} })).file).toBe(join(t.root, 'smokejumper.config.mjs'));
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
      expect(above.file).toBe(join(t.root, 'apps', 'smokejumper.config.mjs'));
    });

    it('lets a ceiling above the project stand, and reads a list with other entries, empty ones and relative ones', async () => {
      const t = await tree();
      await put(t.root);

      const found = await findConfig(t.sub, { ...mine, env: { GIT_CEILING_DIRECTORIES: `relative/path::/nowhere/at/all:${t.base}` } });

      expect(found.file).toBe(join(t.root, 'smokejumper.config.mjs'));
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

      expect((await findConfig(t.sub, { ...mine, env: { GIT_CEILING_DIRECTORIES: t.sub } })).file).toBe(join(t.sub, 'smokejumper.config.mjs'));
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
    ['a folder of another user', (t: Tree): ConfigSeams => ownedByOther(join(t.root, 'apps'))],
    ['a ceiling', (t: Tree): ConfigSeams => ({ ...mine, env: { GIT_CEILING_DIRECTORIES: join(t.root, 'apps') } })],
    ['Windows', (): ConfigSeams => ({ ...mine, platform: 'win32' })],
    ['an unknown user id', (): ConfigSeams => ({ ...mine, uid: undefined })],
  ])('says nothing of a stop at %s when no repository is above, because nothing was lost (control: it says it with one)', async (_label, seamsOf) => {
    const without = await tree('none');
    const within = await tree();

    const quiet = await findConfig(without.sub, seamsOf(without));
    const said = await findConfig(within.sub, seamsOf(within));

    expect(quiet).toEqual({ file: null, found: null, lookedUpTo: null });
    expect(said.stopped).toMatch(/not searched/);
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

    expect(config).toMatchObject({ baseURL: 'http://127.0.0.1:1', file: join(t.root, 'smokejumper.config.mjs'), root: t.root });
  });

  it('never walks with an explicit file: a name that is not in the working directory is an error, whatever lies above', async () => {
    const t = await tree();
    await put(t.root);

    await expect(loadConfig(t.sub, 'smokejumper.config.mjs', mine)).rejects.toThrow(`config file not found: ${join(t.sub, 'smokejumper.config.mjs')}`);
  });

  it('is null with no config, as before', async () => {
    const t = await tree('none');

    expect(await loadConfig(t.sub, undefined, mine)).toBeNull();
  });
});

describe('missingPackageHint', () => {
  // the messages are what Node 24 prints for an import (read from a real run in the init template test)
  it.each([
    ["Cannot find package 'smokejumper' imported from /work/app/smokejumper.config.ts", true],
    ["Cannot find package 'smokejumper' imported from /work/app/smokejumper.config.mts", true],
    ["Cannot find module 'smokejumper'\nRequire stack:\n- /work/app/smokejumper.config.cjs", true],
    ["Cannot find package 'smokejumper-x' imported from /work/app/smokejumper.config.mjs", false],
    ["Cannot find package 'other' imported from /work/app/smokejumper.config.mjs", false],
    ["Cannot find module '/work/app/smokejumper' imported from /work/app/smokejumper.config.mjs", false],
    ["Cannot find module '/work/app/nope.js' imported from /work/app/smokejumper.config.mjs", false],
    ['boom', false],
  ])('for %j the answer is %s', (message, hinted) => {
    const hint = missingPackageHint(message);

    expect(hint !== null).toBe(hinted);
    if (hint !== null) {
      expect(hint).toContain('install smokejumper in this project');
      expect(hint).toContain("import type { SmokejumperConfig } from 'smokejumper'");
    }
  });

  it('is added to the error of a config that cannot find the package, and only then', async () => {
    const t = await tree('none');
    const failing = (message: string): string => `throw Object.assign(new Error(${JSON.stringify(message)}), { code: 'ERR_MODULE_NOT_FOUND' });\nexport default {};\n`;
    await put(t.sub, 'smokejumper.config.mjs', failing("Cannot find package 'smokejumper' imported from /x/smokejumper.config.ts"));
    await put(t.root, 'other.config.mjs', failing("Cannot find package 'left-pad' imported from /x/other.config.mjs"));

    const hinted = await loadConfig(t.sub, undefined, mine).catch((e: unknown) => e);
    const plain = await loadConfig(t.root, 'other.config.mjs', mine).catch((e: unknown) => e);

    expect(hinted).toBeInstanceOf(ConfigError);
    expect((hinted as Error).message).toBe(
      `could not load ${join(t.sub, 'smokejumper.config.mjs')}: Cannot find package 'smokejumper' imported from /x/smokejumper.config.ts. ${missingPackageHint("Cannot find package 'smokejumper' imported from /x")}`,
    );
    expect((plain as Error).message).toBe(`could not load ${join(t.root, 'other.config.mjs')}: Cannot find package 'left-pad' imported from /x/other.config.mjs`);
  });
});
