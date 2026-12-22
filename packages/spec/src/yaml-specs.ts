import { relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isMap, isNode, isScalar, LineCounter, parseDocument, type Pair } from 'yaml';
import { SpecError, type SpecWarning } from './errors';
import { collectLines, toPosix, validateSpecData } from './parse';
import { YAML_SPEC_KEYS, type Spec } from './schema';

/** A YAML spec id: lower-case letters, digits and hyphens, not starting with a hyphen (as a flow id does). */
export const SPEC_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

type SpecsDocument = ReturnType<typeof parseDocument>;

/** Where one YAML file is read from: its path for messages and the parsed document with its line counter. */
interface FileCtx {
  absFile: string;
  relFile: string;
  display: string;
  doc: SpecsDocument;
  lc: LineCounter;
}

const lineAt = (fc: FileCtx, offset: number): number => fc.lc.linePos(offset).line;
const fileError = (fc: FileCtx, message: string, line: number): SpecError[] => [new SpecError(message, { file: fc.display, line })];

/** The first YAML error that stops the file as a whole, or undefined. */
function blockingError(doc: SpecsDocument): SpecsDocument['errors'][number] | undefined {
  const topKeyStarts = new Set<number>();
  if (isMap(doc.contents)) {
    for (const pair of doc.contents.items) {
      const start = isNode(pair.key) ? pair.key.range?.[0] : undefined;
      if (start !== undefined) topKeyStarts.add(start);
    }
  }
  // An id written twice is for loadSpecs to name; a duplicate key inside an entry is still a YAML error.
  return doc.errors.find((e) => !(e.code === 'DUPLICATE_KEY' && topKeyStarts.has(e.pos[0])));
}

/** One entry of the file as a spec, or a SpecError at its key. */
function specOfEntry(fc: FileCtx, pair: Pair): { spec: Spec; warnings: SpecWarning[] } {
  const { display, doc, lc } = fc;
  const key = pair.key;
  const keyLine = isNode(key) && key.range ? lineAt(fc, key.range[0]) : 1;
  const id = isScalar(key) ? (key.source ?? String(key.value)) : String(key);
  if (!SPEC_ID_PATTERN.test(id)) {
    throw new SpecError(`spec id "${id}" must match ${SPEC_ID_PATTERN}`, { file: display, line: keyLine });
  }
  if (!isMap(pair.value)) {
    throw new SpecError(
      `spec "${id}" must be a mapping with at least route and purpose; accepted keys: ${YAML_SPEC_KEYS.join(', ')}`,
      { file: display, line: keyLine },
    );
  }
  const lines: Record<string, number> = {};
  collectLines(pair.value, '', lc, lines, 0);
  const data: unknown = pair.value.toJS(doc);
  const validated = validateSpecData(data, {
    display,
    lines,
    acceptedKeys: YAML_SPEC_KEYS,
    where: `spec "${id}"`,
    entry: { id, line: keyLine },
  });
  const notes = isPlainObject(data) ? data.notes : undefined;
  if (notes !== undefined && typeof notes !== 'string') {
    throw new SpecError('notes: must be a string', { file: display, line: lines.notes ?? keyLine, path: 'notes' });
  }
  const spec: Spec = {
    id,
    file: fc.absFile,
    relFile: fc.relFile,
    frontmatter: validated.frontmatter,
    body: notes ?? '',
    lines,
    line: keyLine,
  };
  return { spec, warnings: validated.warnings };
}

/**
 * Reads one YAML file of specs: a mapping of spec id to spec, each entry the keys of a `.md` frontmatter plus `notes`
 * (the body). A problem in the file as a whole (bad YAML, several documents, a root that is not a mapping) is one
 * error and no spec; a problem in one entry is an error and the other entries still load. An id written twice gives
 * both entries: `loadSpecs` reports the id, naming both lines.
 */
export function parseSpecsYaml(
  text: string,
  file: string,
  root: string,
): { specs: Spec[]; errors: SpecError[]; warnings: SpecWarning[] } {
  const specs: Spec[] = [];
  const errors: SpecError[] = [];
  const warnings: SpecWarning[] = [];
  const absFile = resolve(file);
  const relFile = toPosix(relative(root, absFile));

  const normalized = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lc = new LineCounter();
  const doc = parseDocument(normalized, { lineCounter: lc, prettyErrors: false, uniqueKeys: true });
  const fc: FileCtx = { absFile, relFile, display: relFile || file, doc, lc };

  const blocking = blockingError(doc);
  if (blocking) {
    const message =
      blocking.code === 'MULTIPLE_DOCS'
        ? 'a specs file must be one YAML document'
        : `invalid YAML: ${blocking.message.split('\n')[0]}`;
    return { specs, errors: fileError(fc, message, lineAt(fc, blocking.pos[0])), warnings };
  }
  if (doc.contents === null) return { specs, errors, warnings };
  if (!isMap(doc.contents)) {
    return { specs, errors: fileError(fc, 'a specs file must be a mapping of spec id to spec', 1), warnings };
  }

  for (const pair of doc.contents.items as Pair[]) {
    try {
      const entry = specOfEntry(fc, pair);
      specs.push(entry.spec);
      warnings.push(...entry.warnings);
    } catch (e) {
      if (e instanceof SpecError) errors.push(e);
      else throw e;
    }
  }
  return { specs, errors, warnings };
}

