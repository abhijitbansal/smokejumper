import { createHash } from 'node:crypto';
import { basename, dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type Document, isCollection, isMap, isNode, isPair, isScalar, parseDocument, type Node, type Pair, type YAMLMap, type YAMLSeq } from 'yaml';
import { SpecError } from './errors';
import { parseSpec } from './parse';
import { SPEC_KEY_ORDER, type Criticality, type Flow, type Spec, type SpecReviewed } from './schema';
import { parseSpecsYaml } from './yaml-specs';

/** The keys a refresh may set, and no others (D331): what the AI reads from the pages. Every other key is the user's or the tool's. */
export const REFRESH_KEYS = ['purpose', 'summary', 'flows', 'invariants', 'criticality', 'tags', 'reviewed'] as const;
export type RefreshKey = (typeof REFRESH_KEYS)[number];
export interface SpecRefreshPatch {
  purpose?: string;
  summary?: string;
  flows?: Flow[];
  invariants?: string[];
  criticality?: Criticality;
  tags?: string[];
  reviewed?: SpecReviewed;
}

/** Thrown when the result would not parse or would change anything outside the patch; the caller writes nothing. */
export class SpecRefreshError extends SpecError {
  constructor(message: string, info: { file: string; line?: number; path?: string }) {
    super(message, info);
    this.name = 'SpecRefreshError';
  }
}

const REFRESH_SET: ReadonlySet<string> = new Set(REFRESH_KEYS);
export const TO_STRING = { lineWidth: 0 } as const;
export const YAML_OPTIONS = { prettyErrors: false, uniqueKeys: true } as const;

const fail = (file: string, message: string): SpecRefreshError => new SpecRefreshError(message, { file });
const wasNotWritten = (message: string): string => `${message}; nothing was written`;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** JSON-clean copy: drops undefined keys. */
function plain(v: unknown): unknown {
  return v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as unknown);
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(v).sort()) if (v[key] !== undefined) out[key] = canonical(v[key]);
    return out;
  }
  return v;
}

/** sha256 (hex) of a canonical JSON (keys sorted) of the frontmatter and the body: the same for two files that parse alike. */
export function specFingerprint(spec: Pick<Spec, 'frontmatter' | 'body'>): string {
  return createHash('sha256').update(JSON.stringify(canonical({ frontmatter: spec.frontmatter, body: spec.body }))).digest('hex');
}

// ---- the patch -------------------------------------------------------------------------------------------------

/** The patch as plain JSON in `SPEC_KEY_ORDER`; throws for a key outside the refresh set (the allowlist, D331). */
function normalizePatch(patch: SpecRefreshPatch, file: string): Record<string, unknown> {
  if (!isPlainObject(patch)) throw fail(file, 'a refresh patch must be an object');
  for (const key of Object.keys(patch)) {
    if (!REFRESH_SET.has(key)) {
      throw fail(file, `refresh cannot set "${key}"; the keys it may set: ${REFRESH_KEYS.join(', ')}`);
    }
  }
  const clean = plain(patch) as Record<string, unknown>;
  const ordered: Record<string, unknown> = {};
  for (const key of SPEC_KEY_ORDER) if (key in clean) ordered[key] = clean[key];
  return ordered;
}

const isEmptyList = (v: unknown): boolean => Array.isArray(v) && v.length === 0;

// ---- comments --------------------------------------------------------------------------------------------------

const commentLines = (text: string | null | undefined): string[] => (text === undefined || text === null || text === '' ? [] : text.split('\n'));

/** Every comment line under `node` (its own `commentBefore`, then its items, then its `comment`), in file order. */
function collectComments(node: unknown, out: string[]): void {
  if (isPair(node)) {
    collectComments(node.key, out);
    collectComments(node.value, out);
    return;
  }
  if (!isNode(node)) return;
  out.push(...commentLines(node.commentBefore));
  if (isCollection(node)) for (const item of node.items as unknown[]) collectComments(item, out);
  out.push(...commentLines(node.comment));
}

