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

/**
 * An address as a report keeps it: origin and path, with no user info, query or fragment (S12). A query may hold a bypass token
 * under a name no rule knows. An address with none of the three is returned as it was typed, and so is a text that is not an address.
 */
export function withoutQuery(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return text;
  }
  const http = url.protocol === 'http:' || url.protocol === 'https:';
  if (!http) return /[?#]/.test(text) ? (text.split(/[?#]/)[0] as string) : text;
  if (url.search === '' && url.hash === '' && url.username === '' && url.password === '') return text;
  return `${url.origin}${url.pathname}`;
}

/**
 * The address of the run as the report stores it: `withoutQuery`, with `scrub` (the known secrets) applied to the path only. The
 * origin of an http(s) address is never changed: a host that held a secret would point nowhere (R4). Text that is not an http(s)
 * address is scrubbed whole.
 */
export function storedAddress(text: string, scrub: (text: string) => string): string {
  const clean = withoutQuery(text);
  // a backslash ends the host as a slash does: the text may be typed `https://h.test\path`
  const origin = /^https?:\/\/[^/\\]*/i.exec(clean)?.[0];
  return origin === undefined ? scrub(clean) : `${origin}${scrub(clean.slice(origin.length))}`;
}

/**
 * The one normal form in which two addresses of a site are compared (F17): scheme and host in lower case, the default port dropped,
 * no user info, query or fragment, and no final slash. A run that kept its query and one that dropped it, `HTTPS://X.test` and
 * `https://x.test:443/`, `/app` and `/app/` are one site. The path keeps its case. Text that is not an http(s) address is compared as
 * `withoutQuery` gives it.
 */
export function siteKey(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return withoutQuery(text);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return withoutQuery(text);
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}
