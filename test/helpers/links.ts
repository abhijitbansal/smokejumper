import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const LINK = /\[[^\]\n]*\]\(([^)\s]+)\)/g;

/** Relative Markdown links of `text` (read from `file`) whose target does not exist. */
export function brokenLinks(text: string, file: string): string[] {
  const broken: string[] = [];
  for (const match of text.matchAll(LINK)) {
    const target = match[1] as string;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
    const path = decodeURI(target.split('#')[0] as string);
    if (!existsSync(resolve(dirname(file), path))) broken.push(target);
  }
  return broken;
}
