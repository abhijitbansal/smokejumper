/**
 * The files of a run that the live page may show (D413). The run folder may be a downloaded one (D270), and what is served here
 * shares its origin with the page that can write the ignore file: so only the folders and types below, nothing a browser would
 * run (no HTML, no SVG), no trace (it can hold a sign-in) and never through a link.
 */
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { isRunPath } from '@smokejumper/report';
import { MAX_RUN_FILE_BYTES } from '../commands/run-files';

const TEXT = 'text/plain; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';

/** The content type of each extension, by the folder of the run; the type is never taken from the file. */
const SERVED = new Map<string, ReadonlyMap<string, string>>([
  ['screenshots', new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg']])],
  ['requests', new Map([['json', JSON_TYPE]])],
  ['lighthouse', new Map([['json', JSON_TYPE]])],
  ['snapshots', new Map([['yml', TEXT]])],
  ['drafts', new Map([['md', TEXT]])],
  // an anomaly of `analyze` may cite `analysis/stats.json`, and the page links to it
  ['analysis', new Map([['json', JSON_TYPE]])],
]);

export interface ServedFile {
  type: string;
  bytes: Buffer;
}

/** The decoded segments of a path under the key; null for one that does not name a file plainly. */
function segmentsOf(parts: readonly string[]): string[] | null {
  const segments: string[] = [];
  for (const part of parts) {
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (segment === '' || segment === '.' || /[/\\\0]/.test(segment)) return null;
    segments.push(segment);
  }
  return isRunPath(segments.join('/')) ? segments : null;
}

/**
 * The bytes of a file that is where its name says, inside the run: a link anywhere on the way changes the real path. The file is
 * opened without following a link and checked on the open handle, so it cannot be swapped between the check and the read.
 */
async function readPlain(runDir: string, segments: readonly string[]): Promise<Buffer | null> {
  const expected = join(await realpath(runDir), ...segments);
  if ((await realpath(expected)) !== expected) return null;
  const handle = await open(expected, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    return info.isFile() && info.size <= MAX_RUN_FILE_BYTES ? await handle.readFile() : null;
  } finally {
    await handle.close();
  }
}

/** The file of the run that the path names, or null when it is not one that may be served. */
export async function servedFile(runDir: string, parts: readonly string[]): Promise<ServedFile | null> {
  const segments = segmentsOf(parts);
  if (segments === null || segments.length < 2) return null;
  const name = segments.at(-1) as string;
  const type = SERVED.get(segments[0] as string)?.get(name.slice(name.lastIndexOf('.') + 1));
  if (type === undefined || !name.includes('.')) return null;
  const bytes = await readPlain(runDir, segments).catch(() => null);
  return bytes === null ? null : { type, bytes };
}
