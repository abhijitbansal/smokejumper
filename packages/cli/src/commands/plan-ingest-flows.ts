import { basename, dirname, join } from 'node:path';
import { loadSpecs, specFingerprint, type Flow } from '@smokejumper/spec';
import type { Io } from '../io';
import { startedAs } from '../next-steps/launcher';
import { setOutcome } from '../outcome';
import { firstLine, plainLine } from '../text';
import { shellQuote } from './review-pack';
import { folderAmong, usageError, writeRunFiles } from './run-files';
import { MAX_SPEC_UPDATES } from './spec-refresh-answer';
import type { RefreshItem, RefreshStamp } from './spec-refresh-plan';
import { bySpecId, PROPOSALS_FILE, proposalsFileOf, proposalsText, readProposals, type SpecProposal, type SpecProposalsFile } from './spec-refresh-write';
import type { WrittenDraft } from './plan-write';

/**
 * The flows of a first draft (F1 of the v0.3 final security review, D368). The owner ruled that every flow change is a proposal,
 * because a flow is a step that a later run performs and page text may steer a model to a harmful one. A draft spec runs like any
 * other, so the flows an agent drafted from a pack are never written into the draft: they go to `spec-proposals.json` of the run
 * folder, and `spec accept` writes one after the user's yes.
 */

export type FlowsTarget = { ok: true; runDir: string; earlier: SpecProposalsFile | null } | { ok: false; message: string };

const sameStamp = (a: RefreshStamp, b: RefreshStamp): boolean => a.at === b.at && a.model === b.model && a.harness === b.harness;

/**
 * Where the proposals go, and what is there already, checked before any spec file is written: the answer must be in
 * `<run>/plan/` (beside its `pack.json`, as `plan --pack` says), the file name must not be a folder, and a file that holds
 * proposals of another stamp (another drafter or another day) is never overwritten: its proposals may not be accepted yet. One
 * of the same stamp is added to.
 */
export async function flowsTarget(answerFile: string, stamp: RefreshStamp): Promise<FlowsTarget> {
  const folder = dirname(answerFile);
  if (basename(folder) !== 'plan') {
    return {
      ok: false,
      message: `the flows of a first draft are proposals, and ${PROPOSALS_FILE} goes in the run folder: write the answer where "smokejumper plan --pack" says (<run>/plan/answer.json), not in ${plainLine(folder)}`,
    };
  }
  const runDir = dirname(folder);
  const asFolder = await folderAmong(runDir, [PROPOSALS_FILE]);
  if (asFolder !== null) return { ok: false, message: `${plainLine(join(runDir, asFolder))} is a folder; smokejumper cannot replace it with a file` };
  const read = await readProposals(runDir);
  if ('error' in read) {
    // a missing file is the usual case; any other problem (a link, bad JSON, a shape) is the user's to see
    return read.error.startsWith(`no ${PROPOSALS_FILE} in`) ? { ok: true, runDir, earlier: null } : { ok: false, message: read.error };
  }
  if (read.proposals.length === 0) return { ok: true, runDir, earlier: null };
  if (!sameStamp(read.stamp, stamp)) {
    const who = plainLine(read.stamp.harness ?? read.stamp.model ?? 'an agent');
    return { ok: false, message: `${PROPOSALS_FILE} of this run already holds proposals of ${who}, ${plainLine(read.stamp.at)}; accept or delete them, then ingest again` };
  }
  return { ok: true, runDir, earlier: read };
}

const MAX_LEFT_OUT_NAMED = 5;

/**
 * What a proposals file can hold: at most `MAX_SPEC_UPDATES`, counting every proposal of an earlier answer. A fresh proposal for
 * a spec that has an earlier one takes its place, so it needs no room and is always taken: an earlier proposal is never dropped
 * for a fresh one that is then left out. A fresh proposal for any other spec (taken in the order of spec ids) needs a free
 * place, and the ones that find none are `leftOut`. `taken` and `all` are sorted by spec id.
 */
export function fitProposals(earlier: readonly SpecProposal[], fresh: readonly SpecProposal[]): { all: SpecProposal[]; taken: SpecProposal[]; leftOut: string[] } {
  const earlierIds = new Set(earlier.map((p) => p.specId));
  const sorted = [...fresh].sort(bySpecId);
  const replacing = sorted.filter((p) => earlierIds.has(p.specId));
  const added = sorted.filter((p) => !earlierIds.has(p.specId));
  const room = Math.max(0, MAX_SPEC_UPDATES - earlier.length);
  const taken = [...replacing, ...added.slice(0, room)].sort(bySpecId);
  const replaced = new Set(replacing.map((p) => p.specId));
  return {
    all: [...earlier.filter((p) => !replaced.has(p.specId)), ...taken].sort(bySpecId),
    taken,
    leftOut: added.slice(room).map((p) => p.specId),
  };
}

