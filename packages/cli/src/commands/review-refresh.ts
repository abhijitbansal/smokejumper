import { constants } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { hasHttpAccess, redactText } from '@smokejumper/core';
import { applyEnvHeaders, loadSpecs, ownerOf, type ResolvedConfig, type Spec } from '@smokejumper/spec';
import { z } from 'zod';
import type { Io } from '../io';
import { startedAs } from '../next-steps/launcher';
import { loadProjectConfig } from '../project-config';
import { firstLine, plainLine } from '../text';
import { anySpecSignsIn, shellQuote } from './review-pack';
import { readRunFile } from './run-files';
import type { GlobalOptions } from './shared';
import { MAX_SPEC_UPDATES, OfferedSpecSchema, type OfferedSpec, type RefreshField, type SpecUpdate } from './spec-refresh-answer';
import { planRefresh, reviewDay, type RefreshItem, type RefreshStamp } from './spec-refresh-plan';
import { bySpecId, PROPOSALS_FILE, proposalsFileOf, proposalsText, readProposals, readSpecMarks, writeSpecRefresh, type SpecProposal, type WriteFailure } from './spec-refresh-write';

/**
 * The spec refresh of `review --ingest` (v0.3, D332). The answer's `specUpdates` were validated against the specs the pack
 * offered before this runs; what is checked here is the project (the pack must be of this one), what each update does
 * (`planRefresh`) and, for a draft whose changed fields are the tool's, the guarded write (`writeSpecRefresh`, mode 'refresh',
 * which refuses flows, a spec that is no longer a draft and a spec that is no longer the one the pack saw). The only path
 * a spec write takes is the `file` of a spec `loadSpecs` returned: nothing of the answer is a path.
 */

/** What the ingest reads back from `review/pack.json` for the refresh: the specs the pack offered and the project it was built for. */
export interface PackedRefresh {
  refreshable: OfferedSpec[];
  project?: { configPath: string; specsDir: string };
  /** the pack was built for pages read with a header, basic auth or a sign-in of the run (D356): every update is a proposal */
  access?: true;
}

/** Whether a config sends a header or basic auth to the site: the config's `http`, with `SMOKEJUMPER_HEADERS` of `env` (D154, D356). */
export function configSignsIn(config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): boolean {
  return hasHttpAccess(applyEnvHeaders(config, env).http);
}

const PackedProjectSchema = z.strictObject({ configPath: z.string(), specsDir: z.string() });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `refreshable` and `project` of `<run>/review/pack.json`. The file may be a downloaded artifact or a hand edit, so both are
 * checked against closed schemas: a list with one bad item, a pack of another tool version or a missing key is no list (`[]`,
 * so every update is refused with "this pack offers no specs to refresh"), never a partly trusted one.
 */
export async function readPackedRefresh(runDir: string): Promise<PackedRefresh> {
  const none: PackedRefresh = { refreshable: [] };
  let pack: unknown;
  try {
    pack = JSON.parse(await readRunFile(runDir, join('review', 'pack.json')));
  } catch {
    return none;
  }
  if (!isRecord(pack)) return none;
  const list = z.array(OfferedSpecSchema).safeParse(pack.refreshable);
  if (!list.success || list.data.length === 0) return none;
  const project = PackedProjectSchema.safeParse(pack.project);
  return { refreshable: list.data, ...(project.success ? { project: project.data } : {}), ...(pack.access === true ? { access: true as const } : {}) };
}

const OTHER_PROJECT = (where: string): string => `this pack was built for another project (${where})`;
const UNLOADABLE = "the project's specs could not be loaded";
const MISSING = 'the pack offered this spec and the project has no spec with that id now';
const NOT_DATE_WARNING = "warning: the run's start time is not a date; reviewed.at is today's date\n";

