import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { duplicateFlowIds } from '@smokejumper/ai';
import { redactDeep } from '@smokejumper/core';
import {
  cleanMarkDetail,
  FlowSchema,
  ownerOf,
  parseSpec,
  parseSpecsYaml,
  readMarks,
  refreshSpecMarkdown,
  refreshSpecsYaml,
  ReviewedSchema,
  SpecError,
  specFingerprint,
  withLegend,
  writeMarks,
  CRITICALITIES,
  type FieldMark,
  type FileKind,
  type Spec,
  type SpecFrontmatter,
  type SpecMarks,
  type SpecRefreshPatch,
} from '@smokejumper/spec';
import { z } from 'zod';
import { firstLine, plainLine } from '../text';
import { commitSpecsYaml, readSpecsYaml, SpecsFileChangedError } from './plan-write';
import { notJson, readRunFile } from './run-files';
import { MAX_SPEC_UPDATES, SpecUpdateSchema, UPDATE_FIELDS, type RefreshField } from './spec-refresh-answer';
import { keepsMask, type ProposeWhy, type RefreshChange, type RefreshItem, type RefreshStamp } from './spec-refresh-plan';

/**
 * Spec files and the proposal file (v0.3). The only path a spec write takes is `spec.file`, the path `loadSpecs` gave;
 * a model's text is a value in a patch and nothing else. Every patch passes `redactDeep` here, the one choke point of the
 * review ingest, the `plan --refresh` ingest and `spec accept`.
 */

export type WriteFailure = 'linked-file' | 'write-conflict' | 'cannot-rewrite' | 'write-failed' | 'marked-yours' | 'needs-yes';
/**
 * A refused write. `proposeWhy`: a `needs-yes` that the user's yes can answer with the same patch (`spec accept`): the spec was
 * read signed in, or the patch keeps a mask. The caller turns such a refusal into a proposal, so there is something to accept (D358).
 */
export type WriteResult = { specId: string; written: true } | { specId: string; written: false; reason: WriteFailure; detail: string; proposeWhy?: ProposeWhy };
/**
 * 'refresh': a write with no yes. In the bytes it replaces, the spec must still be a draft, the patch must not set `flows`
 * (a flow is a step a later run performs, so it always needs a yes), and no field it sets may be the user's.
 * 'accept': the user said yes to this edit (`spec accept`); no field, status or flow is refused.
 * In both modes the spec in those bytes must still be the one the item was made from (`base`).
 */
export type WriteMode = 'refresh' | 'accept';

/**
 * How a write is made. In mode 'refresh' the write also refuses (`needs-yes`) a spec that has `auth` in the bytes it replaces,
 * a patch that keeps a mask beside a change (`keepsMask`, judged on the redacted patch), and any patch when `signedIn` is true:
 * the pages were read with a header, basic auth or a sign-in of the run (D355, D356, D357). `signedIn` is ignored in mode 'accept',
 * which is a yes.
 */
export interface WriteHow {
  mode: WriteMode;
  stamp: RefreshStamp;
  signedIn?: boolean;
}

/**
 * One spec and what to write to it. `base`: the fingerprint of the spec the patch was made from (a plan's `base`, a
 * proposal's); default the fingerprint of `spec`, the spec the caller loaded. A write is refused with `write-conflict`
 * when the spec in the file now fingerprints differently (comments are not part of a fingerprint).
 */
export interface RefreshWrite {
  spec: Spec;
  patch: SpecRefreshPatch;
  base?: string;
}
type Entry = RefreshWrite;

const kindOf = (file: string): FileKind | undefined => (/\.md$/.test(file) ? 'md' : /\.ya?ml$/.test(file) ? 'yaml' : undefined);
const failed = (specId: string, reason: WriteFailure, detail: string): WriteResult => ({ specId, written: false, reason, detail });
const messageOf = (e: unknown): string => plainLine(firstLine(e instanceof Error ? e.message : String(e)));
const isEmptyList = (v: unknown): boolean => Array.isArray(v) && v.length === 0;

/** The fields a patch sets that a person may own. `reviewed` is the stamp, and a key outside the refresh set is left to the transform, which refuses it. */
const fieldsOf = (patch: SpecRefreshPatch): RefreshField[] => UPDATE_FIELDS.filter((field) => patch[field] !== undefined);

/**
 * The spec the text holds now, read as the spec parser reads it: its status and fields (who owns a field, whether it is
 * still a draft) and its fingerprint (whether it is still the spec the item was made from).
 * `null`: the file parses and has no such entry (the transform refuses it with its own message). `undefined`: the text,
 * or that entry, does not parse; nothing is written then.
 */
