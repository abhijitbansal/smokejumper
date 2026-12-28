import { basename, dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type Document, isCollection, isMap, isNode, isScalar, type Node, parseDocument, type YAMLMap } from 'yaml';
import { SpecError } from './errors';
import { parseSpec } from './parse';
import { commentCounts, keyText, splitMarkdown, SpecRefreshError, TO_STRING, YAML_OPTIONS } from './refresh';
import { SPEC_KEY_ORDER } from './schema';
import { parseSpecsYaml } from './yaml-specs';

// ---- the marks -------------------------------------------------------------------------------------------------

export type FieldSource = 'ai' | 'plan' | 'plan skeleton' | 'you';
/** `detail` is free text for a reader: 'claude-code, 2026-12-19', or 'accepted an AI proposal, 2026-12-19'. Only `source` decides who owns the field. */
export interface FieldMark {
  source: FieldSource;
  detail?: string;
}
export type FileKind = 'yaml' | 'md';
/** The keys a mark may stand on: every key but `reviewed` (it is the stamp itself), `review`, `checks`, `budgets`, `auth`, `viewports` (no tool fills them). */
export const MARKED_KEYS = ['route', 'url', 'purpose', 'summary', 'criticality', 'tags', 'sources', 'flows', 'invariants', 'status'] as const;
export type MarkedKey = (typeof MARKED_KEYS)[number];
export type SpecMarks = Partial<Record<MarkedKey, FieldMark>>;

