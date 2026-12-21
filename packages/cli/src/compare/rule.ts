import type { Level } from '@smokejumper/report';
import { isCut, lookedFor, type NotLooked } from './looked';
import { levelOfGroup, type FindingRec, type RunRec } from './record';

/** What happened to a finding of the earlier run (`then`): there is exactly one of these for each unsuppressed finding of it. */
export type ThenResult = 'still' | 'ignored' | 'fixed' | 'not-compared' | 'not-checked';

export interface ThenOutcome {
  finding: FindingRec;
  result: ThenResult;
  /** `still` and `ignored`: the finding of this run that it was matched with */
  with?: FindingRec;
  /** `not-checked`: why this run did not look for it */
  why?: NotLooked;
  /** `still`: it did not fail the run then and does now */
  nowGating?: boolean;
}

/** What happened to a finding of this run (`now`) that no finding of the earlier run stands for. */
export type NowResult = 'fresh' | 'unseen' | 'not-compared';

export interface NowOutcome {
  finding: FindingRec;
  result: NowResult;
  why?: NotLooked;
}

const isVisible = (f: FindingRec): boolean => !f.suppressed;
const byRouteThenId = (a: FindingRec, b: FindingRec): number => (a.route < b.route ? -1 : a.route > b.route ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

type Pairs = Map<FindingRec, FindingRec>;

/** Two findings of one defect: the fingerprint is the same. */
function pairByFingerprint(then: RunRec, now: RunRec, pairs: Pairs, taken: Set<FindingRec>): void {
  const earlier = new Map(then.findings.map((f) => [f.fingerprint, f] as const));
  for (const g of now.findings) {
    const t = earlier.get(g.fingerprint);
    if (t === undefined) continue;
    pairs.set(t, g);
    taken.add(g);
  }
}

/** Pairs, in order, the findings of the two lists that have the same key; each finding is in at most one pair. */
function pairByKey(left: readonly FindingRec[], right: readonly FindingRec[], keyOf: (f: FindingRec) => string | null, accept: (a: FindingRec, b: FindingRec) => boolean, pairs: Pairs, taken: Set<FindingRec>): void {
  const waiting = new Map<string, FindingRec[]>();
  for (const g of [...right].sort(byRouteThenId)) {
    const k = keyOf(g);
    if (k === null) continue;
    waiting.set(k, [...(waiting.get(k) ?? []), g]);
  }
  for (const t of [...left].sort(byRouteThenId)) {
    const k = keyOf(t);
    const list = k === null ? undefined : waiting.get(k);
    const at = list?.findIndex((g) => !taken.has(g) && accept(t, g)) ?? -1;
    if (list === undefined || at < 0) continue;
    const [g] = list.splice(at, 1) as [FindingRec];
    pairs.set(t, g);
    taken.add(g);
  }
}

const measuredKey = (f: FindingRec): string | null => (f.measured === null ? null : `${f.route}\u0000${f.rule ?? ''}\u0000${f.measured}`);

/**
 * A slow page or request that is past another limit now (it warned over 5 s and fails over 10 s) is one problem, though its two
 * findings have two fingerprints. The two bands can be there at once, at two widths, so several findings may have one partner. An
 * earlier warning that was suppressed is left out: it does not cover a failure.
 */
function pairAcrossBands(then: RunRec, now: RunRec, pairs: Pairs, taken: Set<FindingRec>): void {
  const partners = new Map<string, FindingRec>();
  for (const g of now.findings) {
    const key = measuredKey(g);
    const known = key === null ? undefined : partners.get(key);
    // the one that counts is preferred: visible before suppressed, then failing before warning
    if (key !== null && (known === undefined || Number(isVisible(g)) * 2 + Number(g.gating) > Number(isVisible(known)) * 2 + Number(known.gating))) partners.set(key, g);
  }
  const before = new Set<string>();
  for (const t of then.findings.filter(isVisible)) {
    const key = measuredKey(t);
    const g = key === null ? undefined : partners.get(key);
    if (key === null || g === undefined) continue;
    before.add(key);
    if (!pairs.has(t)) pairs.set(t, g);
  }
  for (const g of now.findings) if (before.has(measuredKey(g) ?? '')) taken.add(g);
}

const samePath = (a: FindingRec, b: FindingRec): boolean => a.paths.some((p) => b.paths.includes(p));

/**
 * The findings of the two runs that stand for one defect. By fingerprint first. Then a flow that now fails at another step is the
 * same flow, matched by route and flow id (finding 19); a slow page or request keeps its identity across the two limits. Then a finding whose route was renamed is matched by group key and address
 * path (finding 31). A finding of the earlier run that is suppressed there is matched too, so that it is not new when it comes back.
 */
function pairFindings(then: RunRec, now: RunRec): { pairs: Pairs; taken: Set<FindingRec> } {
  const pairs: Pairs = new Map();
  const taken = new Set<FindingRec>();
  pairByFingerprint(then, now, pairs, taken);
  pairAcrossBands(then, now, pairs, taken);
  const open = (list: readonly FindingRec[], visibleOnly: boolean): FindingRec[] =>
    list.filter((f) => !pairs.has(f) && !taken.has(f) && (!visibleOnly || isVisible(f)));
  const flowKey = (f: FindingRec): string | null => (f.source === 'flow' && f.flowId !== null ? `${f.route}\u0000${f.flowId}` : null);
  pairByKey(open(then.findings, true), open(now.findings, false), flowKey, () => true, pairs, taken);
  const renamed = (f: FindingRec): string | null => (f.source === 'flow' || f.source === 'page' ? null : f.groupKey);
  pairByKey(open(then.findings, true), open(now.findings, false), renamed, (a, b) => a.route !== b.route && samePath(a, b), pairs, taken);
  return { pairs, taken };
}

function outcomeOfGone(then: RunRec, now: RunRec, f: FindingRec): ThenOutcome {
  if (isCut(then, now, f)) return { finding: f, result: 'not-compared' };
  const looked = lookedFor(now, then, f);
  return looked.looked ? { finding: f, result: 'fixed' } : { finding: f, result: 'not-checked', why: looked.why };
}

function outcomeOfPair(f: FindingRec, g: FindingRec): ThenOutcome {
  if (g.suppressed) return { finding: f, result: 'ignored', with: g };
  return { finding: f, result: 'still', with: g, nowGating: g.gating && !f.gating };
}

function outcomeOfNew(then: RunRec, now: RunRec, g: FindingRec): NowOutcome {
  if (isCut(then, now, g)) return { finding: g, result: 'not-compared' };
  const looked = lookedFor(then, now, g);
  return looked.looked ? { finding: g, result: 'fresh' } : { finding: g, result: 'unseen', why: looked.why };
}

/**
 * The rule of the design, section 4, at the level of findings. Every unsuppressed finding of the earlier run gets one of five
 * results, and every unsuppressed finding of this run that no earlier finding stands for gets one of three. A finding that this
 * run suppressed is `ignored`, never fixed. A finding of this run that the earlier run had suppressed is `fresh`: the earlier
 * run did look for it. Pure: it reads only the two digests.
 */
export function classify(then: RunRec, now: RunRec): { before: ThenOutcome[]; after: NowOutcome[] } {
  const { pairs, taken } = pairFindings(then, now);
  const before = then.findings.filter(isVisible).map((f) => {
    const g = pairs.get(f);
    return g === undefined ? outcomeOfGone(then, now, f) : outcomeOfPair(f, g);
  });
  const pairedWithSuppressed = new Set([...pairs].filter(([t]) => t.suppressed).map(([, g]) => g));
  const after: NowOutcome[] = [];
  for (const g of now.findings.filter(isVisible)) {
    if (pairedWithSuppressed.has(g)) after.push({ finding: g, result: 'fresh' });
    else if (!taken.has(g)) after.push(outcomeOfNew(then, now, g));
  }
  return { before, after };
}

/** One problem: the findings of one `groupKey`, which the page counts as one fix. */
export interface Problem {
  groupKey: string;
  findings: FindingRec[];
  level: Level;
}

export interface Comparison {
  /** problems that are new in this run */
  fresh: Problem[];
  /** problems that were fixed: every finding of them is gone and this run looked for each */
  fixed: Problem[];
  /** problems still there that fail the run now and did not then */
  nowGating: Problem[];
  /** problems in both runs and not ignored now, and the ones ignored now */
  still: number;
  nowIgnored: number;
  /** problems only this run has, that the earlier run did not look for */
  unseen: number;
  /** problems in either run for which a list was cut */
  notCompared: number;
  /** problems of the earlier run that this run did not look for */
  notChecked: number;
  before: ThenOutcome[];
  after: NowOutcome[];
}

const problemOf = (groupKey: string, findings: FindingRec[]): Problem => ({ groupKey, findings, level: levelOfGroup(findings) });

function groupBy<T extends { finding: FindingRec }>(list: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of list) groups.set(item.finding.groupKey, [...(groups.get(item.finding.groupKey) ?? []), item]);
  return groups;
}