function parsedSpec(text: string, kind: FileKind, file: string, id: string): Pick<Spec, 'frontmatter' | 'body'> | null | undefined {
  try {
    if (kind === 'md') return parseSpec(text, file, dirname(file)).spec;
    const parsed = parseSpecsYaml(text, file, dirname(file));
    const found = parsed.specs.find((s) => s.id === id);
    if (found !== undefined) return found;
    return parsed.errors.length === 0 ? null : undefined;
  } catch {
    return undefined;
  }
}

function hasValue(frontmatter: SpecFrontmatter | null, field: RefreshField): boolean {
  if (frontmatter === null) return false;
  const value = frontmatter[field];
  return value !== undefined && !isEmptyList(value);
}

/** 80 (the length of a mark detail) less `, 2026-12-19, accepted` (22), rounded down. */
const MAX_WHO_CHARS = 50;

/** The mark a field gets (see the rules of `writeSpecRefresh`). */
function markFor(mode: WriteMode, stamp: RefreshStamp, old: FieldMark | undefined): FieldMark {
  // a mark detail is cut at 80 characters: the name is cut first so that the date and the word `accepted` after it stay
  const who = Array.from(cleanMarkDetail(stamp.harness ?? stamp.model ?? 'an agent')).slice(0, MAX_WHO_CHARS).join('').trimEnd() || 'an agent';
  if (mode === 'refresh') return { source: 'ai', detail: `${who}, ${stamp.at}` };
  if (old?.source === 'you') return { source: 'you', detail: `accepted an AI proposal, ${stamp.at}` };
  return { source: 'ai', detail: `${who}, ${stamp.at}, accepted` };
}

/** Why a refresh may not write a change, and, when it is proposed instead, why. */
interface Refusal {
  reason: WriteFailure;
  detail: string;
  proposeWhy?: ProposeWhy;
}

const refusing = (reason: WriteFailure, detail: string, proposeWhy?: ProposeWhy): Refusal => ({ reason, detail, ...(proposeWhy === undefined ? {} : { proposeWhy }) });

/** The refusals of a refresh, which changes a draft that was read signed out and no field the user owns; null when the change is a plain refresh. */
function refreshRefusal(
  now: Exclude<ReturnType<typeof parsedSpec>, undefined>,
  spec: Entry['spec'],
  patch: Entry['patch'],
  fields: ReturnType<typeof fieldsOf>,
  marks: ReturnType<typeof readMarks>,
  how: WriteHow,
): Refusal | null {
  if (now !== null && now.frontmatter.status !== 'draft') {
    return refusing('needs-yes', `${spec.id} is ${now.frontmatter.status} now; a refresh changes a draft only, so this change needs the yes of \`spec accept\``);
  }
  // a page read signed in may show the account's data (D355, D356): the plan proposes it, and the writer refuses it as well
  if (how.signedIn === true || now?.frontmatter.auth !== undefined) {
    return refusing('needs-yes', `${spec.id} was read signed in (the spec has auth, or the run signed in); a refresh does not write it, so this change needs the yes of \`spec accept\``, 'auth');
  }
  // the patch is redacted above, so this is the text that would be written: a kept mask would replace the real secret (D357)
  if (now !== null && keepsMask(now.frontmatter, fields.map((field) => patch[field]))) {
    return refusing('needs-yes', `${spec.id} keeps a masked value, and writing it replaces the real value with the mask; a refresh does not write it, so this change needs the yes of \`spec accept\``, 'masked');
  }
  const yours = fields.filter((field) => ownerOf(marks[field], hasValue(now?.frontmatter ?? null, field)) === 'user');
  if (yours.length > 0) {
    const list = yours.join(' and ');
    return refusing('marked-yours', `${list} ${yours.length > 1 ? 'are' : 'is'} marked as yours, or has no mark; a refresh does not change ${yours.length > 1 ? 'them' : 'it'}`);
  }
  return null;
}

type Applied = { ok: true; text: string } | { ok: false; result: WriteResult };

