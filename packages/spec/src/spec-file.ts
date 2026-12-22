/**
 * One file of the specs folder, which a repository fills as it likes: a pipe is not waited on and nothing over the limit is
 * read into memory, also when the file grows after its size was looked at (D424). A link to an ordinary file is followed. A
 * folder is left to the read, which says so.
 */
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';

const MAX_SPEC_FILE_BYTES = 5 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;
const TOO_LARGE = 'is larger than 5 MiB, so it was not read';

export type SpecFileText = { text: string } | { refused: string };
export type SpecFileBytes = { bytes: Buffer } | { refused: string };

/** The bytes of `handle` from where it stands, `most` of them at the most. */
export async function readAtMost(handle: FileHandle, most: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  while (total < most) {
    const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, most - total));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
    if (bytesRead === 0) break;
    chunks.push(chunk.subarray(0, bytesRead));
    total += bytesRead;
  }
  return Buffer.concat(chunks, total);
}

export async function readSpecFileBytes(file: string): Promise<SpecFileBytes> {
  // O_NONBLOCK: opening a pipe for reading would else wait for a writer
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() && !info.isDirectory()) return { refused: 'is not a regular file, so it was not read' };
    if (info.size > MAX_SPEC_FILE_BYTES && info.isFile()) return { refused: TOO_LARGE };
    // one byte over the limit is enough to know that the file is over it
    const bytes = await readAtMost(handle, MAX_SPEC_FILE_BYTES + 1);
    return bytes.length > MAX_SPEC_FILE_BYTES ? { refused: TOO_LARGE } : { bytes };
  } finally {
    await handle.close();
  }
}

export async function readSpecFile(file: string): Promise<SpecFileText> {
  const read = await readSpecFileBytes(file);
  return 'refused' in read ? read : { text: read.bytes.toString('utf8') };
}
