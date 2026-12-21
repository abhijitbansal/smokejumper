import { isAbsolute, relative, resolve, sep } from 'node:path';

/** What a report says of a path that is not inside the project. */
export const OUTSIDE_PROJECT = 'outside the project';

/** The origin of an http(s) address, or null for text that is not one. User info, path, query and fragment are never part of it. */
export function originOf(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** `path` relative to `root` with `/` for a separator, `.` for the folder itself, or `outside the project`. Nothing is read from disk. */
export function pathShown(path: unknown, root: string): string {
  if (typeof path !== 'string') return OUTSIDE_PROJECT;
  const rel = relative(root, resolve(root, path));
  if (rel === '') return '.';
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return OUTSIDE_PROJECT;
  return rel.split(sep).join('/');
}

/** How many entries a list holds, as a report says it: `1 entry`, `3 entries`. */
export function countShown(list: unknown): string {
  const n = Array.isArray(list) ? list.length : 0;
  return `${n} ${n === 1 ? 'entry' : 'entries'}`;
}