/** One item applied to the running text of its file; the text is returned only when every step succeeded. */
function applyItem(text: string, kind: FileKind, entry: Entry, how: WriteHow): Applied {
  const { spec } = entry;
  const { file } = spec;
  const patch = redactDeep(entry.patch);
  const stamp = redactDeep(how.stamp);
  const fields = fieldsOf(patch);
  const marks = readMarks(text, kind, spec.id);
  const refuse = (reason: WriteFailure, detail: string, proposeWhy?: ProposeWhy): Applied => ({
    ok: false,
    result: { ...failed(spec.id, reason, detail), ...(proposeWhy === undefined ? {} : { proposeWhy }) },
  });
  if (how.mode === 'refresh' && patch.flows !== undefined) {
    return refuse('needs-yes', 'a refresh does not write flows; a flow is a step a later run performs, so a change to it needs the yes of `spec accept`');
  }
  // the spec as the bytes hold it now, not as the caller loaded it: what was planned from can have changed since
  const now = parsedSpec(text, kind, file, spec.id);
  if (now === undefined) return refuse('write-conflict', `${entry.spec.relFile} does not parse any more; nothing was written`);
  const refusal = how.mode === 'refresh' ? refreshRefusal(now, spec, patch, fields, marks, how) : null;
  if (refusal !== null) return refuse(refusal.reason, refusal.detail, refusal.proposeWhy);
  // `null`: the file has no such entry, and the transform below refuses it with its own message
  if (now !== null && specFingerprint(now) !== (entry.base ?? specFingerprint(spec))) {
    return refuse('write-conflict', `${spec.id} is not what the change was made from; nothing was written`);
  }
  try {
    const refreshed = kind === 'md' ? refreshSpecMarkdown(text, patch, file) : refreshSpecsYaml(text, spec.id, patch, file);
    const toMark: SpecMarks = {};
    for (const field of fields) {
      if (!isEmptyList(patch[field])) toMark[field] = markFor(how.mode, stamp, marks[field]);
    }
    return { ok: true, text: writeMarks(refreshed, kind, toMark, file, kind === 'md' ? undefined : spec.id) };
  } catch (e) {
    if (e instanceof SpecError) return { ok: false, result: failed(spec.id, 'cannot-rewrite', messageOf(e)) };
    throw e;
  }
}

