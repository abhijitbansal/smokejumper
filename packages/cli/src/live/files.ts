/**
 * The files of a run that the live page may show (D413). The run folder may be a downloaded one (D270), and what is served here
 * shares its origin with the page that can write the ignore file: so only the folders and types below, nothing a browser would
 * run (no HTML, no SVG), no trace (it can hold a sign-in) and never through a link.
 */
import { isRunPath } from '@smokejumper/report';
import { readRunBytes } from '../commands/run-files';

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

/** The file of the run that the path names, or null when it is not one that may be served. */
export async function servedFile(runDir: string, parts: readonly string[]): Promise<ServedFile | null> {
  const segments = segmentsOf(parts);
  if (segments === null || segments.length < 2) return null;
  const name = segments.at(-1) as string;
  const type = SERVED.get(segments[0] as string)?.get(name.slice(name.lastIndexOf('.') + 1));
  if (type === undefined || !name.includes('.')) return null;
  // the shared reader: no link on the way, opened without following one, checked on the handle, never read past its size
  const bytes = await readRunBytes(runDir, segments.join('/')).catch(() => null);
  return bytes === null ? null : { type, bytes };
}