/** The sentence about the drafts whose flows did not fit: up to five named. */
export function leftOutLine(leftOut: readonly string[], left: string): string {
  const named = leftOut.slice(0, MAX_LEFT_OUT_NAMED).map(plainLine).join(', ');
  const more = leftOut.length - MAX_LEFT_OUT_NAMED;
  return `warning: ${PROPOSALS_FILE} holds at most ${MAX_SPEC_UPDATES} proposals; the flows of ${leftOut.length} ${leftOut.length === 1 ? 'draft were' : 'drafts were'} left out (spec ${named}${more > 0 ? `, and ${more} more` : ''}): they are ${left}`;
}

/** One proposal for the flows of each draft that had some, against the spec as it is read now; the drafts that could not be read back are in `unread`. */
async function flowItems(input: { specsDir: string; root: string; todo: ReadonlyArray<{ flows: Flow[] }>; written: readonly WrittenDraft[] }): Promise<{ items: RefreshItem[]; unread: string[] }> {
  const specs = new Map((await loadSpecs(input.specsDir, input.root)).specs.map((s) => [s.id, s]));
  const items: RefreshItem[] = [];
  const unread: string[] = [];
  input.todo.forEach(({ flows }, index) => {
    if (flows.length === 0) return;
    const id = (input.written[index] as WrittenDraft).id;
    const spec = specs.get(id);
    if (spec === undefined) {
      unread.push(id);
      return;
    }
    items.push({
      specId: spec.id,
      relFile: spec.relFile,
      status: 'draft',
      outcome: 'propose',
      why: 'flows',
      base: specFingerprint(spec),
      changes: [{ field: 'flows', before: [], after: flows }],
      patch: { flows },
    });
  });
  return { items, unread };
}

/**
 * Proposes the flows of the drafts just written: one proposal per draft that had flows, against the spec as `loadSpecs` reads it now
 * (its id, which a taken name may have changed, and its fingerprint are those of the file). The file holds at most
 * `MAX_SPEC_UPDATES` proposals, counting those of an earlier answer: the ones that do not fit are left out and named (the file
 * would not pass its own schema, and `spec proposals` could not read it). The file is written first; only when that worked is one
 * line printed per proposal on stderr, in the words of the refresh ingest, then the left-out line. `left` says where the flows
 * of a draft without a proposal are (`only in the answer file`). Returns the exit code: 0, or 2 with the drafts already written
 * and the readable proposals in the file (a draft that could not be read back is named), or with no proposal written.
 */
export async function proposeFlows(input: {
  specsDir: string;
  root: string;
  todo: ReadonlyArray<{ flows: Flow[] }>;
  written: readonly WrittenDraft[];
  stamp: RefreshStamp;
  target: Extract<FlowsTarget, { ok: true }>;
  left: string;
  io: Io;
}): Promise<number> {
  const { io, stamp, target, left } = input;
  const { items, unread } = await flowItems(input);
  const fresh = proposalsFileOf('plan', stamp, items);
  const { all, taken, leftOut } = fitProposals(target.earlier?.proposals ?? [], fresh.proposals);
  const lost = `the drafts were written without their flows, which are ${left}`;
  if (taken.length > 0) {
    try {
      const written = await writeRunFiles(target.runDir, '', [[PROPOSALS_FILE, proposalsText({ ...fresh, proposals: all })]]);
      if (!written.ok) return usageError(io, `${written.message}; ${lost}`);
    } catch (e) {
      return usageError(io, `cannot write ${PROPOSALS_FILE} in ${plainLine(target.runDir)}: ${plainLine(firstLine((e as Error).message))}; ${lost}`);
    }
  }
  if (taken.length > 0) {
    const ids = taken.map((proposal) => plainLine(proposal.specId)).join(', ');
    setOutcome(io, 'plan', { proposals: taken.length });
    io.err(
      `spec ${ids}: proposal (flows): the flows of a first draft are a proposal and not in the spec: a flow is a step a later run performs, and a change to flows always needs your yes; show ${taken.length === 1 ? 'it' : 'them'} with: ${await startedAs(io)} spec proposals ${shellQuote(target.runDir)}\n`,
    );
  }
  if (leftOut.length > 0) io.err(`${leftOutLine(leftOut, left)}\n`);
  if (unread.length > 0) {
    return usageError(io, `the draft of ${unread.map(plainLine).join(', ')} was written but could not be read back, so its flows have no proposal; they are ${left}`);
  }
  return 0;
}
