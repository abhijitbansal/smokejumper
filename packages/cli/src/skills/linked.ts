import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The folders of a project that `skills install` and `skills status` write into or read from. A cloned repository can
 * commit any of them as a link to a folder outside the project, so under a project root none is read, written or
 * deleted through (S1 of the 0.4.0 security review). In the home directory a link is the user's own choice and is followed.
 */
export const PROJECT_LINK_FOLDERS: readonly string[] = ['.claude', '.claude/agents', '.claude/commands', '.claude/skills', '.agents', '.agents/skills'];

/** Which of `PROJECT_LINK_FOLDERS` under `root` are links (or cannot be told apart from one: any error but "missing"). */
export async function linkedFolders(root: string): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  for (const folder of PROJECT_LINK_FOLDERS) {
    try {
      if ((await lstat(join(root, folder))).isSymbolicLink()) found.add(folder);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
  }
  return found;
}

/** The outermost linked folder that `path` (relative to the root, `/` separators) is, or lies under; null when none. */
export function linkAbove(linked: ReadonlySet<string> | undefined, path: string): string | null {
  if (linked === undefined) return null;
  return PROJECT_LINK_FOLDERS.find((folder) => linked.has(folder) && (path === folder || path.startsWith(`${folder}/`))) ?? null;
}
