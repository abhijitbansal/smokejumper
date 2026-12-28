import type { Level } from '@smokejumper/report';
import { isCut, lookedFor, repairedBySignIn, unrecorded, type NotLooked } from './looked';
import { levelOfGroup, type FindingRec, type RunRec } from './record';
import { nowNamed } from './renames';
import { isAboutPageAsWhole } from './scope';
import { unite } from './unite';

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
/** Two group keys that stand for one problem (see `unite`). */
type Links = Array<readonly [string, string]>;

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

/**
 * A fault of dark alone whose run did not read light, and the same fault as light shows it in the other run, have two
 * fingerprints and are one defect: it is neither fixed nor new for a change of `colorSchemes` (D620).
 */
function pairAcrossSchemes(then: RunRec, now: RunRec, pairs: Pairs, taken: Set<FindingRec>): void {
  const nowByFingerprint = new Map(now.findings.map((g) => [g.fingerprint, g] as const));
  const nowByLight = new Map(now.findings.flatMap((g) => (g.lightFingerprint === undefined ? [] : [[g.lightFingerprint, g] as const])));
  for (const t of then.findings) {
    const g = t.lightFingerprint === undefined ? nowByLight.get(t.fingerprint) : nowByFingerprint.get(t.lightFingerprint);
    if (g === undefined || pairs.has(t) || taken.has(g)) continue;
    pairs.set(t, g);
    taken.add(g);
  }
}

/**
 * How many findings of one key `pairByKey` looks through for a partner. A key that this many findings share is a defect of a
 * template, not of one page, and the problem is still compared as a whole: the cap only keeps a hostile report from making the
 * look-up quadratic (S14).
 */
const PAIR_SCAN_MAX = 64;

/** The findings waiting for a partner under one key, and where the first one that may still be free is. */
interface Waiting {
  list: FindingRec[];
  from: number;
}

/** Pairs, in order, the findings of the two lists that have the same key; each finding is in at most one pair. */
function pairByKey(left: readonly FindingRec[], right: readonly FindingRec[], keyOf: (f: FindingRec) => string | null, accept: (a: FindingRec, b: FindingRec) => boolean, pairs: Pairs, taken: Set<FindingRec>): void {
  const waiting = new Map<string, Waiting>();
  for (const g of [...right].sort(byRouteThenId)) {
    const k = keyOf(g);
    if (k === null) continue;
    const queue = waiting.get(k);
    if (queue === undefined) waiting.set(k, { list: [g], from: 0 });
    else queue.list.push(g);
  }
  for (const t of [...left].sort(byRouteThenId)) {
    const k = keyOf(t);
    const queue = k === null ? undefined : waiting.get(k);
    if (queue === undefined) continue;
    while (queue.from < queue.list.length && taken.has(queue.list[queue.from] as FindingRec)) queue.from++;
    const end = Math.min(queue.list.length, queue.from + PAIR_SCAN_MAX);
    for (let at = queue.from; at < end; at++) {
      const g = queue.list[at] as FindingRec;
      if (taken.has(g) || !accept(t, g)) continue;
      pairs.set(t, g);
      taken.add(g);
      break;
    }
  }
}

/** The family of a rule that has limit bands: `slow-api` is the lowest band of a request, below the warning of `slow-request`. */
const familyOf = (rule: string | null): string => (rule === 'slow-api' ? 'slow-request' : (rule ?? ''));
/** What pairs two findings of one request: the route, the family and what was measured. */
const measuredKey = (f: FindingRec): string | null => (f.measured === null ? null : `${f.route}\u0000${familyOf(f.rule)}\u0000${f.measured}`);
/**
 * What says that two group keys are one problem. A request is the same defect on any page, so its key has no route; the page itself
 * (`measured` is `''`) is a thing of its route, and its bands are one problem only on one route.
 */
