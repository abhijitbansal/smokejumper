import { createHash } from 'node:crypto';
import { specFileName } from '@smokejumper/spec';
import { maskPathKeepingWords } from './destructive-paths';
import { isHashPage } from './hash-page';
import { redactForIdentity, redactText } from './redact';

export function routeSlug(route: string): string {
  return specFileName(route, new Set()).replace(/\.md$/, '');
}

const shortHash = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 6);

/** A longer slug is cut: with what a run adds to it, a file name must stay within the 255 bytes a file system takes. */
const MAX_SLUG = 100;
const CUT_SLUG = 80;

/**
 * The slug of a route as its files are named: from `shown`, the route with what reads as a token masked, so that no file
 * name holds it. A slug that is cut gets a hash of the whole route, which keeps two such routes apart.
 */
function fileSlug(route: string, shown: string): string {
  const slug = routeSlug(shown);
  if (slug.length > MAX_SLUG) return `${slug.slice(0, CUT_SLUG)}-${shortHash(route)}`;
  // a path rule masked a part: the hash keeps two routes that differ only there apart
  return redactText(route) === redactForIdentity(route) ? slug : `${slug}-${shortHash(route)}`;
}

export function pageKey(route: string, url: string, width: number): string {
  let shown = maskPathKeepingWords(route);
  let suffix = '';
  try {
    const parsed = new URL(url);
    if (parsed.search) suffix = `-q${shortHash(parsed.search)}`;
    // a hash page has files of its own for each address (D452); the slug reads the path inside the hash, not the root
    if (isHashPage(parsed)) {
      shown = shown.replace(/#!?/, '');
      suffix = `${suffix}-h${shortHash(parsed.hash)}`;
    }
  } catch {
    suffix = '';
  }
  return `${fileSlug(route, shown)}${suffix}@${width}`;
}
