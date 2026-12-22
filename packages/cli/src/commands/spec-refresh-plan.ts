import { isDeepStrictEqual } from 'node:util';
import { REDACTED, redactDeep, redactText } from '@smokejumper/core';
import { ownerOf, specFingerprint, type Spec, type SpecMarks, type SpecRefreshPatch, type SpecReviewed } from '@smokejumper/spec';
import { UPDATE_FIELDS, type OfferedSpec, type RefreshField, type SpecUpdate } from './spec-refresh-answer';

/**
 * What each validated update does (v0.3). Pure: no file, clock or environment is read. An update is applied whole or
 * proposed whole, so a draft update that changes one field of the user's and two of the tool's is one proposal with all
 * three changes and nothing of it is written; the proposal's `base` is then the fingerprint of a file the ingest did not touch.
 */

export interface RefreshStamp {
  at: string;
  model?: string;
  harness?: string;
}
export type SkipReason = 'changed-since-pack' | 'missing';
/**
 * Why an update is a proposal and not a write: the spec is approved; it would change a field of the user's; it changes
 * `flows` (owner, 2026-12-19: every flow change is a proposal, even in a draft, because page text could steer the model to
 * a harmful step that a later run performs, maybe signed in); the page was read signed in (`auth` of the spec, or the run sent
 * a header, basic auth or a sign-in of its own, D356; a text may quote the account's personal data); the update keeps a mask beside a change, and accepting it would write the mask
 * in place of the secret (`masked`, which wins over the others).
 */
export type ProposeWhy = 'approved' | 'yours' | 'flows' | 'auth' | 'masked';
export interface RefreshChange {
  field: RefreshField;
  before: unknown;
  after: unknown;
}
/**
 * `base` is the fingerprint of the spec as it is now (the file a proposal is made against); for a spec that is gone it is
 * the pack's. `patch` is what would be written: the changed fields and the `reviewed` stamp; `{}` when nothing is.
 */
export interface RefreshItem {
  specId: string;
  relFile: string;
  status: 'draft' | 'approved';
  outcome: 'refresh' | 'propose' | 'unchanged' | 'skipped';
  reason?: SkipReason;
  why?: ProposeWhy;
  yours?: RefreshField[];
  base: string;
  changes: RefreshChange[];
  patch: SpecRefreshPatch;
}

/** The value of a field as a refresh reads it: an absent `criticality` is `normal`, an absent list is `[]`. */
export function valueOf(spec: Spec, field: RefreshField): unknown {
  const f = spec.frontmatter;
  switch (field) {
    case 'criticality':
      return f.criticality ?? 'normal';
    case 'tags':
      return f.tags ?? [];
    case 'purpose':
      return f.purpose;
    case 'summary':
      return f.summary;
    case 'flows':
      return f.flows;
    case 'invariants':
      return f.invariants;
  }
}

/** Whether the spec holds a value of its own for the field: a key it does not have, or an empty list, is nobody's. */
function hasValue(spec: Spec, field: RefreshField): boolean {
  const value = spec.frontmatter[field];
  return value !== undefined && !(Array.isArray(value) && value.length === 0);
}

/** JSON-clean copy: drops undefined keys, so a flow with `expect: undefined` equals one without it. */
const plain = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

const reviewedOf = (stamp: RefreshStamp): SpecReviewed => ({
  at: stamp.at,
  ...(stamp.model === undefined ? {} : { model: stamp.model }),
  ...(stamp.harness === undefined ? {} : { harness: stamp.harness }),
});

const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/**
 * The UTC day (`YYYY-MM-DD`) of an ISO 8601 time with a zone, or `null` for any other text and for a day the calendar does
 * not have. `run.startedAt` of a report is only a string in its schema, and a hand-edited report must not put a non-date into a
 * spec; the date of a spec's `reviewed` stamp is this day.
 */
export function reviewDay(text: string): string | null {
  const match = ISO_TIME.exec(text);
  if (match === null) return null;
  const [, year, month, day] = match as unknown as [string, string, string, string];
  // the date part on its own must be a day of the calendar: `Date.parse` may carry 30 February over to March
  const calendar = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (calendar.toISOString().slice(0, 10) !== `${year}-${month}-${day}`) return null;
  const instant = Date.parse(text);
  return Number.isNaN(instant) ? null : new Date(instant).toISOString().slice(0, 10);
}

/** Every string of a value: a text, a list item, a flow id, step or expect. */
function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(stringsOf);
  return [];
}

/**
 * Whether values that would be written (`afters`) put a mask where a secret is. `held` is the spec as it is now. The test is on
 * the text as the writer will write it (`redactText` of each text, which `writeSpecRefresh` applies after the plan, D357): the
 * spec holds a text that redaction changes, and a text to be written has `REDACTED` in it and is not a text the spec already
 * holds as it is. A held text counts as such only while redaction leaves it unchanged and no real secret of the spec shows as
 * that same text: a spec that holds the mask text beside the real secret reads as two equal items to the model, so keeping
 * both would write the mask over the secret. The model saw masked text (`offeredSpecs`), so a text it keeps whole is the repeat
 * that `isRepeat` reads as no change; one it keeps inside a list or a sentence it also changes cannot be put back (the writer
 * and the proposal file redact every value), so it would replace the secret with the mask. The test is deliberately wide (a
 * model that writes `REDACTED` of its own is caught too): the cost of a false alarm is a proposal.
 */