const SOURCES: readonly FieldSource[] = ['ai', 'plan', 'plan skeleton', 'you'];
const MAX_DETAIL_CHARS = 80;
/** Control and format characters (U+0085, U+2028 and U+2029 among them), and the three characters that end or open a mark. */
const UNSAFE_IN_DETAIL = /[\p{C}\p{Zl}\p{Zp}#()]/gu;

const fail = (file: string, message: string): SpecRefreshError => new SpecRefreshError(message, { file });
const wasNotWritten = (message: string): string => `${message}; nothing was written`;

function assertSource(source: unknown): asserts source is FieldSource {
  if (!SOURCES.includes(source as FieldSource)) {
    throw fail('a spec mark', `a mark source must be one of ${SOURCES.join(', ')}; got ${JSON.stringify(source)}`);
  }
}

/** One line: control characters, '#', '(' and ')' become a space, runs of spaces one space, trimmed, cut to 80 characters. */
export function cleanMarkDetail(text: string): string {
  const flat = text.replace(UNSAFE_IN_DETAIL, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(flat).slice(0, MAX_DETAIL_CHARS).join('').trimEnd();
}

/** 'from: ai (claude-code, 2026-12-19)', 'from: plan skeleton', 'from: you'. `detail` passes cleanMarkDetail. */
export function markText(mark: FieldMark): string {
  assertSource(mark.source);
  const detail = mark.detail === undefined ? '' : cleanMarkDetail(mark.detail);
  return detail === '' ? `from: ${mark.source}` : `from: ${mark.source} (${detail})`;
}

/** Who a refresh must ask: 'tool' (marked ai, plan or plan skeleton), 'user' (marked you, or a value with no mark), 'nobody' (the spec has no such key). */
export function ownerOf(mark: FieldMark | undefined, hasValue: boolean): 'tool' | 'user' | 'nobody' {
  if (!hasValue) return 'nobody';
  return mark === undefined || mark.source === 'you' ? 'user' : 'tool';
}

// ---- reading a comment -----------------------------------------------------------------------------------------

const commentLines = (text: string | null | undefined): string[] => (text === undefined || text === null || text === '' ? [] : text.split('\n'));
const MARK_BODY = /^\s+from:\s+(ai|plan skeleton|plan|you)(?:\s+\(([^()#]*)\))?$/;

/**
 * Splits a comment line (the text after its `#`) into the words of the user and a mark. The mark is the part after the
 * last ` #` (or the whole line), and only when it reads `from: <source>` with an optional `(detail)` and nothing else.
 */
function splitMark(comment: string): { words: string; mark?: FieldMark } {
  const t = `#${comment}`;
  const at = t.lastIndexOf('#');
  if (at > 0 && !/\s/.test(t.charAt(at - 1))) return { words: comment };
  const m = MARK_BODY.exec(t.slice(at + 1).trimEnd());
  if (m === null) return { words: comment };
  const detail = m[2]?.trim() ?? '';
  const mark: FieldMark = { source: m[1] as FieldSource, ...(detail === '' ? {} : { detail }) };
  return { words: t.slice(1, at).trimEnd(), mark };
}

/** The comment of a value with `text` as its mark: after the words of the user, or alone. */
const withMark = (words: string, text: string): string => (words.trim() === '' ? ` ${text}` : `${words.trimEnd()} # ${text}`);

/** A block list or map keeps its comment as the lines under the key; every other value keeps it on its own line. */
const isBlockCollection = (node: Node): boolean => isCollection(node) && node.flow !== true;

function nodeMarks(node: unknown): FieldMark[] {
  if (!isNode(node)) return [];
  const found: FieldMark[] = [];
  for (const line of commentLines(node.commentBefore)) {
    const split = splitMark(line);
    if (split.mark !== undefined && split.words.trim() === '') found.push(split.mark);
  }
  if (!isBlockCollection(node)) {
    const last = commentLines(node.comment).at(-1);
    const mark = last === undefined ? undefined : splitMark(last).mark;
    if (mark !== undefined) found.push(mark);
  }
  return found;
}

/** The mark of a value; two marks that disagree on the source are the user's. */
function resolveMark(found: FieldMark[]): FieldMark | undefined {
  const last = found.at(-1);
  if (last === undefined) return undefined;
  return found.every((m) => m.source === last.source) ? last : { source: 'you' };
}

// ---- finding the entry -----------------------------------------------------------------------------------------

interface Target {
  doc: Document;
  map: YAMLMap;
  label: string;
  /** The whole file text for the text the document writes. */
  finish: (yamlText: string) => string;
}

const normalizeCompact = (text: string): string => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

/** The entry map of a file and the way back to the file text, read as `refreshSpecsYaml` and `refreshSpecMarkdown` read it. */
function openTarget(text: string, kind: FileKind, file: string, id: string | undefined): Target {
  if (kind === 'md') {
    const parts = splitMarkdown(text, file);
    const doc = parseDocument(parts.yaml, YAML_OPTIONS);
    const [firstError] = doc.errors;
    if (firstError) throw fail(file, `invalid YAML in the frontmatter: ${firstError.message.split('\n')[0]}`);
    if (!isMap(doc.contents)) throw fail(file, 'the frontmatter must be a mapping');
    return {
      doc,
      map: doc.contents,
      label: id ?? basename(file).replace(/\.md$/i, ''),
      finish: (yamlText) => `${parts.head}${yamlText.replace(/\n/g, parts.eol)}${parts.rest}`,
    };
  }
  const open = openCompact(text, file);
  const { map, label } = compactEntry(open, id, file);
  return { doc: open.doc, map, label, finish: (yamlText) => yamlText };
}

/** A compact specs file as a document: its root mapping, and the ids it has (for an error that names them). */
interface Compact {
  doc: Document;
  root: YAMLMap;
  ids: string[];
}

function openCompact(text: string, file: string): Compact {
  const doc = parseDocument(normalizeCompact(text), YAML_OPTIONS);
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
  return { doc, root: doc.contents, ids };
}

function compactEntry(open: Compact, id: string | undefined, file: string): { map: YAMLMap; label: string } {
  const target = open.root.items.find((pair) => keyText(pair) === id);
  if (target === undefined) throw fail(file, `spec "${String(id)}" is not in this file; it has: ${open.ids.join(', ')}`);
  if (!isMap(target.value)) throw fail(file, `spec "${String(id)}" must be a mapping`);
  return { map: target.value, label: String(id) };
}

/** The marks an entry map carries. A key with no mark is absent. */
function marksOfMap(map: YAMLMap): SpecMarks {
  const marks: SpecMarks = {};
  for (const key of MARKED_KEYS) {
    const pair = map.items.find((p) => keyText(p) === key);
    const mark = resolveMark(nodeMarks(pair?.value));
    if (mark !== undefined) marks[key] = mark;
  }
  return marks;
}

/** The marks of a `.md` spec's front matter, or of entry `id` of a compact file. A key with no mark is absent. Never throws: text that does not parse has no marks. */
export function readMarks(text: string, kind: FileKind, id?: string): SpecMarks {
  try {
    return marksOfMap(openTarget(text, kind, '', id).map);
  } catch {
    return {};
  }
}

// ---- writing a mark --------------------------------------------------------------------------------------------

/** Puts `text` as the one mark of the value: where the first old mark was, else after the words on the value's line, else first under the key. */
function setNodeMark(node: Node, text: string): void {
  const block = isBlockCollection(node);
  const before = commentLines(node.commentBefore);
  const after = block ? [] : commentLines(node.comment);
  let placed = false;
  const nextBefore: string[] = [];
  for (const line of before) {
    const split = splitMark(line);
    if (split.mark === undefined || split.words.trim() !== '') {
      nextBefore.push(line);
    } else if (!placed) {
      nextBefore.push(` ${text}`);
      placed = true;
    }
  }
  let nextAfter = after;
  const last = after.at(-1);
  const lastSplit = last === undefined ? undefined : splitMark(last);
  if (last !== undefined && lastSplit?.mark !== undefined) {
    const rest = after.slice(0, -1);
    if (placed) nextAfter = lastSplit.words.trim() === '' ? rest : [...rest, lastSplit.words];
    else nextAfter = [...rest, withMark(lastSplit.words, text)];
    placed = true;
  }
  if (!placed) {
    if (block) nextBefore.unshift(` ${text}`);
    else nextAfter = last === undefined ? [` ${text}`] : [...after.slice(0, -1), withMark(last, text)];
  }
  if (nextBefore.length !== before.length || nextBefore.some((l, i) => l !== before[i])) node.commentBefore = nextBefore.length === 0 ? null : nextBefore.join('\n');
  if (!block && (nextAfter.length !== after.length || nextAfter.some((l, i) => l !== after[i]))) node.comment = nextAfter.length === 0 ? null : nextAfter.join('\n');
}

function marksToWrite(marks: SpecMarks, file: string): Array<[MarkedKey, FieldMark, string]> {
  const known: ReadonlySet<string> = new Set(MARKED_KEYS);
  for (const key of Object.keys(marks)) {
    if (!known.has(key)) throw fail(file, `a mark cannot stand on "${key}"; the keys that may carry one: ${MARKED_KEYS.join(', ')}`);
  }
  const out: Array<[MarkedKey, FieldMark, string]> = [];
  for (const key of MARKED_KEYS) {
    const mark = marks[key];
    if (mark !== undefined) out.push([key, mark, markText(mark)]);
  }
  return out;
}

function render(doc: Document, file: string, label: string): string {
  try {
    return doc.toString(TO_STRING);
  } catch (e) {
    throw fail(file, wasNotWritten(`comments would break ${label}: ${(e as Error).message.split('\n')[0]}`));
  }
}

/**
 * The text with the given marks set (a mark of `undefined` is left as it is). Changes comments only: the result parses
 * to the same spec and keeps every comment of the user.
 * @throws SpecRefreshError for a key a mark cannot stand on, a key the entry does not have, a source outside the four,
 * an id the file does not have, or a result that would change more than comments; nothing is written then.
 */
export function writeMarks(text: string, kind: FileKind, marks: SpecMarks, file: string, id?: string): string {
  const todo = marksToWrite(marks, file);
  if (todo.length === 0) return text;
  const target = openTarget(text, kind, file, id);
  setMarks(target.map, todo, target.label, file);
  const next = target.finish(render(target.doc, file, target.label));
  checkCommentChange(text, next, kind, file);
  checkRead(readMarks(next, kind, id), todo, target.label, file);
  return next;
}

type MarksToWrite = ReturnType<typeof marksToWrite>;

/** Sets each mark on its key of the entry map. @throws SpecRefreshError for a key the entry does not have. */
function setMarks(map: YAMLMap, todo: MarksToWrite, label: string, file: string): void {
  for (const [key, , markLine] of todo) {
    const pair = map.items.find((p) => keyText(p) === key);
    if (pair === undefined || !isNode(pair.value)) throw fail(file, wasNotWritten(`${label} has no ${key}`));
    setNodeMark(pair.value, markLine);
  }
}

/** @throws SpecRefreshError unless `read`, the marks of the written text, holds each mark of `todo` as it was meant. */
function checkRead(read: SpecMarks, todo: MarksToWrite, label: string, file: string): void {
  for (const [key, mark] of todo) {
    const detail = mark.detail === undefined ? '' : cleanMarkDetail(mark.detail);
    const expected: FieldMark = detail === '' ? { source: mark.source } : { source: mark.source, detail };
    if (!isDeepStrictEqual(read[key], expected)) throw fail(file, wasNotWritten(`the mark of ${key} of ${label} would not read back`));
  }
}

/**
 * `writeMarks` for several entries of one compact file at once. The text is parsed, rendered, checked and read back once, whatever the number
 * of entries, where `writeMarks` entry by entry does each of them once per entry over a file that grows (D385). The text it returns is the text
 * that `writeMarks` entry by entry returns. An entry with no mark to write is left as it is. Nothing is returned when one entry cannot be marked.
 * @throws SpecRefreshError as `writeMarks` does, for the first entry that fails.
 */
export function writeEntryMarks(text: string, entries: ReadonlyArray<{ id: string; marks: SpecMarks }>, file: string): string {
  const planned = entries.map(({ id, marks }) => ({ id, todo: marksToWrite(marks, file) })).filter((e) => e.todo.length > 0);
  if (planned.length === 0) return text;
  const open = openCompact(text, file);
  for (const { id, todo } of planned) setMarks(compactEntry(open, id, file).map, todo, id, file);
  const next = render(open.doc, file, planned.length === 1 ? (planned[0] as { id: string }).id : 'the entries');
  checkCommentChange(text, next, 'yaml', file);
  const read = openCompact(next, file);
  for (const { id, todo } of planned) checkRead(marksOfMap(compactEntry(read, id, file).map), todo, id, file);
  return next;
}

// ---- the legend ------------------------------------------------------------------------------------------------

export const LEGEND_BEGIN = '# --- smokejumper legend: what each key is for. smokejumper rewrites this block; your other comments are kept. ---';
export const LEGEND_END = '# --- end of the smokejumper legend ---';

const LEGEND_KEY_LINES: Record<(typeof SPEC_KEY_ORDER)[number] | 'notes', string> = {
  route: "# route: the page's path. Filled by plan. A refresh never changes it.",
  url: '# url: the path and query to load. Filled by plan. A refresh never changes it.',
  purpose: '# purpose: what the page is for. Filled by plan or the AI review. A refresh may change it.',
  summary: '# summary: what the page shows and does. Filled by plan or the AI review. A refresh may change it.',
  criticality: '# criticality: high, normal or low. Filled by plan or the AI review. A refresh may change it.',
  tags: '# tags: labels that group routes. Filled by plan or the AI review. A refresh may change them.',
  auth: "# auth: a key of the config's auth: the sign-in this page needs. Yours; no refresh changes it.",
  redirectsTo: '# redirectsTo: where this page should send the visitor. Yours; no refresh changes it.',
  viewports: '# viewports: widths to test, when not the config default. Yours; no refresh changes it.',
  colorSchemes: '# colorSchemes: light, dark or both, when not the config default. Yours; no refresh changes it.',
  sources: '# sources: code globs for the impact map. Filled by plan. A refresh never changes it.',
  flows: '# flows: steps run on the page. Filled by plan or the AI review. A refresh only proposes a change.',
  invariants: '# invariants: facts the judge checks. Filled by plan or the AI review. A refresh may change them.',
  review: '# review: your own wishes for the AI review and the judge. Yours; no refresh changes it.',
  checks: '# checks: suppressions of findings for this page. Yours; no refresh changes it.',
  budgets: '# budgets: performance limits for this page. Yours; no refresh changes it.',
  status: '# status: draft or approved; only approved specs gate. Filled by plan. A refresh never changes it.',
  reviewed: '# reviewed: written by the CLI when an AI refresh changed the spec. Do not edit.',
  notes: '# notes: yours (a compact entry), or the text under the front matter. No refresh changes it.',
};

const LEGEND_LINES: readonly string[] = [
  LEGEND_BEGIN,
  '# `# from: ai` and `# from: plan` mark a value a tool wrote: a refresh may change it in a draft.',
  '# `# from: you`, or no mark, marks a value of yours: a refresh proposes a change and never makes it.',
  ...[...SPEC_KEY_ORDER, 'notes' as const].map((key) => LEGEND_KEY_LINES[key]),
  LEGEND_END,
];

/** The legend lines, LEGEND_BEGIN first and LEGEND_END last, each a `#` comment line. One text for both file kinds. */
export function legendText(): string {
  return LEGEND_LINES.join('\n');
}

/**
 * The first and the last index of the legend in `lines`: LEGEND_BEGIN is the first line that is not blank, and
 * LEGEND_END is the first later line equal to it, with only `#` lines between. By text, before any YAML is parsed.
 */
function legendSpan(lines: readonly string[]): [number, number] | undefined {
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first === -1 || lines[first]?.trimEnd() !== LEGEND_BEGIN) return undefined;
  for (let i = first + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trimEnd() === LEGEND_END) return [first, i];
    if (!line.startsWith('#')) return undefined;
  }
  return undefined;
}

function withoutLegend(lines: readonly string[]): string[] {
  const span = legendSpan(lines);
  return span === undefined ? [...lines] : [...lines.slice(0, span[0]), ...lines.slice(span[1] + 1)];
}

/** The lines with the legend there: an old one replaced where it stands, else the current one put first. */
function putLegend(lines: readonly string[], blankAfter: boolean): string[] {
  const span = legendSpan(lines);
  if (span !== undefined) return [...lines.slice(0, span[0]), ...LEGEND_LINES, ...lines.slice(span[1] + 1)];
  if (lines.every((line) => line.trim() === '')) return [...LEGEND_LINES, ''];
  return [...LEGEND_LINES, ...(blankAfter ? [''] : []), ...lines];
}

/**
 * The text with the current legend as its first lines (a compact file: the top of the file, then one empty line; a `.md`
 * spec: the first lines inside the front matter). A block between the two markers that is there already is replaced,
 * never doubled. Changes comments only. A compact file is read as `refreshSpecsYaml` reads it (BOM dropped, CRLF to LF).
 * @throws SpecRefreshError when the file is not valid YAML or the result would change more than comments.
 */
export function withLegend(text: string, kind: FileKind, file: string): string {
  let next: string;
  if (kind === 'md') {
    const parts = splitMarkdown(text, file);
    openTarget(text, kind, file, undefined);
    const yaml = putLegend(parts.yaml.split('\n'), false).join('\n');
    next = `${parts.head}${yaml.replace(/\n/g, parts.eol)}${parts.rest}`;
  } else {
    const normalized = normalizeCompact(text);
    const doc = parseDocument(normalized, YAML_OPTIONS);
    const [firstError] = doc.errors;
    if (firstError) throw fail(file, `not a valid specs file: ${firstError.message.split('\n')[0]}`);
    next = putLegend(normalized.split('\n'), true).join('\n');
  }
  checkCommentChange(text, next, kind, file);
  return next;
}

// ---- the guard -------------------------------------------------------------------------------------------------

/** The YAML text a file kind holds its comments in: the whole compact file, or the front matter of a `.md` spec. */
function yamlPart(text: string, kind: FileKind, file: string): { yaml: string; outside: string } {
  if (kind === 'yaml') return { yaml: normalizeCompact(text), outside: '' };
  const parts = splitMarkdown(text, file);
  return { yaml: parts.yaml, outside: `${parts.head}\u0000${parts.rest}` };
}

/** The comment lines of the user by text, counted: the legend is left out, and so is a mark at the end of a line. */
function userComments(yamlText: string): Map<string, number> {
  const doc = parseDocument(withoutLegend(yamlText.split('\n')).join('\n'), YAML_OPTIONS);
  const counts = new Map<string, number>();
  for (const [line, n] of commentCounts(doc)) {
    const words = splitMark(line).words.trimEnd();
    if (words.trim() === '') continue;
    counts.set(words, (counts.get(words) ?? 0) + n);
  }
  return counts;
}

/** A parse error's message without its `file:line: ` lead: a legend or a mark moves the line, and that is no change. */
function withoutPosition(error: { message: string; file: string; line?: number }): string {
  const lead = error.line === undefined ? `${error.file}: ` : `${error.file}:${error.line}: `;
  return error.message.startsWith(lead) ? error.message.slice(lead.length) : error.message;
}

type Parsed ={ specs: Array<{ id: string; frontmatter: unknown; body: string }>; errors: string[] } | { failure: string };

function parsedSpecs(text: string, kind: FileKind, file: string): Parsed {
  try {
    if (kind === 'md') {
      const { spec } = parseSpec(text, file, dirname(resolve(file)));
      return { specs: [{ id: spec.id, frontmatter: spec.frontmatter, body: spec.body }], errors: [] };
    }
    const r = parseSpecsYaml(text, file, dirname(resolve(file)));
    return { specs: r.specs.map((s) => ({ id: s.id, frontmatter: s.frontmatter, body: s.body })), errors: r.errors.map(withoutPosition) };
  } catch (e) {
    return { failure: e instanceof SpecError ? withoutPosition(e) : (e as Error).message };
  }
}

/**
 * The guard of `writeMarks` and `withLegend` on its own, so a test can hand it a result they would never write. Package
 * internal: it is not exported from index.ts.
 * @throws SpecRefreshError unless `newText` parses to the same specs as `oldText` and keeps every comment line of
 * `oldText` that is not a mark or the legend (the words before a mark count).
 */
export function checkCommentChange(oldText: string, newText: string, kind: FileKind, file: string): void {
  let before: ReturnType<typeof yamlPart>;
  let after: ReturnType<typeof yamlPart>;
  try {
    before = yamlPart(oldText, kind, file);
    after = yamlPart(newText, kind, file);
  } catch (e) {
    throw fail(file, wasNotWritten(`a comment write would leave a file that does not parse: ${(e as Error).message}`));
  }
  if (before.outside !== after.outside) throw fail(file, wasNotWritten('a comment write would change the body of the spec'));
  const [error] = parseDocument(after.yaml, YAML_OPTIONS).errors;
  if (error) throw fail(file, wasNotWritten(`a comment write would leave a file that does not parse: ${error.message.split('\n')[0]}`));
  const oldSpecs = parsedSpecs(oldText, kind, file);
  const newSpecs = parsedSpecs(newText, kind, file);
  if ('failure' in newSpecs && !('failure' in oldSpecs)) {
    throw fail(file, wasNotWritten(`a comment write would leave a spec that does not parse: ${newSpecs.failure}`));
  }
  if (!isDeepStrictEqual(oldSpecs, newSpecs)) throw fail(file, wasNotWritten('a comment write would change the spec'));
  const kept = userComments(after.yaml);
  for (const [line, n] of userComments(before.yaml)) {
    if ((kept.get(line) ?? 0) < n) throw fail(file, wasNotWritten(`a comment write would lose the comment "${line.trim().slice(0, 60)}"`));
  }
}