const joinKey = (f: FindingRec): string | null => {
  if (f.measured === null) return null;
  return f.measured === '' ? measuredKey(f) : `${familyOf(f.rule)}\u0000${f.measured}`;
};
/** The one that counts when several findings have one key: visible before suppressed, then failing before warning. */
const weight = (f: FindingRec): number => Number(isVisible(f)) * 2 + Number(f.gating);

/**
 * A slow page or request that is past another limit now (it warned over 5 s and fails over 10 s) is one problem, though its
 * findings have other fingerprints and other group keys: the bands are one, whatever the width. The bands can be there at once, at
 * two widths, so several findings may have one partner; every finding of the key is taken, and its group key is linked to the earlier
 * one, so that the problem is decided as a whole. An earlier warning that was suppressed is left out: it does not cover a failure.
 */
function pairAcrossBands(then: RunRec, now: RunRec, pairs: Pairs, taken: Set<FindingRec>, links: Links): void {
  const nowBy = new Map<string, FindingRec[]>();
  const partners = new Map<string, FindingRec>();
  for (const g of now.findings) {
    const key = measuredKey(g);
    if (key === null) continue;
    const known = partners.get(key);
    if (known === undefined) nowBy.set(key, [g]);
    else nowBy.get(key)?.push(g);
    if (known === undefined || weight(g) > weight(known)) partners.set(key, g);
  }
  const linked = new Set<string>();
  for (const t of then.findings) {
    const key = isVisible(t) ? measuredKey(t) : null;
    const partner = key === null ? undefined : partners.get(key);
    if (key === null || partner === undefined) continue;
    if (!pairs.has(t)) pairs.set(t, partner);
    if (linked.has(key)) {
      links.push([t.groupKey, partner.groupKey]);
      continue;
    }
    linked.add(key);
    for (const g of nowBy.get(key) ?? []) {
      taken.add(g);
      links.push([t.groupKey, g.groupKey]);
    }
  }
}

/** The bands of one request that one run reports at once (a warning at one width and a failure at another, on any routes) are one problem in that run too. */
function linkWithin(run: RunRec, links: Links): void {
  const first = new Map<string, FindingRec>();
  for (const f of run.findings) {
    const key = isVisible(f) ? joinKey(f) : null;
    if (key === null) continue;
    const known = first.get(key);
    if (known === undefined) first.set(key, f);
    else if (known.groupKey !== f.groupKey) links.push([known.groupKey, f.groupKey]);
  }
}

/** A request that crossed a limit on another route is the problem of the earlier run too: `pairAcrossBands` pairs only on one route. */
function linkRequests(then: RunRec, now: RunRec, links: Links): void {
  const nowKeys = new Map<string, string>();
  for (const g of now.findings) {
    const key = isVisible(g) && g.measured !== '' ? joinKey(g) : null;
    if (key !== null && !nowKeys.has(key)) nowKeys.set(key, g.groupKey);
  }
  for (const t of then.findings) {
    const key = isVisible(t) && t.measured !== '' ? joinKey(t) : null;
    const partner = key === null ? undefined : nowKeys.get(key);
    if (partner !== undefined && partner !== t.groupKey) links.push([t.groupKey, partner]);
  }
}

const samePath = (a: FindingRec, b: FindingRec): boolean => a.paths.some((p) => b.paths.includes(p));

interface Pairing {
  pairs: Pairs;
  taken: Set<FindingRec>;
  /** the group keys that stand for one problem: those of two findings that were paired, and of the bands of one request */
  links: Links;
}

/**
 * A flow that failed in both runs and has another name, or a spec of another name, in the later one (D423): an earlier finding is
 * keyed under the later names. The spec is the one that failed (`failedAt`), since a finding names a file and not an id.
 */
function renamedFlowKey(then: RunRec, now: RunRec): (f: FindingRec) => string | null {
  const earlier = new Set(then.findings);
  const named = nowNamed(then.asked, now.asked);
  return (f) => {
    const specId = f.failedAt[0]?.specId;
    if (f.source !== 'flow' || f.flowId === null || specId === undefined) return null;
    const flow = { specId, flowId: f.flowId };
    const { specId: spec, flowId } = earlier.has(f) ? named(flow) : flow;
    return `${f.route}\u0000${spec}\u0000${flowId}`;
  };
}