const joinComments = (...parts: Array<string | null | undefined>): string => parts.flatMap(commentLines).join('\n');

// ---- the transform ---------------------------------------------------------------------------------------------

export const keyText = (pair: Pair): string | undefined => (isScalar(pair.key) ? (pair.key.source ?? String(pair.key.value)) : undefined);

const toJS = (doc: Document, node: unknown): unknown => (isNode(node) ? node.toJS(doc) : node);

/** Index at which `key` goes: right after the nearest key before it in `SPEC_KEY_ORDER` that the entry has, else first. */
function insertionIndex(map: YAMLMap, key: string): number {
  const rank = SPEC_KEY_ORDER.indexOf(key as (typeof SPEC_KEY_ORDER)[number]);
  let bestRank = -1;
  let at = 0;
  map.items.forEach((pair, i) => {
    const k = keyText(pair);
    const r = k === undefined ? -1 : SPEC_KEY_ORDER.indexOf(k as (typeof SPEC_KEY_ORDER)[number]);
    if (r !== -1 && r < rank && r > bestRank) {
      bestRank = r;
      at = i + 1;
    }
  });
  return at;
}

/** Removes a pair; its comments go above the next key of the entry, or stay as the entry's closing comment. */
function removePair(map: YAMLMap, index: number): void {
  const [removed] = map.items.splice(index, 1);
  if (removed === undefined) return;
  const lines: string[] = [];
  collectComments(removed.key, lines);
  collectComments(removed.value, lines);
  if (lines.length === 0) return;
  const next = map.items[index];
  if (next !== undefined && isScalar(next.key)) next.key.commentBefore = joinComments(lines.join('\n'), next.key.commentBefore);
  else map.comment = joinComments(lines.join('\n'), map.comment);
}

/** Reuses the node of an old item that equals an item of the new list (or an old pair that equals a new pair); returns the old items not reused. */
function reuseItems(doc: Document, old: YAMLSeq | YAMLMap, next: YAMLSeq | YAMLMap, value: unknown): unknown[] {
  const oldItems = old.items as unknown[];
  const nextItems = next.items as unknown[];
  const used = new Set<number>();
  nextItems.forEach((_, i) => {
    let j = -1;
    if (Array.isArray(value)) {
      j = oldItems.findIndex((item, k) => !used.has(k) && isDeepStrictEqual(toJS(doc, item), value[i]));
    } else if (isPlainObject(value)) {
      const nextKey = keyText(nextItems[i] as Pair);
      j = oldItems.findIndex(
        (item, k) =>
          !used.has(k) &&
          isPair(item) &&
          nextKey !== undefined &&
          keyText(item) === nextKey &&
          isDeepStrictEqual(toJS(doc, item.value), value[nextKey]),
      );
    }
    if (j === -1) return;
    used.add(j);
    nextItems[i] = oldItems[j];
  });
  return oldItems.filter((_, k) => !used.has(k));
}

/** A list or object value becomes a new node; the old node's comments are carried over, none is lost (D331). */
function replaceValue(doc: Document, pair: Pair, value: unknown): void {
  const old = pair.value;
  const next = doc.createNode(value) as Node;
  const moved: string[] = [];
  if (isNode(old)) {
    if (isCollection(old)) {
      if (old.flow === true && isCollection(next)) next.flow = true;
      next.commentBefore = old.commentBefore;
      next.comment = old.comment;
      const gone = isCollection(next) ? reuseItems(doc, old as YAMLSeq | YAMLMap, next as YAMLSeq | YAMLMap, value) : (old.items as unknown[]);
      for (const item of gone) collectComments(item, moved);
    } else {
      const lines = [...commentLines(old.commentBefore), ...commentLines(old.comment)];
      if (lines.length > 0) next.commentBefore = lines.join('\n');
    }
  }
  pair.value = next;
  if (moved.length > 0 && isScalar(pair.key)) pair.key.commentBefore = joinComments(pair.key.commentBefore, moved.join('\n'));
}

