/**
 * What `init` is about to read or write, checked before it does either: the folder may be someone else's, so a link could lead a
 * write outside it, and a pipe would be waited on for ever. A folder where a file belongs is left to the read or write that
 * meets it, which names it.
 */
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

async function whyRefused(path: string): Promise<string | null> {
  let info;
  try {
    info = await lstat(path);
  } catch {
    // not there, or not to be looked at: the read or write that follows says so
    return null;
  }
  if (info.isSymbolicLink()) return 'is a link';
  return info.isFile() || info.isDirectory() ? null : 'is not a regular file';
}

/** The error line for the first of `rels` (relative to `cwd`, a folder before what is in it) that `init` will not use, or null. */
export async function refusedTarget(cwd: string, rels: readonly string[]): Promise<string | null> {
  for (const rel of rels) {
    const why = await whyRefused(join(cwd, rel));
    if (why !== null) return `init does not use ${rel}: it ${why}, and init reads and writes real files only. Nothing was written.`;
  }
  return null;
}