/** The specs of the project the command runs in, when it is the project the pack was built for; else why not (one line, no secret). */
async function currentProject(packed: PackedRefresh, io: Io, options: GlobalOptions): Promise<{ specs: Spec[]; access: boolean } | { problem: string }> {
  const { project } = packed;
  const where = plainLine(project?.configPath ?? 'none recorded');
  if (project === undefined) return { problem: OTHER_PROJECT(where) };
  try {
    const { config } = await loadProjectConfig(io, options);
    // the config file, then the specs folder, as `plan --ingest` compares them
    if (config === null || (config.file ?? '') !== project.configPath) return { problem: OTHER_PROJECT(where) };
    const specsDir = resolve(config.root, config.specsDir);
    if (specsDir !== project.specsDir) return { problem: OTHER_PROJECT(where) };
    const loaded = await loadSpecs(specsDir, config.root);
    if (loaded.errors.length > 0) io.err(`warning: ${loaded.errors.length} spec file(s) in ${plainLine(config.specsDir)} are invalid and were not read: they are not refreshed\n`);
    return { specs: loaded.specs, access: configSignsIn(config, io.env) };
  } catch (e) {
    io.err(`warning: spec refresh skipped: ${plainLine(redactText(firstLine((e as Error).message)))}\n`);
    return { problem: UNLOADABLE };
  }
}

const valueOf = (spec: Spec, field: RefreshField): boolean => {
  const value = spec.frontmatter[field];
  return value !== undefined && !(Array.isArray(value) && value.length === 0);
};

/** The fields of an item that are the user's in the file as it is now, for an update the write refused as `marked-yours`; all its fields when a race leaves none. */
async function yoursNow(spec: Spec, item: RefreshItem): Promise<RefreshField[]> {
  const fields = item.changes.map((c) => c.field);
  const marks = (await readSpecMarks([spec])).get(spec.id);
  const yours = fields.filter((field) => ownerOf(marks?.[field], valueOf(spec, field)) === 'user');
  return yours.length > 0 ? yours : fields;
}

const fieldList = (item: RefreshItem): string => item.changes.map((c) => c.field).join(', ');

/** Why a write was refused or failed, as the sentence of the stderr line. */
function notRefreshed(reason: WriteFailure, detail: string, rerun: string): string {
  switch (reason) {
    case 'write-conflict':
      return `the spec changed since the pack was built; ${rerun}`;
    case 'needs-yes':
      return `${detail}; ${rerun}`;
    case 'linked-file':
      return detail;
    case 'cannot-rewrite':
      return `the spec file cannot be rewritten without losing text: ${detail}`;
    case 'marked-yours':
      return detail;
    case 'write-failed':
      return `the spec file could not be written: ${detail}`;
  }
}

interface Context {
  rerun: string;
  show: string;
}

/** The stderr text of an item that was not written by this ingest: a proposal, an update that changes nothing, or one that was skipped. */
function describe(item: RefreshItem, ctx: Context): string {
  if (item.outcome === 'unchanged') return 'already up to date';
  if (item.outcome === 'skipped') return `not refreshed: ${item.reason === 'missing' ? MISSING : `the spec changed since the pack was built; ${ctx.rerun}`}`;
  const fields = fieldList(item);
  if (item.why === 'approved') return `proposal for an approved spec (${fields}); ${ctx.show}`;
  if (item.why === 'masked') return `proposal (${fields}): it keeps a masked value, and accepting it writes the mask in place of the real value; ${ctx.show}`;
  if (item.why === 'auth') return `proposal (${fields}): its page was read signed in (the spec or the run signs in), so its text may quote the account, and every change needs your yes; ${ctx.show}`;
  if (item.why === 'flows') return `proposal (${fields}): it changes the flows, and a flow change always needs your yes; ${ctx.show}`;
  const yours = (item.yours ?? []).join(' and ');
  return `proposal (${fields}): ${yours} ${(item.yours ?? []).length > 1 ? 'are' : 'is'} marked as yours (# from: you, or no mark); ${ctx.show}`;
}