/** Every item of one file, in order: checked, patched on one read of the text, and replaced once. Never throws for a file it could not write. */
async function writeOneFile(entries: readonly Entry[], how: WriteHow, io: { commit: typeof commitSpecsYaml }): Promise<WriteResult[]> {
  const [first] = entries;
  if (first === undefined) return [];
  const { file, relFile } = first.spec;
  const all = (reason: WriteFailure, detail: string): WriteResult[] => entries.map((e) => failed(e.spec.id, reason, detail));
  const kind = kindOf(file);
  if (kind === undefined) return all('cannot-rewrite', `${relFile} is not a .md, .yaml or .yml spec file`);
  try {
    const info = await lstat(file);
    if (!info.isFile()) {
      return all('linked-file', `${relFile} is ${info.isSymbolicLink() ? 'a symbolic link' : 'not a regular file'}; smokejumper does not write through it`);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return all('write-conflict', `${relFile} is gone since the specs were loaded; nothing was written`);
    return all('write-failed', messageOf(e));
  }
  let snapshot: Awaited<ReturnType<typeof readSpecsYaml>>;
  try {
    snapshot = await readSpecsYaml(file);
  } catch (e) {
    return all('write-failed', messageOf(e));
  }
  if (snapshot.text === null) return all('write-conflict', `${relFile} is gone since the specs were loaded; nothing was written`);

  let working = snapshot.text;
  const results = entries.map((entry): WriteResult => {
    const applied = applyItem(working, kind, entry, how);
    if (!applied.ok) return applied.result;
    working = applied.text;
    return { specId: entry.spec.id, written: true };
  });
  if (!results.some((r) => r.written)) return results;
  const unwritten = (reason: WriteFailure, detail: string): WriteResult[] => results.map((r) => (r.written ? failed(r.specId, reason, detail) : r));

  let next: string;
  try {
    next = withLegend(working, kind, file);
  } catch (e) {
    if (e instanceof SpecError) return unwritten('cannot-rewrite', messageOf(e));
    throw e;
  }
  if (next === snapshot.text) return results;
  try {
    await io.commit(snapshot, next);
  } catch (e) {
    return e instanceof SpecsFileChangedError ? unwritten('write-conflict', messageOf(e)) : unwritten('write-failed', messageOf(e));
  }
  return results;
}

/**
 * Applies each patch to its spec's file. One file is read once, patched for all its specs and replaced once. Never throws for a file it could not write.
 * `io.commit` is the one seam: a test passes a function that changes the file and then calls the real `commitSpecsYaml`.
 */
export async function writeSpecRefresh(
  items: readonly RefreshWrite[],
  how: WriteHow,
  io: { commit: typeof commitSpecsYaml } = { commit: commitSpecsYaml },
): Promise<WriteResult[]> {
  const byFile = new Map<string, Array<{ index: number; entry: Entry }>>();
  items.forEach((entry, index) => byFile.set(entry.spec.file, [...(byFile.get(entry.spec.file) ?? []), { index, entry }]));
  const results: WriteResult[] = new Array<WriteResult>(items.length);
  for (const group of byFile.values()) {
    const written = await writeOneFile(group.map((g) => g.entry), how, io);
    group.forEach((g, i) => {
      results[g.index] = written[i] as WriteResult;
    });
  }
  return results;
}

/**
 * The `# from:` marks of each spec, by spec id, read from the spec files as they are now (one read per file; a file that
 * cannot be read, or is a link, gives no marks, so every field of it reads as the user's).
 */
export async function readSpecMarks(specs: readonly Spec[]): Promise<Map<string, SpecMarks>> {
  const byFile = new Map<string, Spec[]>();
  for (const spec of specs) byFile.set(spec.file, [...(byFile.get(spec.file) ?? []), spec]);
  const marks = new Map<string, SpecMarks>();
  for (const [file, group] of byFile) {
    const kind = kindOf(file);
    let text: string | null = null;
    try {
      if (kind !== undefined && (await lstat(file)).isFile()) text = (await readSpecsYaml(file)).text;
    } catch {
      text = null;
    }
    for (const spec of group) marks.set(spec.id, text === null || kind === undefined ? {} : readMarks(text, kind, spec.id));
  }
  return marks;
}

// ---- the proposal file -------------------------------------------------------------------------------------------

export const PROPOSALS_FILE = 'spec-proposals.json';

export interface SpecProposal {
  specId: string;
  relFile: string;
  status: 'draft' | 'approved';
  why: ProposeWhy;
  yours?: RefreshField[];
  base: string;
  changes: RefreshChange[];
  /**
   * Who proposed it and when, only when that is not the stamp of the file: a review that is ingested into a run keeps the flow
   * proposals another command wrote (`run --changed`, `plan`), and they stay attributed to their own writer. Absent: the file's stamp.
   */
  stamp?: RefreshStamp;
}
/** Proposals in the order of their spec ids: the order of the file, and the order that decides which fit under the cap. */
export const bySpecId = (a: SpecProposal, b: SpecProposal): number => (a.specId < b.specId ? -1 : a.specId > b.specId ? 1 : 0);
export interface SpecProposalsFile {
  schemaVersion: 1;
  source: 'review' | 'plan';
  stamp: RefreshStamp;
  proposals: SpecProposal[];
}

const cleanStamp = (stamp: RefreshStamp): RefreshStamp => ({
  at: stamp.at,
  ...(stamp.model === undefined ? {} : { model: stamp.model }),
  ...(stamp.harness === undefined ? {} : { harness: stamp.harness }),
});

/** JSON-clean copy of a value: no `undefined` keys, so a value is the same before and after a write and a read. */
const plain = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/** The `propose` items, of a draft and of an approved spec alike, by spec id; a secret shape in a value is redacted. */
export function proposalsFileOf(source: 'review' | 'plan', stamp: RefreshStamp, items: readonly RefreshItem[]): SpecProposalsFile {
  const proposals = items
    .filter((item) => item.outcome === 'propose' && item.why !== undefined)
    .map((item): SpecProposal => ({
      specId: item.specId,
      relFile: item.relFile,
      status: item.status,
      why: item.why as ProposeWhy,
      ...(item.yours === undefined ? {} : { yours: [...item.yours] }),
      base: item.base,
      changes: plain(item.changes),
    }))
    .sort((a, b) => (a.specId < b.specId ? -1 : a.specId > b.specId ? 1 : 0));
  return redactDeep({ schemaVersion: 1, source, stamp: cleanStamp(stamp), proposals });
}

/** JSON, 2 spaces, a newline at the end. */
export const proposalsText = (file: SpecProposalsFile): string => `${JSON.stringify(file, null, 2)}\n`;

// What a proposal may hold. `after` is checked by the member schemas of `SpecUpdateSchema` (so a hand-edited file cannot
// carry a purpose over the planner's limit or an unknown field); `before` is the value the spec holds, so it only has the
// shape of one (a purpose a person wrote may be longer than the planner allows).
const member = SpecUpdateSchema.shape;
const FlowsAfter = member.flows.unwrap().superRefine((flows, ctx) => {
  for (const { index, id } of duplicateFlowIds(flows)) ctx.addIssue({ code: 'custom', path: [index, 'id'], message: `duplicate flow id "${id}"` });
});
const change = <F extends RefreshField, A extends z.ZodType, B extends z.ZodType>(field: F, after: A, before: B) =>
  z.strictObject({ field: z.literal(field), before: before.optional(), after });
const ChangeSchema = z.discriminatedUnion('field', [
  change('purpose', member.purpose.unwrap(), z.string()),
  change('summary', member.summary.unwrap(), z.string()),
  change('flows', FlowsAfter, z.array(FlowSchema)),
  change('invariants', member.invariants.unwrap(), z.array(z.string())),
  change('criticality', member.criticality.unwrap(), z.enum(CRITICALITIES)),
  change('tags', member.tags.unwrap(), z.array(z.string())),
]);

const MAX_NAME_CHARS = 500;
/** A name that is printed later: one line of at most 500 characters, no control character. */
const nameSchema = z
  .string()
  .min(1)
  .max(MAX_NAME_CHARS)
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'must not contain control characters');