/** The result a problem gets from its findings: the first of `order` that any of them has. */
function worst<T extends string>(results: readonly T[], order: readonly T[]): T {
  return order.find((r) => results.includes(r)) ?? (order[order.length - 1] as T);
}

/**
 * A problem is fixed only when every finding of it is fixed, and new only when every finding of it is new: one finding that was
 * not looked for, or whose list was cut, makes the whole problem say so (a defect that may have been there before is never "new").
 */
const GONE_ORDER = ['not-compared', 'not-checked', 'fixed'] as const;
const NEW_ORDER = ['not-compared', 'unseen', 'fresh'] as const;

/** A problem with a finding that has a partner in the other run is there in both. It counts once, as still there or as ignored now. */
function countStill(comparison: Comparison, key: string, matched: readonly ThenOutcome[]): void {
  const active = matched.filter((i) => i.result === 'still');
  if (active.length === 0) comparison.nowIgnored++;
  else comparison.still++;
  const gating = active.filter((i) => i.nowGating === true).map((i) => i.with as FindingRec);
  if (gating.length > 0) comparison.nowGating.push(problemOf(key, gating));
}

/** The compared run as the page reads it: findings sorted into results, then listed by `groupKey` (finding 26). */
export function compareRuns(then: RunRec, now: RunRec): Comparison {
  const { before, after } = classify(then, now);
  const comparison: Comparison = { fresh: [], fixed: [], nowGating: [], still: 0, nowIgnored: 0, unseen: 0, notCompared: 0, notChecked: 0, before, after };
  const uncomparable = new Set<string>();
  const there = new Set<string>();
  for (const [key, items] of groupBy(before)) {
    const matched = items.filter((i) => i.with !== undefined);
    if (matched.length > 0) {
      there.add(key);
      countStill(comparison, key, matched);
      continue;
    }
    const result = worst(items.map((i) => i.result as 'fixed' | 'not-compared' | 'not-checked'), GONE_ORDER);
    if (result === 'not-compared') uncomparable.add(key);
    else if (result === 'not-checked') comparison.notChecked++;
    else comparison.fixed.push(problemOf(key, items.map((i) => i.finding)));
  }
  for (const [key, items] of groupBy(after)) {
    // a problem that was there before is still there, on more routes: it is not new
    if (there.has(key)) continue;
    const result = worst(items.map((i) => i.result), NEW_ORDER);
    if (result === 'fresh') comparison.fresh.push(problemOf(key, items.map((i) => i.finding)));
    else if (result === 'not-compared') uncomparable.add(key);
    else comparison.unseen++;
  }
  comparison.notCompared = uncomparable.size;
  return comparison;
}