export interface RefreshInput {
  /** the run folder: where `spec-proposals.json` goes and what `spec proposals` is asked about */
  dir: string;
  /** when the pages the model read were read: `run.startedAt` of a review, `packedAt` of a `plan --refresh` pack; its UTC day dates `reviewed.at` */
  evidenceAt: string;
  /** which ingest this is: it names the command to run again, and `source` of `spec-proposals.json` */
  source: 'review' | 'plan';
  packed: PackedRefresh;
  /** the specs of the project, when the caller has already checked that the pack is of it (`plan --ingest` does, and exits 2 otherwise) */
  specs?: readonly Spec[];
  /** the caller knows the pages were read signed in: the run's `safety`, or the config of a `specs` the caller loaded sends a header or basic auth (D356) */
  access?: boolean;
  /** the ids of the specs whose pages the model read (the run's pages, the pack's offer): the pages were read signed in when one of them has `auth` now (D358) */
  readSpecIds?: readonly string[];
  updates: SpecUpdate[];
  reviewer: { model?: string | undefined; harness?: string | undefined };
  io: Io;
  options: GlobalOptions;
}

/** The sentence that tells the user how to get a fresh pack when a spec changed since the pack was built. */
const rerunOf = (started: string, source: RefreshInput['source'], dir: string): string => (source === 'review' ? `run ${started} review ${shellQuote(dir)} again` : `run ${started} plan --refresh again`);

/** `proposals`: the text of `spec-proposals.json` (`null` when the pack offered no spec); `changed`: the spec files this ingest rewrote, as the project names them. */
export interface RefreshOutcome {
  proposals: string | null;
  changed: string[];
  /** how many edits of this answer are proposals now; absent when it had none to look at */
  proposed?: number;
}

const MAX_NAMED_SPECS = 5;

/** `spec a, b, c, d, e, and 3 more` for a line of a warning. */
function namedSpecs(ids: readonly string[]): string {
  const named = ids.slice(0, MAX_NAMED_SPECS).map(plainLine).join(', ');
  const more = ids.length - MAX_NAMED_SPECS;
  return `spec ${named}${more > 0 ? `, and ${more} more` : ''}`;
}

const MAX_KEPT_COPIES = 99;

/**
 * Copies the proposals file that could not be read to `spec-proposals.json.unreadable` (`-2`, `-3`, ... when that name is taken),
 * so the ingest that replaces the file does not destroy it. `readRunFile` first: a link, a file that is not a regular file and
 * one over 20 MB are not copied. The name of the copy, or null when it could not be made.
 */
async function keepUnreadable(dir: string): Promise<string | null> {
  try {
    await readRunFile(dir, PROPOSALS_FILE);
  } catch {
    return null;
  }
  for (let n = 1; n <= MAX_KEPT_COPIES; n += 1) {
    const name = n === 1 ? `${PROPOSALS_FILE}.unreadable` : `${PROPOSALS_FILE}.unreadable-${n}`;
    try {
      await copyFile(join(dir, PROPOSALS_FILE), join(dir, name), constants.COPYFILE_EXCL);
      return name;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return null;
    }
  }
  return null;
}

/**
 * What was in `spec-proposals.json` before a review ingest that another command wrote, each with the stamp of its own writer.
 * A file that is missing has nothing to keep. A file that is there and cannot be read (bad JSON, a hand edit that broke the
 * schema, a permission) is still replaced, so the review is stored, but it is named in a warning and kept beside the new one (R10, D372).
 */
async function proposalsOfOtherCommands(dir: string, io: Io): Promise<SpecProposal[]> {
  const earlier = await readProposals(dir);
  if ('error' in earlier) {
    if (!earlier.error.startsWith(`no ${PROPOSALS_FILE} in`)) {
      const kept = await keepUnreadable(dir);
      io.err(`warning: ${PROPOSALS_FILE} could not be read (${plainLine(firstLine(earlier.error))}); this review replaced it; ${kept === null ? 'the old file could not be kept' : `the old file is kept as ${kept}`}\n`);
    }
    return [];
  }
  return earlier.proposals.filter((p) => p.stamp !== undefined || earlier.source !== 'review').map((p) => ({ ...p, stamp: p.stamp ?? earlier.stamp }));
}

/**
 * What a review leaves in a proposals file that already holds the proposals of another command: at most `MAX_SPEC_UPDATES`. A
 * proposal of the review for a spec that has a kept one takes its place, so it never needs room and is always written; a proposal
 * for another spec needs a free place, in the order of spec ids, and is left out when there is none. A kept proposal is never
 * removed for one that is then left out, so `leftOut` and the replaced specs never name the same spec.
 */