/**
 * `text` (a specs file, or '' for a new one) with the entries added at the end, through the yaml Document API:
 * comments and the order of the existing entries are kept; indentation becomes 2 spaces and line endings LF on the
 * first append to a hand-formatted file. Ids are compared as the source text of the keys (yaml reads a hand-written
 * `404:` as a number, so `doc.has('404')` is false), and an existing key that yaml read as a non-string gets its
 * source text as its value so the file is written back as `"01":`, not `1:`.
 * @throws SpecError (file `file`) when text is not a specs mapping, an id is already a key or an id fails SPEC_ID_PATTERN.
 */
export function appendSpecEntries(
  text: string,
  entries: ReadonlyArray<{ id: string; entry: Record<string, unknown> }>,
  file: string,
): string {
  const fail = (message: string): never => {
    throw new SpecError(message, { file });
  };
  const doc = parseDocument(text.replace(/^﻿/, '').replace(/\r\n?/g, '\n'), { prettyErrors: false, uniqueKeys: true });
  const [firstError] = doc.errors;
  if (firstError) fail(`not a valid specs file: ${firstError.message.split('\n')[0]}`);
  if (doc.contents !== null && !isMap(doc.contents)) fail('a specs file must be a mapping of spec id to spec');

  const taken = new Set<string>();
  if (isMap(doc.contents)) {
    for (const pair of doc.contents.items as Pair[]) {
      if (!isScalar(pair.key)) continue;
      const source = pair.key.source ?? String(pair.key.value);
      if (typeof pair.key.value !== 'string') pair.key.value = source;
      taken.add(source);
    }
  }
  for (const { id } of entries) {
    if (!SPEC_ID_PATTERN.test(id)) fail(`spec id "${id}" must match ${SPEC_ID_PATTERN}`);
    if (taken.has(id)) fail(`spec id "${id}" is already defined`);
    taken.add(id);
  }
  if (entries.length === 0) return text;
  for (const { id, entry } of entries) doc.set(id, doc.createNode(entry));
  return doc.toString({ lineWidth: 0 });
}

/** The top-level keys of a specs file as written (an id written twice counts once); none when it is not YAML or not a mapping. */
export function yamlSpecIds(text: string): string[] {
  const doc = parseDocument(text.replace(/^﻿/, '').replace(/\r\n?/g, '\n'), { prettyErrors: false, uniqueKeys: true });
  if (doc.errors.some((e) => e.code !== 'DUPLICATE_KEY') || !isMap(doc.contents)) return [];
  const ids = (doc.contents.items as Pair[]).map((pair) =>
    isScalar(pair.key) ? (pair.key.source ?? String(pair.key.value)) : String(pair.key),
  );
  return [...new Set(ids)];
}

/** The top-level entries of a specs file as id -> parsed value, or null when the text has a YAML error or is not a mapping. */
function entryValues(text: string): Map<string, unknown> | null {
  const doc = parseDocument(text.replace(/^﻿/, '').replace(/\r\n?/g, '\n'), { prettyErrors: false, uniqueKeys: true });
  if (doc.errors.length > 0) return null;
  const entries = new Map<string, unknown>();
  if (doc.contents === null) return entries;
  if (!isMap(doc.contents)) return null;
  for (const pair of doc.contents.items as Pair[]) {
    const id = isScalar(pair.key) ? (pair.key.source ?? String(pair.key.value)) : String(pair.key);
    entries.set(id, isNode(pair.value) ? pair.value.toJS(doc) : pair.value);
  }
  return entries;
}

/**
 * Ids of `headText` whose entry is absent from `baseText` or differs from it. Entries are compared by their parsed
 * values, so comments, blank lines, entry order, key order and quoting never count. Ids only in the base are not
 * returned. null: one of the texts has a YAML error or is not a mapping.
 */
export function changedYamlSpecIds(baseText: string, headText: string): string[] | null {
  const base = entryValues(baseText);
  const head = entryValues(headText);
  if (base === null || head === null) return null;
  return [...head].filter(([id, value]) => !base.has(id) || !isDeepStrictEqual(base.get(id), value)).map(([id]) => id);
}
