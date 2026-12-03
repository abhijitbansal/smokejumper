import { createHash } from 'node:crypto';
import type { FindingSource } from './types';

const HASH_SEGMENT = /(?<=\/)(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8,})(?=[/?#\s"')]|$)/gi;
const HASH_IN_FILENAME = /([-.])[0-9a-f]{8,}(?=\.[A-Za-z0-9]+(?:[?#\s"')]|$))/gi;
const CSS_MODULE_HASH = /__(?=[A-Za-z0-9_-]{5}(?![A-Za-z0-9_-]))(?=[A-Za-z_-]*[0-9A-Z])[A-Za-z0-9_-]{5}/g;
const NTH = /(:nth-[a-z-]+\()(\d+)(\))/g;

export function normalizeTarget(target: string): string {
  const nth: string[] = [];
  return target
    .replace(/https?:\/\/[^/\s"')]+/g, '')
    .replace(/([?&][^=&\s#"']+)=[^&\s#"']*/g, '$1=*')
    .replace(HASH_SEGMENT, ':hash')
    .replace(HASH_IN_FILENAME, '$1:hash')
    .replace(CSS_MODULE_HASH, '')
    .replace(NTH, (_m, open: string, n: string, close: string) => {
      nth.push(n);
      return `${open}${String.fromCharCode(0xe000 + nth.length - 1)}${close}`;
    })
    .replace(/\d+/g, 'N')
    .replace(/[\ue000-\uf8ff]/g, (c) => nth[c.charCodeAt(0) - 0xe000] as string);
}

export function fingerprint(source: FindingSource, route: string, target: string): string {
  return createHash('sha256')
    .update(`${source}\u0000${route}\u0000${normalizeTarget(target)}`)
    .digest('hex');
}

export function findingId(fp: string): string {
  return fp.slice(0, 12);
}