/**
 * The findings of the two runs that stand for one defect. By fingerprint first. Then a flow that now fails at another step is the
 * same flow, matched by route and flow id (finding 19); a slow page or request keeps its identity across the limits. Then a finding whose route was renamed is matched by group key and address
 * path (finding 31). A finding of the earlier run that is suppressed there is matched too, so that it is not new when it comes back.
 */
function pairFindings(then: RunRec, now: RunRec): Pairing {
  const pairs: Pairs = new Map();
  const taken = new Set<FindingRec>();
  const links: Links = [];
  pairByFingerprint(then, now, pairs, taken);
  pairAcrossSchemes(then, now, pairs, taken);
  pairAcrossBands(then, now, pairs, taken, links);
  linkWithin(then, links);
  linkWithin(now, links);
  linkRequests(then, now, links);
  const open = (list: readonly FindingRec[], visibleOnly: boolean): FindingRec[] =>
    list.filter((f) => !pairs.has(f) && !taken.has(f) && (!visibleOnly || isVisible(f)));
  // a flow is a spec and a flow id; a finding names its spec by file, so two findings that name two files are two flows
  const flowKey = (f: FindingRec): string | null => (f.source === 'flow' && f.flowId !== null ? `${f.route}\u0000${f.specFile ?? ''}\u0000${f.flowId}` : null);
  pairByKey(open(then.findings, true), open(now.findings, false), flowKey, () => true, pairs, taken);
  pairByKey(open(then.findings, true), open(now.findings, false), renamedFlowKey(then, now), () => true, pairs, taken);
  // the key of an earlier version first: it names the one element, and it is the only key a report of 0.4.0 holds (D433)
  for (const keyed of [(f: FindingRec) => f.oldGroupKey ?? f.groupKey, (f: FindingRec) => f.groupKey]) {
    const renamed = (f: FindingRec): string | null => (f.source === 'flow' || f.source === 'page' ? null : keyed(f));
    pairByKey(open(then.findings, true), open(now.findings, false), renamed, (a, b) => a.route !== b.route && samePath(a, b), pairs, taken);
  }
  for (const [t, g] of pairs) if (t.groupKey !== g.groupKey) links.push([t.groupKey, g.groupKey]);
  return { pairs, taken, links };
}