function fitReviewProposals(kept: readonly SpecProposal[], fresh: readonly SpecProposal[]): { all: SpecProposal[]; leftOut: string[] } {
  const keptIds = new Set(kept.map((p) => p.specId));
  const taken: SpecProposal[] = [];
  const leftOut: string[] = [];
  let count = kept.length;
  for (const p of [...fresh].sort(bySpecId)) {
    if (keptIds.has(p.specId)) taken.push(p);
    else if (count < MAX_SPEC_UPDATES) {
      taken.push(p);
      count += 1;
    } else leftOut.push(p.specId);
  }
  const replaced = new Set(taken.map((p) => p.specId));
  return { all: [...kept.filter((p) => !replaced.has(p.specId)), ...taken].sort(bySpecId), leftOut };
}

/**
 * The text of `spec-proposals.json` after an ingest. A review keeps the proposals that another command wrote into the run (the
 * flows of the drafts of `run --changed`, D372), each with the stamp of its writer, and replaces the ones an earlier review
 * wrote; a proposal of this review for a spec that already has one of another command replaces it, and the file never holds more
 * than `MAX_SPEC_UPDATES`, so the proposals of this review that do not fit are left out. Both are named on stderr. A `plan --ingest`
 * of a refresh pack writes its own run folder whole.
 */
async function proposalsAfter(input: RefreshInput, stamp: RefreshStamp, items: readonly RefreshItem[]): Promise<string> {
  const fresh = proposalsFileOf(input.source, stamp, items);
  if (input.source !== 'review') return proposalsText(fresh);
  const kept = await proposalsOfOtherCommands(input.dir, input.io);
  if (kept.length === 0) return proposalsText(fresh);
  const own = new Set(fresh.proposals.map((p) => p.specId));
  const replaced = kept.filter((p) => own.has(p.specId)).map((p) => p.specId);
  const { all, leftOut } = fitReviewProposals(kept, fresh.proposals);
  if (replaced.length > 0) {
    const one = replaced.length === 1;
    input.io.err(`warning: ${PROPOSALS_FILE} already had ${one ? 'a proposal' : 'proposals'} of another command for the same ${one ? 'spec' : 'specs'}; this review replaced ${one ? 'it' : 'them'} (${namedSpecs(replaced)})\n`);
  }
  if (leftOut.length > 0) {
    const one = leftOut.length === 1;
    input.io.err(`warning: ${PROPOSALS_FILE} holds at most ${MAX_SPEC_UPDATES} proposals; ${one ? '1 proposal' : `${leftOut.length} proposals`} of this review ${one ? 'was' : 'were'} left out (${namedSpecs(leftOut)})\n`);
  }
  return proposalsText({ ...fresh, proposals: all });
}

/** What became of each item once the writes were tried: the line to say, the files that changed and the items as they stand (a write that found a field now the user's becomes a proposal). */
async function settleItems(
  items: readonly RefreshItem[],
  doWrite: readonly RefreshItem[],
  results: Awaited<ReturnType<typeof writeSpecRefresh>>,
  specs: ReadonlyMap<string, Spec>,
  ctx: Context,
): Promise<{ lines: Map<RefreshItem, string>; changed: string[]; finals: RefreshItem[] }> {
  const lines = new Map<RefreshItem, string>();
  const changed: string[] = [];
  const finals: RefreshItem[] = [];
  for (const item of items) {
    const at = doWrite.indexOf(item);
    const result = at < 0 ? undefined : results[at];
    if (result === undefined) {
      lines.set(item, describe(item, ctx));
      finals.push(item);
    } else if (result.written) {
      lines.set(item, `refreshed ${fieldList(item)} (draft, ${plainLine(item.relFile)})`);
      if (!changed.includes(item.relFile)) changed.push(item.relFile);
      finals.push(item);
    } else if (result.reason === 'marked-yours') {
      // a field became the user's between the plan and the write: not lost, it is proposed against the file as it is (this write did not touch it)
      const proposed: RefreshItem = { ...item, outcome: 'propose', why: 'yours', yours: await yoursNow(specs.get(item.specId) as Spec, item) };
      lines.set(item, describe(proposed, ctx));
      finals.push(proposed);
    } else if (result.reason === 'needs-yes' && result.proposeWhy !== undefined) {
      // the file now holds `auth` or a secret that the plan did not see: the same patch is proposed, so `spec accept` has it (D358)
      const proposed: RefreshItem = { ...item, outcome: 'propose', why: result.proposeWhy };
      lines.set(item, describe(proposed, ctx));
      finals.push(proposed);
    } else {
      lines.set(item, `not refreshed: ${notRefreshed(result.reason, result.detail, ctx.rerun)}`);
      finals.push(item);
    }
  }
  return { lines, changed, finals };
}