function setKey(doc: Document, map: YAMLMap, key: string, value: unknown): void {
  const index = map.items.findIndex((pair) => keyText(pair) === key);
  const pair = map.items[index];
  if (pair === undefined) {
    if (!isEmptyList(value)) map.items.splice(insertionIndex(map, key), 0, doc.createPair(key, value));
    return;
  }
  if (isEmptyList(value)) return removePair(map, index);
  const old = pair.value;
  // a text value is written into the scalar that is there, so the comment on its line stays
  if (typeof value === 'string' && isScalar(old) && old.anchor === undefined && old.tag === undefined) {
    old.value = value;
    return;
  }
  replaceValue(doc, pair, value);
}

function applyPatch(doc: Document, map: YAMLMap, changes: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(changes)) setKey(doc, map, key, value);
}

function render(doc: Document, file: string, id: string): string {
  try {
    return doc.toString(TO_STRING);
  } catch (e) {
    throw fail(file, wasNotWritten(`refresh would break ${id}: ${(e as Error).message.split('\n')[0]}`));
  }
}

// ---- the guard -------------------------------------------------------------------------------------------------

/**
 * The comment lines of a document by text, counted. A blank comment line is not counted. The legend block and the
 * `# from:` marks of Task 2A are comments like the rest: a refresh never rewrites them, so they are counted too.
 */
export function commentCounts(doc: Document): Map<string, number> {
  const lines = [...commentLines(doc.commentBefore)];
  collectComments(doc.contents, lines);
  lines.push(...commentLines(doc.comment));
  const counts = new Map<string, number>();
  for (const raw of lines) {
    const text = raw.trimEnd();
    if (text.trim() === '') continue;
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return counts;
}

function checkComments(oldDoc: Document, newDoc: Document, id: string, file: string): void {
  const after = commentCounts(newDoc);
  for (const [text, n] of commentCounts(oldDoc)) {
    if ((after.get(text) ?? 0) < n) {
      throw fail(file, wasNotWritten(`refresh would lose the comment "${text.trim().slice(0, 60)}" of ${id}`));
    }
  }
}

/** The first key of an entry (outside the refresh set when `outside`) whose value differs, else undefined. */
function firstDifference(a: unknown, b: unknown, outside: boolean): string | undefined {
  if (!isPlainObject(a) || !isPlainObject(b)) return isDeepStrictEqual(a, b) ? undefined : 'the entry';
  for (const key of [...Object.keys(a), ...Object.keys(b)]) {
    if (outside && REFRESH_SET.has(key)) continue;
    if (!isDeepStrictEqual(a[key], b[key])) return key;
  }
  return undefined;
}

function checkPatchApplied(frontmatter: Record<string, unknown>, changes: Record<string, unknown>, id: string, file: string): void {
  for (const [key, value] of Object.entries(changes)) {
    const actual = frontmatter[key];
    const ok = isEmptyList(value)
      ? actual === undefined || isEmptyList(actual)
      : isDeepStrictEqual(plain(actual), value);
    if (!ok) throw fail(file, wasNotWritten(`refresh would change ${key} of ${id}`));
  }
}

function entryValues(doc: Document): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (!isMap(doc.contents)) return out;
  for (const pair of doc.contents.items) out.set(keyText(pair) ?? String(pair.key), toJS(doc, pair.value));
  return out;
}