export function keepsMask(held: unknown, afters: readonly unknown[]): boolean {
  const heldTexts = stringsOf(held);
  const maskForms = new Set(heldTexts.filter((text) => redactText(text) !== text).map(redactText));
  if (maskForms.size === 0) return false;
  const heldSet = new Set(heldTexts);
  return afters.flatMap(stringsOf).some((text) => {
    const written = redactText(text);
    if (!written.includes(REDACTED)) return false;
    return !(heldSet.has(written) && redactText(written) === written && !maskForms.has(written));
  });
}

/** The fields of `fields` that the spec holds as the user's: a value marked `# from: you`, or with no mark (D331). */
export function userFields(spec: Spec, fields: readonly RefreshField[], marks: SpecMarks | undefined): RefreshField[] {
  return fields.filter((field) => ownerOf(marks?.[field], hasValue(spec, field)) === 'user');
}

export interface SpecFacts {
  /** the change keeps a mask, and writing it would put the mask in place of the real value */
  masked: boolean;
  /** the changed fields that are the user's */
  yours: RefreshField[];
  /** why the change needs a yes; absent when a refresh may write it */
  why?: ProposeWhy;
}

/**
 * What the spec says about a change of these fields to these values: the one place that decides what needs a yes. An ingest
 * plans with it, and `spec proposals` and `spec accept` read a proposal against the spec on disk with it. `signedIn` (D356):
 * the run that read the pages signed in, which the spec does not show.
 */
export function specFacts(spec: Spec, changes: ReadonlyArray<Pick<RefreshChange, 'field' | 'after'>>, marks: SpecMarks | undefined, signedIn: boolean): SpecFacts {
  const masked = keepsMask(spec.frontmatter, changes.map((c) => c.after));
  const yours = userFields(spec, changes.map((c) => c.field), marks);
  const why = ((): ProposeWhy | undefined => {
    if (masked) return 'masked';
    if (spec.frontmatter.status === 'approved') return 'approved';
    // a page read signed in (the spec has `auth`, or the run sent a header, basic auth or a sign-in of its own): its text may
    // quote the account's personal data, so a person sees it before it is committed (D355, D356)
    if (spec.frontmatter.auth !== undefined || signedIn) return 'auth';
    if (yours.length > 0) return 'yours';
    return changes.some((c) => c.field === 'flows') ? 'flows' : undefined;
  })();
  return { masked, yours, ...(why === undefined ? {} : { why }) };
}

function planOne(
  update: SpecUpdate,
  offered: OfferedSpec | undefined,
  spec: Spec | undefined,
  stamp: RefreshStamp,
  marks: ReadonlyMap<string, SpecMarks>,
  signedIn: boolean,
): RefreshItem {
  if (spec === undefined || offered === undefined) {
    return {
      specId: update.specId,
      relFile: spec?.relFile ?? offered?.relFile ?? '',
      status: spec?.frontmatter.status ?? offered?.status ?? 'draft',
      outcome: 'skipped',
      reason: 'missing',
      base: offered?.fingerprint ?? '',
      changes: [],
      patch: {},
    };
  }
  const now = specFingerprint(spec);
  const item = { specId: spec.id, relFile: spec.relFile, status: spec.frontmatter.status, base: now };
  const changes: RefreshChange[] = [];
  for (const field of UPDATE_FIELDS) {
    const after = update[field];
    if (after === undefined) continue;
    const before = plain(valueOf(spec, field));
    // the pack showed the model the redacted text (`offeredSpecs`), so a model that repeats it has changed nothing
    const isRepeat = isDeepStrictEqual(before, plain(after)) || isDeepStrictEqual(redactDeep(before), plain(after));
    if (!isRepeat) changes.push({ field, before: spec.frontmatter[field], after: plain(after) });
  }
  if (changes.length === 0) return { ...item, outcome: 'unchanged', changes, patch: {} };
  if (now !== offered.fingerprint) return { ...item, outcome: 'skipped', reason: 'changed-since-pack', changes: [], patch: {} };
  const patch: SpecRefreshPatch = { ...Object.fromEntries(changes.map((c) => [c.field, c.after])), reviewed: reviewedOf(stamp) };
  const { why, yours } = specFacts(spec, changes, marks.get(spec.id), signedIn);
  if (why === undefined) return { ...item, outcome: 'refresh', changes, patch };
  return { ...item, outcome: 'propose', why, ...(why === 'yours' ? { yours } : {}), changes, patch };
}

/**
 * Decides what each update does, in answer order. `marks`: the `# from:` marks of each spec's file by spec id, as read at
 * ingest; a spec with no entry has no marks. `status` is the spec's status now, never the pack's. `signedIn` (D356): the run that
 * read the pages signed in (a header, basic auth, a safety entry), so every update of a draft is a proposal as for a spec with `auth`.
 */
export function planRefresh(
  offered: readonly OfferedSpec[],
  current: readonly Spec[],
  updates: readonly SpecUpdate[],
  stamp: RefreshStamp,
  marks: ReadonlyMap<string, SpecMarks>,
  signedIn = false,
): RefreshItem[] {
  const offeredById = new Map(offered.map((o) => [o.specId, o]));
  const currentById = new Map(current.map((s) => [s.id, s]));
  return updates.map((update) => planOne(update, offeredById.get(update.specId), currentById.get(update.specId), stamp, marks, signedIn));
}
