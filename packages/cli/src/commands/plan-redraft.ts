import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { DraftSpecResult } from '@smokejumper/ai';
import type { Spec } from '@smokejumper/spec';
import { appendDraftEntries, commitSpecsYaml, draftText, readSpecsYaml, SpecsFileChangedError, type DraftWho, type WrittenDraft } from './plan-write';
import { readRunFile, writeRunFiles } from './run-files';

/**
 * A later `plan --ingest` of one run corrects the drafts it wrote itself (D440, which amends D237). The plan folder of the run
 * holds, for each route, the id of the spec the ingest wrote and a hash of what it wrote: the whole `.md` file, or the lines of
 * the entry in a YAML file. Nothing of this file names a path that is written to: the spec is the one the loader found.
 */

const RECORD_FILE = 'written.json';

export interface WrittenRecord {
  id: string;
  sha256: string;
}

const sha256Of = (text: string): string => createHash('sha256').update(text).digest('hex');
const isMarkdown = (file: string): boolean => file.endsWith('.md');

/**
 * The lines `[start, end)` of the entry `id` of a YAML specs file: from its key to the next line that starts in column 0 (the
 * next key, or a comment over it), without trailing blank lines. null when no line starts with the key, as in a flow mapping.
 */
function entrySpan(lines: readonly string[], id: string): [number, number] | null {
  const name = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const key = new RegExp(`^(${name}|"${name}"|'${name}'):(\\s|$)`);
  const start = lines.findIndex((line) => key.test(line));
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && (lines[end] === '' || /^\s/.test(lines[end] as string))) end++;
  while (end > start + 1 && (lines[end - 1] as string).trim() === '') end--;
  return [start, end];
}

/** The part of the file that is the spec: all of a `.md` file, the lines of its entry in a YAML file. */
function specPart(text: string, file: string, id: string): string | null {
  if (isMarkdown(file)) return text;
  const lines = text.split('\n');
  const span = entrySpan(lines, id);
  return span === null ? null : lines.slice(...span).join('\n');
}

/** What the last ingest of this run wrote, by route; empty when there is no record or it cannot be read, so nothing is replaced. */
export async function readWritten(planDir: string): Promise<Map<string, WrittenRecord>> {
  try {
    const raw = JSON.parse(await readRunFile(planDir, RECORD_FILE)) as Record<string, Partial<WrittenRecord> | null>;
    const entries = Object.entries(raw).filter((e): e is [string, WrittenRecord] => typeof e[1]?.id === 'string' && typeof e[1].sha256 === 'string');
    return new Map(entries);
  } catch {
    return new Map();
  }
}

/** Adds what `written` holds to the record of the run; the reason when it cannot be written. */
export async function recordWritten(planDir: string, root: string, earlier: Map<string, WrittenRecord>, written: readonly WrittenDraft[]): Promise<string | null> {
  const record = new Map(earlier);
  for (const w of written) {
    const read = await readSpecsYaml(join(root, w.file));
    const part = read.text === null ? null : specPart(read.text, w.file, w.id);
    if (part !== null) record.set(w.route, { id: w.id, sha256: sha256Of(part) });
  }
  const result = await writeRunFiles(planDir, '', [[RECORD_FILE, `${JSON.stringify(Object.fromEntries(record), null, 2)}\n`]]);
  return result.ok ? null : result.message;
}

export const NOT_AS_WRITTEN = 'it is not as the last ingest of this run wrote it';

/** A draft of this run that nobody has changed: the spec, and the hash its part of the file had. */
export interface Redraft {
  spec: Spec;
  sha256: string;
}

const holds = (text: string | null, spec: Spec, sha256: string): boolean => {
  const part = text === null ? null : specPart(text, spec.file, spec.id);
  return part !== null && sha256Of(part) === sha256;
};

/** The spec that a new draft may replace, among the ones that cover its route, or why none may be. */
export async function redraftOf(covering: readonly Spec[], record: WrittenRecord | undefined): Promise<Redraft | { why: string }> {
  if (covering.some((s) => s.frontmatter.status !== 'draft')) return { why: 'its status is not draft' };
  // the ingest writes a draft with no flow (D368), so a flow of it is one a person accepted or wrote
  if (covering.some((s) => s.frontmatter.flows.length > 0)) return { why: 'a flow of it was accepted' };
  const [spec, ...others] = covering;
  if (spec === undefined || others.length > 0 || record === undefined || spec.id !== record.id) return { why: NOT_AS_WRITTEN };
  const { text } = await readSpecsYaml(spec.file);
  return holds(text, spec, record.sha256) ? { spec, sha256: record.sha256 } : { why: NOT_AS_WRITTEN };
}

/**
 * Writes `draft` in place of the spec of `replaces`: the whole `.md` file, or the lines of the entry, the rest of the YAML file as
 * it was. null, with nothing written, when the spec was changed since `redraftOf` looked at it.
 * @throws SpecsFileChangedError when the file changes while it is written.
 */
export async function rewriteDraft(args: { baseURL: string; replaces: Redraft; route: string; draft: DraftSpecResult; who: DraftWho; day: string }): Promise<WrittenDraft | null> {
  const { baseURL, route, draft, who, day } = args;
  const { spec, sha256 } = args.replaces;
  const snapshot = await readSpecsYaml(spec.file);
  if (!holds(snapshot.text, spec, sha256)) return null;
  const written: WrittenDraft = { file: join(spec.relFile), route, id: spec.id, format: isMarkdown(spec.file) ? 'md' : 'yaml' };
  if (written.format === 'md') {
    await commitSpecsYaml(snapshot, draftText(baseURL, route, draft, who, day));
    return written;
  }
  const lines = (snapshot.text as string).split('\n');
  const fresh = appendDraftEntries('', [{ id: spec.id, route, draft }], baseURL, who, day, written.file).split('\n');
  const [old, next] = [entrySpan(lines, spec.id), entrySpan(fresh, spec.id)];
  if (old === null || next === null) throw new SpecsFileChangedError(written.file);
  lines.splice(old[0], old[1] - old[0], ...fresh.slice(...next));
  await commitSpecsYaml(snapshot, lines.join('\n'));
  return written;
}