function checkCompact(oldText: string, newText: string, id: string, changes: Record<string, unknown>, file: string): void {
  const oldDoc = parseDocument(oldText, YAML_OPTIONS);
  const newDoc = parseDocument(newText, YAML_OPTIONS);
  const [newError] = newDoc.errors;
  if (newError) throw fail(file, wasNotWritten(`refresh would write a file that does not parse: ${newError.message.split('\n')[0]}`));
  const before = entryValues(oldDoc);
  const after = entryValues(newDoc);
  const [beforeIds, afterIds] = [[...before.keys()], [...after.keys()]];
  if (!isDeepStrictEqual(beforeIds, afterIds)) {
    const odd = beforeIds.find((k, i) => afterIds[i] !== k) ?? afterIds.find((k, i) => beforeIds[i] !== k) ?? id;
    throw fail(file, wasNotWritten(`refresh would change the entries of ${odd}`));
  }
  for (const [eid, value] of before) {
    const key = firstDifference(value, after.get(eid), eid === id);
    if (key !== undefined) throw fail(file, wasNotWritten(`refresh would change ${key} of ${eid}`));
  }
  const parsed = parseSpecsYaml(newText, file, dirname(resolve(file)));
  const spec = parsed.specs.find((s) => s.id === id);
  if (spec === undefined) {
    throw fail(file, wasNotWritten(`refresh would write ${id} so that it does not parse: ${parsed.errors[0]?.message ?? 'it is missing'}`));
  }
  checkPatchApplied(spec.frontmatter as unknown as Record<string, unknown>, changes, id, file);
  checkComments(oldDoc, newDoc, id, file);
}

/**
 * The guard of `refreshSpecsYaml` on its own, so a test can hand it a result the transform would never write. Package
 * internal: it is not exported from index.ts. `oldText` and `newText` are LF text, as the transform passes them.
 * @throws SpecRefreshError when `newText` is not `oldText` with exactly `changes` applied to entry `id`.
 */
export const checkRefreshedCompact = checkCompact;

/**
 * The text of a compact file with the patch applied to entry `id`. `file` is the name used in errors. The text is read
 * as `appendSpecEntries` reads it (BOM dropped, CRLF to LF) and written with its formatter options.
 * @throws SpecRefreshError when the key set, the entry or the result is not what the patch allows.
 */
export function refreshSpecsYaml(text: string, id: string, patch: SpecRefreshPatch, file: string): string {
  const changes = normalizePatch(patch, file);
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const doc = parseDocument(normalized, YAML_OPTIONS);
  const [firstError] = doc.errors;
  if (firstError) throw fail(file, `not a valid specs file: ${firstError.message.split('\n')[0]}`);
  if (!isMap(doc.contents)) throw fail(file, 'a specs file must be a mapping of spec id to spec');
  const ids: string[] = [];
  for (const pair of doc.contents.items) {
    if (!isScalar(pair.key)) continue;
    const source = pair.key.source ?? String(pair.key.value);
    if (typeof pair.key.value !== 'string') pair.key.value = source;
    ids.push(source);
  }
  const target = doc.contents.items.find((pair) => keyText(pair) === id);
  if (target === undefined) throw fail(file, `spec "${id}" is not in this file; it has: ${ids.join(', ')}`);
  if (!isMap(target.value)) throw fail(file, `spec "${id}" must be a mapping`);
  if (Object.keys(changes).length === 0) return text;
  applyPatch(doc, target.value, changes);
  const next = render(doc, file, id);
  checkCompact(normalized, next, id, changes, file);
  return next;
}

// ---- .md -------------------------------------------------------------------------------------------------------

export interface MarkdownParts {
  /** The BOM, the opening `---` line and its line ending, as they are. */
  head: string;
  eol: string;
  /** The frontmatter lines joined with LF, as `parseSpec` reads them. */
  yaml: string;
  /** From the start of the closing `---` line to the end: kept byte for byte. */
  rest: string;
}

/** `parseSpec`'s rule for the frontmatter (a `---` first line, the first later `---` line closes it), on the bytes. */
export function splitMarkdown(text: string, file: string): MarkdownParts {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const s = text.slice(bom.length);
  const spans: Array<{ start: number; end: number; next: number }> = [];
  let start = 0;
  for (const m of s.matchAll(/\r\n|\r|\n/g)) {
    spans.push({ start, end: m.index, next: m.index + m[0].length });
    start = m.index + m[0].length;
  }
  spans.push({ start, end: s.length, next: s.length });
  const lineText = (i: number): string => s.slice(spans[i]?.start, spans[i]?.end);
  const first = spans[0];
  if (first === undefined || lineText(0).trimEnd() !== '---') {
    throw new SpecError('a spec must start with a "---" frontmatter line', { file, line: 1 });
  }
  const close = spans.findIndex((_, i) => i > 0 && lineText(i).trimEnd() === '---');
  const closing = spans[close];
  if (closing === undefined) {
    throw new SpecError('frontmatter is not closed: add a "---" line after the last key', { file, line: 1 });
  }
  const yamlLines = spans.slice(1, close).map((_, i) => lineText(i + 1));
  return {
    head: bom + s.slice(0, first.next),
    eol: s.slice(first.end, first.next),
    yaml: `${yamlLines.join('\n')}\n`,
    rest: s.slice(closing.start),
  };
}

