import { createHash } from 'node:crypto';
import { specFileName } from '@smokejumper/spec';

export function routeSlug(route: string): string {
  return specFileName(route, new Set()).replace(/\.md$/, '');
}

export function pageKey(route: string, url: string, width: number): string {
  let query = '';
  try {
    const search = new URL(url).search;
    if (search) query = `-q${createHash('sha1').update(search).digest('hex').slice(0, 6)}`;
  } catch {
    query = '';
  }
  return `${routeSlug(route)}${query}@${width}`;
}
