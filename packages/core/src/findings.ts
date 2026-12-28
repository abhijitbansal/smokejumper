import { createHash } from 'node:crypto';
import { redactText } from './redact.ts';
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

export function fingerprint(source: FindingSource, route: string, target: string, colorScheme?: 'dark'): string {
  // a finding seen only in dark has a fingerprint of its own (D572); every other one is as it was
  const scheme = colorScheme === undefined ? '' : `\u0000${colorScheme}`;
  return createHash('sha256')
    .update(`${source}\u0000${route}\u0000${identityOf(source, target)}${scheme}`)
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

/**
 * The target part of the groupKey of a box that covers the page: one box is one fix on every route (D434). Its place among
 * the elements of its tag differs from route to route, so it is left out where a class or an id names the element.
 */
export const boxShape = (target: string): string => target.replace(/([.#](?:\\.|[\w-])+):nth-of-type\(\d+\)/g, '$1');

/** The tags that say nothing of which box an element is. */
const PLAIN_TAGS: ReadonlySet<string> = new Set(['div', 'span']);
/** A selector that ends with a class or an id of the element it names, with or without its place. */
const ENDS_NAMED = /[.#](?:\\[0-9a-fA-F]{1,6} |\\.|[\w-]|[\u0080-\uffff])+(?::nth-of-type\(\d+\))?$/;

/**
 * The target part of the groupKey of a box that makes the page scroll sideways: boxes of one tag with the same edges at the
 * same width are one fix, whatever their classes and route (D457). A `div` or a `span` must have its classes or its id in
 * common too, at any place among its siblings. Null for any other finding, for one that does not say all four (the page as
 * a whole, or a report written before the left edge was kept) and for a `div` or `span` with no class and no id: the key of
 * each is that of its target.
 */
export function pageScrollShape(target: string, details: Record<string, unknown> | undefined): string | null {
  const { kind, tag, leftEdge, rightEdge, viewportWidth } = details ?? {};
  if (kind !== 'page-scroll' || typeof tag !== 'string' || typeof leftEdge !== 'number' || typeof rightEdge !== 'number' || typeof viewportWidth !== 'number') return null;
  const edges = `${leftEdge}..${rightEdge} at ${viewportWidth}`;
  if (!PLAIN_TAGS.has(tag)) return `page-scroll ${tag} ${edges}`;
  return ENDS_NAMED.test(target) ? `${boxShape(target)} ${edges}` : null;
}

/** What the console check puts behind the words of a message that does not fail the run. */
const LOWERED_NOTE = / \(not gating: [\s\S]*\)$/;
/** What can stand behind an address in a sentence: the end, a quote, a bracket, a space, or a mark before one of these. */
const ADDRESS_ENDS = /^(?:[.,:;!?]*(?:$|["'`’”»)\]}>\s]))/;

/**
 * The target part of the groupKey of a console message that names the address of the page it was written on: the same words
 * on another page are the same fault (D527). The browser writes such messages itself, as for a file asked for over http.
 * Null for a message that does not name its page, whose target already is one on every page.
 */
export function ownPageShape(finding: { target: string; message: string; url: string }): string | null {
  const [kind = ''] = finding.target.split(':', 1);
  const said = finding.message.slice(finding.message.indexOf(': ') + 2).replace(LOWERED_NOTE, '');
  const page = redactText(finding.url).replace(/#.*$/s, '');
  if (page === '') return null;
  const [before = '', ...parts] = said.split(page);
  // the start page is how every address of the site begins, so what follows must end the address
  const named = parts.reduce((text, part) => `${text}${ADDRESS_ENDS.test(part) ? '<this page>' : page}${part}`, before);
  return named === said ? null : `${kind}:${normalizeMessage(named)}`;
}

/** The most compound selectors that say what a control is; the ones further out differ from page to page. */
const SHAPE_PARTS = 3;
/** The longest selector that is read for its shape: a page chooses the length, and axe sets none. */
const MAX_SHAPE_SELECTOR_CHARS = 2_000;
/** The attributes whose value tells one element from another. */
const KEPT_ATTRIBUTES: ReadonlySet<string> = new Set(['name', 'type', 'src', 'alt', 'for', 'role', 'aria-label']);
const HEX_ESCAPE = /^\\[0-9a-fA-F]{1,6} ?/;
const COMBINATOR_CHAR = /[\s>+~]/;

/** The index after the character at `at`: an escape (a hex one ends with its space) and a quoted text are one. */
function afterToken(text: string, at: number): number {
  const first = text[at];
  if (first === '\\') return at + (HEX_ESCAPE.exec(text.slice(at, at + 8))?.[0].length ?? 2);
  if (first !== '"' && first !== "'") return at + 1;
  let end = at + 1;
  while (end < text.length && text[end] !== first) end += text[end] === '\\' ? 2 : 1;
  return end + 1;
}

/** `text` cut before each character that `starts` a piece, outside brackets, parentheses, quotes and escapes. One pass. */
function piecesOf(text: string, starts: (char: string, previous: string) => boolean): string[] {
  const pieces: string[] = [];
  let depth = 0;
  let start = 0;
  let previous = '';
  for (let at = 0; at < text.length; at = afterToken(text, at)) {
    const char = text[at] as string;
    if (depth === 0 && at > 0 && starts(char, previous)) {
      pieces.push(text.slice(start, at));
      start = at;
    }
    if (char === '[' || char === '(') depth += 1;
    else if ((char === ']' || char === ')') && depth > 0) depth -= 1;
    previous = char;
  }
  pieces.push(text.slice(start));
  return pieces;
}

/** A part of a name that a build made up: long, with letters between its numbers (`1a2b3c`, not `email2`), or long hex. */
const isHash = (part: string): boolean => (part.length >= 5 && (part.match(/\d+(?=[a-z])/gi)?.length ?? 0) >= 2) || /^(?=[a-f]*\d)[0-9a-f]{8,}$/i.test(part);

/** An id or a class name with only what differs between builds or rows folded: digit runs and hash-like parts. */
function foldName(name: string): string {
  // CSS writes a digit that starts a name as a hex escape: it is a digit all the same. Any other escape stays as it is
  return name
    .replace(/\\3(\d) ?/g, '$1')
    .split(/([-_]|\\[0-9a-fA-F]{1,6} ?|\\[\s\S])/)
    .map((part, i) => (i % 2 === 1 ? part : isHash(part) ? '*' : part.replace(/\d+/g, '*')))
    .join('');
}

interface Simple {
  text: string;
  /** it still says which element this is */
  identifies: boolean;
}

/** One simple selector of a compound, folded. An `href` is folded only where `foldHref` says that something else is left. */
function simpleShape(simple: string, foldHref: boolean): Simple {
  const sigil = simple[0];
  if (sigil === '#' || sigil === '.') {
    const name = foldName(simple.slice(1));
    return { text: `${sigil}${name}`, identifies: name.replace(/[*_-]/g, '') !== '' };
  }
  if (sigil === ':') return { text: simple.replace(/^(:nth-[a-z-]+)\([\s\S]*\)$/, '$1(*)'), identifies: false };
  if (sigil !== '[') return { text: simple, identifies: false };
  const inner = simple.slice(1, simple.endsWith(']') ? -1 : undefined).trim();
  const [, name = inner, operator] = /^([^\s~|^$*=]+)\s*([~|^$*]?=)?/.exec(inner) ?? [];
  if (operator === undefined) return { text: `[${name}]`, identifies: false };
  const attribute = name.toLowerCase();
  if (!KEPT_ATTRIBUTES.has(attribute) && (attribute !== 'href' || foldHref)) return { text: `[${name}=*]`, identifies: false };
  // without its `//`, so that `normalizeTarget` keeps the host: two sites are two links
  return { text: simple.replace(/(https?):\/\//gi, '$1:'), identifies: true };
}

/**
 * The last `SHAPE_PARTS` compounds of `selector`, with numbers, positions and the values that tell nothing folded to `*`; null
 * when nothing that tells one element from another would be left.
 */
function selectorShape(selector: string): string | null {
  // compounds at the even places, the combinators between them at the odd ones
  const parts = piecesOf(selector.trim(), (char, previous) => COMBINATOR_CHAR.test(char) !== COMBINATOR_CHAR.test(previous)).slice(-(2 * SHAPE_PARTS - 1));
  const compounds = parts.filter((_, i) => i % 2 === 0).map((compound) => piecesOf(compound, (char, previous) => '#.[:'.includes(char) && previous !== ':'));
  const classed = compounds.some((simples) => simples.some((simple) => simple.startsWith('.') && simpleShape(simple, true).identifies));
  const shaped = compounds.map((simples) => simples.map((simple) => ({ from: simple, ...simpleShape(simple, classed || compounds.length > 1) })));
  const all = shaped.flat();
  // a tag alone says which element only where a parent stands beside it
  const placed = compounds.length > 1 && compounds.some(([first = '']) => /^[a-z]/i.test(first));
  if (!placed && !all.some((simple) => simple.identifies) && all.some((simple) => simple.text !== simple.from)) return null;
  return parts.map((part, i) => (i % 2 === 0 ? (shaped[i / 2] as Simple[]).map((simple) => simple.text).join('') : part.trim() === '' ? ' ' : ` ${part.trim()} `)).join('');
}

/**
 * The target part of the groupKey of an a11y or a keyboard finding: what one fix repairs, not which element shows it (D433, D630). A contrast fault
 * is its colour pair; any other is the shape of its selector, and the whole target where the shape would tell nothing. It
 * never feeds a fingerprint.
 */
export function a11yShape(finding: { target: string; selector?: string; details?: Record<string, unknown> }): string {
  const contrast = finding.details?.['ruleId'] === 'color-contrast' ? (finding.details['contrast'] as { fg?: unknown; bg?: unknown } | undefined) : undefined;
  if (typeof contrast?.fg === 'string' && typeof contrast.bg === 'string') return `${contrast.fg} on ${contrast.bg}`;
  const selector = finding.selector ?? finding.target;
  return (selector.length > MAX_SHAPE_SELECTOR_CHARS ? null : selectorShape(selector)) ?? finding.target;
}

/** The keys an `everywhere` entry may name a finding by: its groupKey, and the one an earlier version gave it. */
export function everywhereKeys(finding: { groupKey?: string; details?: Record<string, unknown> }): string[] {
  return [finding.groupKey, finding.details?.['oldGroupKey']].filter((key): key is string => typeof key === 'string');
}

export function findingId(fp: string): string {
  return fp.slice(0, 12);
}