function checkMarkdown(oldParts: MarkdownParts, newText: string, id: string, changes: Record<string, unknown>, file: string): void {
  let newParts: MarkdownParts;
  try {
    newParts = splitMarkdown(newText, file);
  } catch (e) {
    throw fail(file, wasNotWritten(`refresh would write a spec that does not parse: ${(e as Error).message}`));
  }
  if (newParts.rest !== oldParts.rest || newParts.head !== oldParts.head) {
    throw fail(file, wasNotWritten(`refresh would change the body of ${id}`));
  }
  const oldDoc = parseDocument(oldParts.yaml, YAML_OPTIONS);
  const newDoc = parseDocument(newParts.yaml, YAML_OPTIONS);
  const [newError] = newDoc.errors;
  if (newError) throw fail(file, wasNotWritten(`refresh would write a spec that does not parse: ${newError.message.split('\n')[0]}`));
  const key = firstDifference(toJS(oldDoc, oldDoc.contents), toJS(newDoc, newDoc.contents), true);
  if (key !== undefined) throw fail(file, wasNotWritten(`refresh would change ${key} of ${id}`));
  let frontmatter: Record<string, unknown>;
  try {
    frontmatter = parseSpec(newText, file, dirname(resolve(file))).spec.frontmatter as unknown as Record<string, unknown>;
  } catch (e) {
    throw fail(file, wasNotWritten(`refresh would write a spec that does not parse: ${(e as Error).message}`));
  }
  checkPatchApplied(frontmatter, changes, id, file);
  checkComments(oldDoc, newDoc, id, file);
}

/**
 * The guard of `refreshSpecMarkdown` on its own, for the same reason as `checkRefreshedCompact`. Package internal.
 * @throws SpecError when `oldText` has no frontmatter block; SpecRefreshError when `newText` is not `oldText` with
 * exactly `changes` applied to its frontmatter.
 */
export function checkRefreshedMarkdown(oldText: string, newText: string, id: string, changes: Record<string, unknown>, file: string): void {
  checkMarkdown(splitMarkdown(oldText, file), newText, id, changes, file);
}

/**
 * The text of a `.md` spec with the patch applied to its frontmatter. Only the frontmatter block is rewritten, with the
 * line ending of the file's first line; a BOM stays and every byte from the closing `---` line on is kept.
 * @throws SpecError when the file has no frontmatter block; SpecRefreshError as `refreshSpecsYaml` does.
 */
export function refreshSpecMarkdown(text: string, patch: SpecRefreshPatch, file: string): string {
  const changes = normalizePatch(patch, file);
  const parts = splitMarkdown(text, file);
  const id = basename(file).replace(/\.md$/i, '');
  const doc = parseDocument(parts.yaml, YAML_OPTIONS);
  const [firstError] = doc.errors;
  if (firstError) throw fail(file, `invalid YAML in the frontmatter: ${firstError.message.split('\n')[0]}`);
  if (!isMap(doc.contents)) throw fail(file, 'the frontmatter must be a mapping');
  if (Object.keys(changes).length === 0) return text;
  applyPatch(doc, doc.contents, changes);
  const next = `${parts.head}${render(doc, file, id).replace(/\n/g, parts.eol)}${parts.rest}`;
  checkMarkdown(parts, next, id, changes, file);
  return next;
}
