import { createHash } from 'node:crypto';
import { specFileName } from '@smokejumper/spec';
import { isHashPage } from './hash-page';

export function routeSlug(route: string): string {
  return specFileName(route, new Set()).replace(/\.md$/, '');
}

const shortHash = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 6);

export function pageKey(route: string, url: string, width: number): string {
  let slug = route;
  let suffix = '';
  try {
    const parsed = new URL(url);
    if (parsed.search) suffix = `-q${shortHash(parsed.search)}`;
    // a hash page has files of its own for each address (D452); the slug reads the path inside the hash, not the root
    if (isHashPage(parsed)) {
      slug = route.replace(/#!?/, '');
      suffix = `${suffix}-h${shortHash(parsed.hash)}`;
    }
  } catch {
    suffix = '';
  }
  return `${routeSlug(slug)}${suffix}@${width}`;
}