function outcomeOfGone(then: RunRec, now: RunRec, f: FindingRec): ThenOutcome {
  if (isCut(now, then, f)) return { finding: f, result: 'not-compared' };
  const looked = lookedFor(now, then, f);
  if (!looked.looked && !(looked.why === 'spec-auth' && repairedBySignIn(then, now, f))) return { finding: f, result: 'not-checked', why: looked.why };
  return { finding: f, result: unrecorded(then, now, f) ? 'not-compared' : 'fixed' };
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

interface Classified {
  before: ThenOutcome[];
  after: NowOutcome[];
  links: Links;
}

function classifyAll(then: RunRec, now: RunRec): Classified {
  const { pairs, taken, links } = pairFindings(then, now);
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
  return { before, after, links };
}

/**
 * The rule of the design, section 4, at the level of findings. Every unsuppressed finding of the earlier run gets one of five
 * results, and every unsuppressed finding of this run that no earlier finding stands for gets one of three. A finding that this
 * run suppressed is `ignored`, never fixed. A finding of this run that the earlier run had suppressed is `fresh`: the earlier
 * run did look for it. Pure: it reads only the two digests. `compareRuns` decides for problems, not for these findings.
 */
export function classify(then: RunRec, now: RunRec): { before: ThenOutcome[]; after: NowOutcome[] } {
  const { before, after } = classifyAll(then, now);
  return { before, after };
}

/** One problem: the findings of one `groupKey` (the group keys of one defect that crossed a limit are one), which the page counts as one fix. */
export interface Problem {
  groupKey: string;
  findings: FindingRec[];
  level: Level;
}

/** What a problem is, as a whole: the one place that says it (the page counts problems, never findings). */
export type ProblemResult = 'fresh' | 'fixed' | 'still' | 'ignored' | 'not-checked' | 'unseen' | 'not-compared';

export interface Comparison {
  /** problems that are new in this run */
  fresh: Problem[];
  /** problems that were fixed: every finding of them is gone and this run looked for each */
  fixed: Problem[];
  /**
   * problems that fail the run now and did not then: a finding about a thing (a request, an element) fails it on some route and
   * failed on none then (the problem is still there); a finding about a page as a whole is judged for its own route (`failingNow`),
   * also when the problem as a whole is "not seen before" and the earlier run loaded that page (`decideNew`: it is counted in
   * `unseen` and listed here, never in `fresh` or `still`). The problem holds only the findings that fail it now.
   */
  nowGating: Problem[];
  /** problems in both runs (an unsuppressed finding in each), and the ones ignored now */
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
  /** the result of each problem by its key (`keyOf`): every problem has one, so it is in one list only */
  results: Map<string, ProblemResult>;
  /** the key of the problem a finding of either run belongs to */
  keyOf: (f: FindingRec) => string;
}

const problemOf = (groupKey: string, findings: FindingRec[]): Problem => ({ groupKey, findings, level: levelOfGroup(findings) });

function groupInto<T>(list: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of list) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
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

interface Runs {
  then: RunRec;
  now: RunRec;
}

/**
 * The findings of a problem that is in both runs, that fail the run now and did not then. A finding about a thing (a request, an
 * element, a link) is the same defect on any page, so it counts when the problem failed nowhere in the earlier run. A finding about
 * a page as a whole (`isAboutPageAsWhole`: a slow load, a heavy page, a budget) is about its own route: it counts when no finding of
 * the problem failed on that route then, and the earlier run looked there: at every width of the finding it had a finding of the
 * problem on the route, or it loaded the page (`lookedFor`). A page that was not loaded at that width then has nothing to compare with.
 */
function failingNow({ then, now }: Runs, items: readonly ThenOutcome[], present: readonly FindingRec[]): FindingRec[] {
  const failedThen = items.some((i) => i.finding.gating);
  const there = (g: FindingRec) => items.filter((i) => i.finding.route === g.route || i.with === g);
  const lookedThere = (g: FindingRec, earlier: readonly ThenOutcome[]): boolean => {
    const seenAt = new Set(earlier.flatMap((i) => i.finding.viewports));
    return (earlier.length > 0 && g.viewports.every((w) => seenAt.has(w))) || lookedFor(then, now, g).looked;
  };
  return present.filter((g) => {
    if (!g.gating) return false;
    if (!isAboutPageAsWhole(g)) return !failedThen;
    const earlier = there(g);
    return !earlier.some((i) => i.finding.gating) && lookedThere(g, earlier);
  });
}

/**
 * What a problem that failed the earlier run and fails nothing now counts as, when it was not found again where it failed: its
 * findings on other routes do not make it "still there" (L10). Null for any other problem. The order is that of the reasons.
 */
function lostWhere(items: readonly ThenOutcome[], present: readonly FindingRec[]): 'not-checked' | 'not-compared' | 'ignored' | null {
  if (present.some((f) => f.gating)) return null;
  const failed = items.filter((i) => i.finding.gating);
  return (['not-checked', 'not-compared', 'ignored'] as const).find((result) => failed.some((i) => i.result === result)) ?? null;
}

function countAs(c: Comparison, key: string, result: ProblemResult): void {
  c.results.set(key, result);
  if (result === 'not-checked') c.notChecked++;
  else if (result === 'not-compared') c.notCompared++;
  else if (result === 'ignored') c.nowIgnored++;
}

/**
 * A problem with an unsuppressed finding in both runs is still there, whichever routes the findings are on: it is never fixed and
 * never new. It fails the run now when a finding of it fails now and did not then (`failingNow`). Only a problem with no finding
 * that was paired and a list cut in either run is not compared: the cut may have hidden that these are other findings.
 */
function decideThere(c: Comparison, runs: Runs, key: string, items: readonly ThenOutcome[], present: readonly FindingRec[], newOnes: readonly NowOutcome[]): void {
  const lost = lostWhere(items, present);
  if (lost !== null) {
    countAs(c, key, lost);
    return;
  }
  const paired = items.some((i) => i.result === 'still');
  const cut = items.some((i) => i.result === 'not-compared') || newOnes.some((o) => o.result === 'not-compared');
  if (!paired && cut) {
    c.notCompared++;
    c.results.set(key, 'not-compared');
    return;
  }
  c.still++;
  c.results.set(key, 'still');
  const failing = failingNow(runs, items, present);
  if (failing.length > 0) c.nowGating.push(problemOf(key, failing));
}

/** A problem of the earlier run with no unsuppressed finding now: ignored now, or fixed, not checked or not compared. */
function decideGone(c: Comparison, key: string, items: readonly ThenOutcome[]): void {
  if (items.some((i) => i.with !== undefined)) {
    c.nowIgnored++;
    c.results.set(key, 'ignored');
    return;
  }
  const result = worst(items.map((i) => i.result as 'fixed' | 'not-compared' | 'not-checked'), GONE_ORDER);
  c.results.set(key, result);
  if (result === 'not-compared') c.notCompared++;
  else if (result === 'not-checked') c.notChecked++;
  else c.fixed.push(problemOf(key, items.map((i) => i.finding)));
}

/**
 * A problem that the earlier run had no unsuppressed finding of: new, not seen before, or not compared. A problem about a page as a
 * whole that is "not seen before" because the earlier run did not load one of its pages still fails the run now, and did not then,
 * where the earlier run did load the page: those findings are listed (`nowGating`), and the problem is counted once, as not seen.
 */
function decideNew(c: Comparison, key: string, items: readonly NowOutcome[]): void {
  const result = worst(items.map((i) => i.result), NEW_ORDER);
  c.results.set(key, result);
  if (result === 'fresh') c.fresh.push(problemOf(key, items.map((i) => i.finding)));
  else if (result === 'not-compared') c.notCompared++;
  else {
    c.unseen++;
    const failing = items.filter((i) => i.result === 'fresh' && i.finding.gating && isAboutPageAsWhole(i.finding)).map((i) => i.finding);
    if (failing.length > 0) c.nowGating.push(problemOf(key, failing));
  }
}

/** The compared run as the page reads it: findings sorted into results, then decided by problem (findings 26, H2, M2, M4). */
export function compareRuns(then: RunRec, now: RunRec): Comparison {
  const { before, after, links } = classifyAll(then, now);
  const keys = unite();
  for (const [a, b] of links) keys.link(a, b);
  const keyOf = (f: FindingRec): string => keys.find(f.groupKey);
  const c: Comparison = { fresh: [], fixed: [], nowGating: [], still: 0, nowIgnored: 0, unseen: 0, notCompared: 0, notChecked: 0, before, after, results: new Map(), keyOf };
  const earlier = groupInto(before, (o) => keyOf(o.finding));
  const present = groupInto(now.findings.filter(isVisible), keyOf);
  const newOnes = groupInto(after, (o) => keyOf(o.finding));
  for (const [key, items] of earlier) {
    const there = present.get(key);
    if (there === undefined) decideGone(c, key, items);
    else decideThere(c, { then, now }, key, items, there, newOnes.get(key) ?? []);
  }
  for (const [key, items] of newOnes) if (!earlier.has(key)) decideNew(c, key, items);
  return c;
}