/**
 * Applies the validated `specUpdates` of an answer: writes the drafts whose changed fields are the tool's, proposes the rest,
 * prints one line per update on stderr, then the line of the files that changed, and returns the text of `spec-proposals.json`
 * for the ingest to write with the report (`null` when the pack offered no spec: there is no proposal file then) and the files
 * it changed. All of it is printed before the page is rendered, so a later failure still leaves the user told. A spec that cannot be refreshed is a line, never an
 * error: the review is stored whatever happened here. `plan --ingest` of a refresh pack (D333) calls it the same way.
 */
export async function refreshSpecs(input: RefreshInput): Promise<RefreshOutcome> {
  const { dir, source, packed, updates, reviewer, io, options } = input;
  const proposalsOnly = (stamp: RefreshStamp, items: readonly RefreshItem[]): Promise<string> => proposalsAfter(input, stamp, items);
  if (packed.refreshable.length === 0) return { proposals: null, changed: [] };
  const day = reviewDay(input.evidenceAt);
  if (day === null && updates.length > 0) io.err(NOT_DATE_WARNING);
  const stamp: RefreshStamp = {
    at: day ?? new Date().toISOString().slice(0, 10),
    ...(reviewer.model === undefined ? {} : { model: reviewer.model }),
    ...(reviewer.harness === undefined ? {} : { harness: reviewer.harness }),
  };
  if (updates.length === 0) return { proposals: await proposalsOnly(stamp, []), changed: [] };

  const started = await startedAs(io);
  const ctx: Context = { rerun: rerunOf(started, source, dir), show: `show it with: ${started} spec proposals ${shellQuote(dir)}` };
  const say = (id: string, text: string): void => void io.err(`spec ${plainLine(id)}: ${text}\n`);
  const project = input.specs === undefined ? await currentProject(packed, io, options) : { specs: [...input.specs], access: false };
  if ('problem' in project) {
    for (const update of updates) say(update.specId, `not refreshed: ${project.problem}`);
    return { proposals: await proposalsOnly(stamp, []), changed: [] };
  }

  const specs = new Map(project.specs.map((s) => [s.id, s]));
  // the pages were read signed in when the pack says so, the caller says so, or the config sends a header or basic auth now (D356)
  // or a spec with `auth` read a page the model saw: the other drafts are written by a model that holds that page (D358)
  const signedIn = packed.access === true || input.access === true || project.access || anySpecSignsIn(input.readSpecIds ?? [], project.specs);
  const items = planRefresh(packed.refreshable, project.specs, updates, stamp, await readSpecMarks(project.specs), signedIn);
  const doWrite = items.filter((item) => item.outcome === 'refresh');
  const results = await writeSpecRefresh(
    doWrite.map((item) => ({ spec: specs.get(item.specId) as Spec, patch: item.patch, base: item.base })),
    { mode: 'refresh', stamp, signedIn },
  );

  const { lines, changed, finals } = await settleItems(items, doWrite, results, specs, ctx);
  for (const item of items) say(item.specId, lines.get(item) as string);
  if (changed.length > 0) io.err(`${changed.length} spec ${changed.length === 1 ? 'file' : 'files'} changed in your repository: ${changed.map(plainLine).join(', ')}\n`);
  return { proposals: await proposalsOnly(stamp, finals), changed, proposed: finals.filter((item) => item.outcome === 'propose').length };
}
