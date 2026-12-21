// The problems that failed the earlier run, are not fixed and do not fail this one, each with why, and the other problems that are
// ignored now, by name (D419, D423).
import { type CoverageDiff, type LostReason, type ProblemList } from '@smokejumper/report';
import { decidingSettings, PERF_LIMITS, wasLeftOut } from './looked';
import { levelOfGroup, type FindingRec, type RunRec } from './record';
import { problemRows } from './rows';
import type { Comparison, Problem, ThenOutcome, ThenResult } from './rule';

/** The settings that decide whether a finding fails a run. */
function gateSettings(f: FindingRec): readonly string[] {
  if (f.source === 'a11y') return ['checks.a11y.gate'];
  if (f.source !== 'perf' || f.rule === null) return [];
  return f.rule.startsWith('budget-') ? ['perf.gateBudgets'] : (PERF_LIMITS[f.rule] ?? []);
}

const settingDiffers = (then: RunRec, now: RunRec, key: string): boolean => {
  const [a, b] = [then.settings?.get(key), now.settings?.get(key)];
  return a !== undefined && b !== undefined && a !== b;
};

/** A spec of the route was approved in the earlier run and is a draft in this one. */
function movedToDraft(then: RunRec, now: RunRec, route: string): boolean {
  const approved = new Set((then.asked?.specs ?? []).filter((s) => s.route === route && s.status === 'approved').map((s) => s.id));
  return (now.asked?.specs ?? []).some((s) => s.route === route && s.status === 'draft' && approved.has(s.id));
}

/** Why a problem that is still there fails nothing now. */
function softenedBy(then: RunRec, now: RunRec, members: readonly FindingRec[]): LostReason {
  if (members.some((f) => f.status === 'baseline')) return 'baseline';
  if (members.some((f) => movedToDraft(then, now, f.route))) return 'draft';
  return members.some((f) => gateSettings(f).some((key) => settingDiffers(then, now, key))) ? 'setting' : 'unknown';
}

function groupBy<T>(list: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of list) {
    const key = keyOf(item);
    const group = out.get(key);
    if (group === undefined) out.set(key, [item]);
    else group.push(item);
  }
  return out;
}

/** The result that tells why best comes first: a finding that was not looked for says more than one that is still there. */
const REASON_ORDER: readonly ThenResult[] = ['not-checked', 'not-compared', 'ignored', 'still'];

/** A cut list and a setting that hides the finding both end in "not compared": the row names the setting when one differs. */
function notComparedBy(then: RunRec, now: RunRec, f: FindingRec): LostReason {
  return decidingSettings(f).some((key) => settingDiffers(then, now, key)) ? 'setting' : 'not-compared';
}

function reasonOf(then: RunRec, now: RunRec, outcome: ThenOutcome, there: readonly FindingRec[]): LostReason {
  if (outcome.result === 'not-compared') return notComparedBy(then, now, outcome.finding);
  if (outcome.result === 'ignored') return outcome.result;
  if (outcome.result !== 'not-checked') return softenedBy(then, now, there);
  return outcome.why === 'page' && wasLeftOut(now, outcome.finding) ? 'exclude' : (outcome.why as LostReason);
}

/**
 * The findings a row shows: the ones that failed, where they failed. This run's one where it stands for them, so that the row links
 * to it; else the earlier run's. A route where the problem never failed is not named for it (L10).
 */
const shownOf = (outcomes: readonly ThenOutcome[]): FindingRec[] => [...new Set(outcomes.map((o) => o.with ?? o.finding))];

interface Lost {
  problem: Problem;
  because: LostReason;
}

/** Every problem with a finding that failed the earlier run and is not fixed, and no finding that fails this one. */
function lostOf(then: RunRec, now: RunRec, c: Comparison): Lost[] {
  const present = groupBy(now.findings.filter((f) => !f.suppressed), c.keyOf);
  const failed = groupBy(c.before.filter((o) => o.finding.gating && o.result !== 'fixed'), (o) => c.keyOf(o.finding));
  return [...failed].flatMap(([key, outcomes]) => {
    const there = present.get(key) ?? [];
    if (there.some((f) => f.gating)) return [];
    const [first] = [...outcomes].sort((a, b) => REASON_ORDER.indexOf(a.result) - REASON_ORDER.indexOf(b.result));
    const shown = shownOf(outcomes);
    const because = reasonOf(then, now, first as ThenOutcome, shown);
    return [{ problem: { groupKey: key, findings: shown, level: levelOfGroup(outcomes.map((o) => o.finding)) }, because }];
  });
}

function namedOf(lost: readonly Lost[]): CoverageDiff['softened'] {
  const because = new Map(lost.map((l) => [l.problem.groupKey, l.because] as const));
  const by: Partial<Record<LostReason, number>> = {};
  for (const reason of because.values()) by[reason] = (by[reason] ?? 0) + 1;
  const { rows, total } = problemRows(lost.map((l) => l.problem), true);
  return { rows: rows.map((row) => ({ ...row, because: because.get(row.groupKey) ?? 'unknown' })), total, by };
}

/** The problems this run ignores that the earlier one did not and that did not fail it, as this run lists them. */
function ignoredOf(c: Comparison, named: ReadonlySet<string>): ProblemList {
  const there = c.before.flatMap((o) => (o.result === 'ignored' && c.results.get(c.keyOf(o.finding)) === 'ignored' && o.with !== undefined ? [o.with] : []));
  const groups = [...groupBy([...new Set(there)], c.keyOf)].filter(([key]) => !named.has(key));
  return problemRows(groups.map(([groupKey, findings]) => ({ groupKey, findings, level: levelOfGroup(findings) })), true);
}

export function softenedChanges(then: RunRec, now: RunRec, comparison: Comparison): Pick<CoverageDiff, 'softened' | 'ignoredNow'> {
  const lost = lostOf(then, now, comparison);
  return { softened: namedOf(lost), ignoredNow: ignoredOf(comparison, new Set(lost.map((l) => l.problem.groupKey))) };
}
