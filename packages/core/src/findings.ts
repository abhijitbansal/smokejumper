import { createHash } from 'node:crypto';
import type { FindingSource, Severity } from './types';

const HASH_SEGMENT = /(?<=\/)(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8,})(?=[/?#\s"')]|$)/gi;
const HASH_IN_FILENAME = /([-.])[0-9a-f]{8,}(?=\.[A-Za-z0-9]+(?:[?#\s"')]|$))/gi;
const CSS_MODULE_HASH = /__(?=[A-Za-z0-9_-]{5}(?![A-Za-z0-9_-]))(?=[A-Za-z_-]*[0-9A-Z])[A-Za-z0-9_-]{5}/g;
const TURBOPACK_MODULE_HASH = /-module__(?=[A-Za-z0-9]{6}__[A-Za-z])(?=[a-z]*[0-9A-Z])[A-Za-z0-9]{6}__/g;

// The name holds no `?` except at its end, so a run of `?` with no `=` is not scanned again from every `?` of it
const QUERY_VALUE = /([?&][^=&?\s#"']+\?*)=[^&\s#"']*/g;

function normalizeOnce(target: string): string {
  return target
    .replace(/https?:\/\/[^/\s"')]+/g, '')
    .replace(QUERY_VALUE, '$1=*')
    .replace(HASH_SEGMENT, ':hash')
    .replace(HASH_IN_FILENAME, '$1:hash')
    .replace(TURBOPACK_MODULE_HASH, '-module__')
    .replace(CSS_MODULE_HASH, '');
}

/** The most characters of a target that is read more than once; the rest only tells targets apart. */
const MAX_TARGET_CHARS = 4_000;
const HASH_CHARS = 16;

/** Every rule only shortens the text, so repeating until nothing changes ends, and makes the result idempotent. */
function settled(target: string): string {
  let current = target;
  for (;;) {
    const next = normalizeOnce(current);
    if (next === current) return current;
    current = next;
  }
}

/**
 * One pass over the whole target, so a long query value that changes between runs is gone before anything is cut. A
 * page chooses the length, and repeating the rules costs the length for every level of a nested input, so only the first
 * part is repeated over and what is past it is hashed. The result is linear in the target, and at most
 * `MAX_TARGET_CHARS` long, so normalising it again changes nothing.
 */
export function normalizeTarget(target: string): string {
  const once = normalizeOnce(target);
  if (once.length <= MAX_TARGET_CHARS) return settled(once);
  // the space ends every rule, so none reads across into the hash
  const head = MAX_TARGET_CHARS - HASH_CHARS - 2;
  const mark = createHash('sha256').update(once.slice(head)).digest('hex').slice(0, HASH_CHARS);
  return `${settled(once.slice(0, head))} ~${mark}`;
}

/** The lower, the more severe. */
export const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/** The most distinct texts of one target that a check hands on; a finding past it says that it holds more (`details.moreTexts`). */
export const MAX_FOLDED_TEXTS = 50;

export function normalizeMessage(text: string): string {
  return text.replace(/\d+/g, 'N').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * What of a target names the defect. A `security` target is built for that (a rule, then a host, a name or a kind), and
 * the rules that fold a build hash would fold two cookie names, or two hosts, into one.
 */
const identityOf = (source: FindingSource, target: string): string => (source === 'security' ? target : normalizeTarget(target));

export function fingerprint(source: FindingSource, route: string, target: string): string {
  return createHash('sha256')
    .update(`${source}\u0000${route}\u0000${identityOf(source, target)}`)
    .digest('hex');
}

/**
 * The identity of a defect that a page template repeats: the check, the normalised target and the rule,
 * without the route. Findings of one groupKey are one fix, shown as one row (Task 5.2). It never feeds a
 * fingerprint, so baselines are unaffected.
 */
export function groupKey(source: FindingSource, target: string, rule = ''): string {
  return createHash('sha256')
    .update(`${source}\u0000${identityOf(source, target)}\u0000${rule}`)
    .digest('hex');
}

/** The most compound selectors that say what a control is; the ones further out differ from page to page. */
const SHAPE_PARTS = 3;

const ATTRIBUTE = /\[\s*([^\]\s~|^$*=]+)\s*(?:([~|^$*]?=)\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]]*))?\s*\]/g;
/** A CSS identifier: its characters and escapes, of which a hex one ends with a space. */
const IDENT = String.raw`(?:\\[0-9a-fA-F]{1,6} ?|\\[^\n0-9a-fA-F]|[\w-]|[^\x00-\x7f])+`;
const ID = new RegExp(`#${IDENT}`, 'g');
const CLASS = new RegExp(`\\.(${IDENT})`, 'g');
const NTH = /:(nth-[a-z-]+)\([^)]*\)/g;
const COMBINATOR = /(\s*[>+~]\s*|\s+)/;

/** A class name without what a build or a list numbers: a part that mixes letters and digits and is long is a hash. */
const foldClass = (name: string): string =>
  name
    .split(/([-_])/)
    .map((part) => (part.length >= 5 && /\d/.test(part) && /[a-z]/i.test(part) ? '*' : part.replace(/\d+/g, '*')))
    .join('');

/** `selector` with ids, attribute values, positions and numbered classes folded to `*`, its last `SHAPE_PARTS` parts only. */
function selectorShape(selector: string): string {
  // attribute values first: they may hold spaces and combinators, which would split the selector in the wrong places
  const folded = selector
    .trim()
    .replace(ATTRIBUTE, (_all, name: string, operator?: string) => (operator === undefined ? `[${name}]` : `[${name}=*]`))
    .replace(ID, '#*')
    .replace(NTH, ':$1(*)')
    .replace(CLASS, (_all, name: string) => `.${foldClass(name)}`);
  // compounds at the even places, the combinators between them at the odd ones
  const parts = folded.split(COMBINATOR).slice(-(2 * SHAPE_PARTS - 1));
  return parts.map((part, i) => (i % 2 === 0 ? part : part.trim() === '' ? ' ' : ` ${part.trim()} `)).join('');
}

/**
 * The target part of an a11y finding's groupKey: what one fix repairs, not which element shows it (D433). A contrast fault
 * is its colour pair; any other is the shape of its selector. It never feeds a fingerprint.
 */
export function a11yShape(finding: { target: string; selector?: string; details?: Record<string, unknown> }): string {
  const contrast = finding.details?.['ruleId'] === 'color-contrast' ? (finding.details['contrast'] as { fg?: unknown; bg?: unknown } | undefined) : undefined;
  if (typeof contrast?.fg === 'string' && typeof contrast.bg === 'string') return `${contrast.fg} on ${contrast.bg}`;
  return selectorShape(finding.selector ?? finding.target);
}

/** The keys an `everywhere` entry may name a finding by: its groupKey, and the one an earlier version gave it. */
export function everywhereKeys(finding: { groupKey?: string; details?: Record<string, unknown> }): string[] {
  return [finding.groupKey, finding.details?.['oldGroupKey']].filter((key): key is string => typeof key === 'string');
}

export function findingId(fp: string): string {
  return fp.slice(0, 12);
}
