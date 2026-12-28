/** How `init` writes a file: only where nothing is, and never over what is there. */
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** A file init could not read or write; the message names it. */
export class InitFileError extends Error {}

export const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
export const reason = (e: unknown): string => errno(e) ?? (e as Error).message;

/** True when anything is at the path, a dangling symlink included. */
export async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (e) {
    if (errno(e) === 'ENOENT' || errno(e) === 'ENOTDIR') return false;
    throw e;
  }
}

/** Writes the file only when nothing is at its path. The exclusive flag means a race can never overwrite. */
export async function create(cwd: string, rel: string, content: string): Promise<boolean> {
  const file = join(cwd, rel);
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, { flag: 'wx' });
    return true;
  } catch (e) {
    if (errno(e) === 'EEXIST' && (await exists(file))) return false;
    throw new InitFileError(`cannot write ${rel}: ${reason(e)}`);
  }
}
