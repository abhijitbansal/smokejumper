import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

/** What `readPlainFile` found: no entry, an entry it refuses to read, or the text. */
export type PlainFile = { kind: 'missing' } | { kind: 'refused' } | { kind: 'text'; text: string };

/**
 * The text of a small file that a project or a downloaded folder may hold, read as the run reader reads a file (D270):
 * a regular file only, never a link (a link to `/dev/zero` or a pipe is refused, not opened), and never over `maxBytes`.
 * The open uses `O_NOFOLLOW` and `O_NONBLOCK` and checks the descriptor again, so a name swapped for a link or a pipe
 * after the `lstat` is not followed or waited for. Any entry that is not there is `missing`; a failure to read is `refused`.
 */
export async function readPlainFile(path: string, maxBytes: number): Promise<PlainFile> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : { kind: 'refused' };
  }
  if (!info.isFile() || info.size > maxBytes) return { kind: 'refused' };
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size > maxBytes) return { kind: 'refused' };
    return { kind: 'text', text: (await handle.readFile({ encoding: 'utf8' })).slice(0, maxBytes) };
  } catch {
    return { kind: 'refused' };
  } finally {
    await handle?.close();
  }
}