const ProposalSchema = z.strictObject({
  specId: nameSchema,
  relFile: nameSchema,
  status: z.enum(['draft', 'approved']),
  why: z.enum(['approved', 'yours', 'flows', 'auth', 'masked']),
  yours: z.array(z.enum(UPDATE_FIELDS)).max(UPDATE_FIELDS.length).optional(),
  base: z.string().regex(/^[0-9a-f]{64}$/, 'a base is 64 lowercase hex characters'),
  changes: z.array(ChangeSchema).min(1).max(UPDATE_FIELDS.length),
  stamp: ReviewedSchema.strict().optional(),
});

const ProposalsFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  source: z.enum(['review', 'plan']),
  stamp: ReviewedSchema.strict(),
  proposals: z
    .array(ProposalSchema)
    .max(MAX_SPEC_UPDATES)
    .superRefine((proposals, ctx) => {
      const seen = new Set<string>();
      proposals.forEach((proposal, i) => {
        if (seen.has(proposal.specId)) ctx.addIssue({ code: 'custom', path: [i, 'specId'], message: 'a second proposal for one spec' });
        seen.add(proposal.specId);
      });
    }),
});

/**
 * The proposals of a run: `readRunFile` (a regular file inside the run, at most 20 MB, never through a link), `JSON.parse`,
 * a closed schema, then `redactDeep`. The file may be a downloaded artifact or a hand edit, so a missing file, a link, bad JSON
 * or a shape problem is `{ error }` with one line, and no value of the file is used before it passed the schema.
 */
export async function readProposals(runDir: string): Promise<SpecProposalsFile | { error: string }> {
  const shown = plainLine(join(runDir, PROPOSALS_FILE));
  let raw: string;
  try {
    raw = await readRunFile(runDir, PROPOSALS_FILE);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { error: `no ${PROPOSALS_FILE} in ${plainLine(runDir)}` };
    return { error: `cannot read ${shown}: ${messageOf(e)}` };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    return { error: `${shown} ${notJson(raw, e)}` };
  }
  const parsed = ProposalsFileSchema.safeParse(json);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const path = (issue?.path ?? []).map(String);
    const keys = issue?.code === 'unrecognized_keys' ? issue.keys : [];
    const where = [...path, ...keys].join('.') || '(root)';
    return { error: plainLine(`${shown} does not match its schema: ${where}: ${issue?.message ?? 'invalid'}`) };
  }
  return redactDeep(parsed.data) as SpecProposalsFile;
}

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => [key, canonical(record[key])]),
  );
};

/** The stamp of a proposal: its own when another command wrote it into a file of another stamp, else the file's. */
export const stampOf = (file: SpecProposalsFile, proposal: SpecProposal): RefreshStamp => proposal.stamp ?? file.stamp;

/** sha256 (hex) of a canonical JSON of `{ specId, base, changes, stamp }`. Always computed, never stored. */
export function proposalDigest(file: SpecProposalsFile, proposal: SpecProposal): string {
  const { specId, base, changes } = proposal;
  return createHash('sha256').update(JSON.stringify(canonical({ specId, base, changes, stamp: stampOf(file, proposal) }))).digest('hex');
}

/** The `after` of each change, plus the stamp as `reviewed`. */
export function patchOf(file: SpecProposalsFile, proposal: SpecProposal): SpecRefreshPatch {
  return { ...Object.fromEntries(proposal.changes.map((c) => [c.field, c.after])), reviewed: cleanStamp(stampOf(file, proposal)) };
}
