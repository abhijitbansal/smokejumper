import { createHash } from 'node:crypto';
import type { FindingSource } from './types';

const HASH_SEGMENT = /(?<=\/)(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8,})(?=[/?#\s"')]|$)/gi;
const HASH_IN_FILENAME = /([-.])[0-9a-f]{8,}(?=\.[A-Za-z0-9]+(?:[?#\s"')]|$))/gi;
const CSS_MODULE_HASH = /__(?=[A-Za-z0-9_-]{5}(?![A-Za-z0-9_-]))(?=[A-Za-z_-]*[0-9A-Z])[A-Za-z0-9_-]{5}/g;
const TURBOPACK_MODULE_HASH = /-module__(?=[A-Za-z0-9]{6}__[A-Za-z])(?=[a-z]*[0-9A-Z])[A-Za-z0-9]{6}__/g;

function normalizeOnce(target: string): string {
  return target
    .replace(/https?:\/\/[^/\s"')]+/g, '')
    .replace(/([?&][^=&\s#"']+)=[^&\s#"']*/g, '$1=*')
    .replace(HASH_SEGMENT, ':hash')
    .replace(HASH_IN_FILENAME, '$1:hash')
    .replace(TURBOPACK_MODULE_HASH, '-module__')
    .replace(CSS_MODULE_HASH, '');
}

/** Every rule only shortens the text, so repeating until nothing changes ends, and makes the result idempotent. */
export function normalizeTarget(target: string): string {
  let current = target;
  for (;;) {
    const next = normalizeOnce(current);
    if (next === current) return current;
    current = next;
  }
}

export function normalizeMessage(text: string): string {
  return text.replace(/\d+/g, 'N').replace(/\s+/g, ' ').trim().slice(0, 200);
}

export function fingerprint(source: FindingSource, route: string, target: string): string {
  return createHash('sha256')
    .update(`${source}\u0000${route}\u0000${normalizeTarget(target)}`)
    .digest('hex');
}

/**
 * The identity of a defect that a page template repeats: the check, the normalised target and the rule,
 * without the route. Findings of one groupKey are one fix, shown as one row (Task 5.2). It never feeds a
 * fingerprint, so baselines are unaffected.
 */
export function groupKey(source: FindingSource, target: string, rule = ''): string {
  return createHash('sha256')
    .update(`${source}\u0000${normalizeTarget(target)}\u0000${rule}`)
    .digest('hex');
}

export function findingId(fp: string): string {
  return fp.slice(0, 12);
}
