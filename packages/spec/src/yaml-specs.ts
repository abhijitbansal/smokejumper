import { relative, resolve } from 'node:path';
import { isMap, isNode, isScalar, LineCounter, parseDocument, type Pair } from 'yaml';
import { SpecError, type SpecWarning } from './errors';
import { collectLines, toPosix, validateSpecData } from './parse';
import { YAML_SPEC_KEYS, type Spec } from './schema';

/** A YAML spec id: lower-case letters, digits and hyphens, not starting with a hyphen (as a flow id does). */
export const SPEC_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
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
  const display = relFile || file;

  const normalized = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lc = new LineCounter();
  const doc = parseDocument(normalized, { lineCounter: lc, prettyErrors: false, uniqueKeys: true });
  const lineAt = (offset: number): number => lc.linePos(offset).line;
  const fileError = (message: string, line: number): SpecError[] => [new SpecError(message, { file: display, line })];

  const topKeyStarts = new Set<number>();
  if (isMap(doc.contents)) {
    for (const pair of doc.contents.items) {
      const start = isNode(pair.key) ? pair.key.range?.[0] : undefined;
      if (start !== undefined) topKeyStarts.add(start);
    }
  }
  // An id written twice is for loadSpecs to name; a duplicate key inside an entry is still a YAML error.
  const blocking = doc.errors.find((e) => !(e.code === 'DUPLICATE_KEY' && topKeyStarts.has(e.pos[0])));
  if (blocking) {
    const message =
      blocking.code === 'MULTIPLE_DOCS'
        ? 'a specs file must be one YAML document'
        : `invalid YAML: ${blocking.message.split('\n')[0]}`;
    return { specs, errors: fileError(message, lineAt(blocking.pos[0])), warnings };
  }
  if (doc.contents === null) return { specs, errors, warnings };
  if (!isMap(doc.contents)) {
    return { specs, errors: fileError('a specs file must be a mapping of spec id to spec', 1), warnings };
  }

  for (const pair of doc.contents.items as Pair[]) {
    const key = pair.key;
    const keyLine = isNode(key) && key.range ? lineAt(key.range[0]) : 1;
    const id = isScalar(key) ? (key.source ?? String(key.value)) : String(key);
    try {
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
      });
      const notes = isPlainObject(data) ? data.notes : undefined;
      if (notes !== undefined && typeof notes !== 'string') {
        throw new SpecError('notes: must be a string', { file: display, line: lines.notes ?? keyLine, path: 'notes' });
      }
      specs.push({
        id,
        file: absFile,
        relFile,
        frontmatter: validated.frontmatter,
        body: notes ?? '',
        lines,
        line: keyLine,
      });
      warnings.push(...validated.warnings);
    } catch (e) {
      if (e instanceof SpecError) errors.push(e);
      else throw e;
    }
  }
  return { specs, errors, warnings };
}
