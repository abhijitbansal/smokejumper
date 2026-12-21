/**
 * The text of one file of the specs folder, which a repository fills as it likes: a pipe is not waited on and nothing over the
 * limit is read into memory. A link to an ordinary file is followed. A folder is left to the read, which says so.
 */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

const MAX_SPEC_FILE_BYTES = 5 * 1024 * 1024;

export type SpecFileText = { text: string } | { refused: string };

export async function readSpecFile(file: string): Promise<SpecFileText> {
  // O_NONBLOCK: opening a pipe for reading would else wait for a writer
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() && !info.isDirectory()) return { refused: 'is not a regular file, so it was not read' };
    if (info.size > MAX_SPEC_FILE_BYTES && info.isFile()) return { refused: 'is larger than 5 MiB, so it was not read' };
    return { text: await handle.readFile({ encoding: 'utf8' }) };
  } finally {
    await handle.close();
  }
}
