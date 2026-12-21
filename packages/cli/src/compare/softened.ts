// The problems that are still there and no longer fail the run, with the cause where the two reports tell it, and the problems that
// are ignored now, by name (D419).
import { type CoverageDiff, type ProblemList, type SoftenedProblem } from '@smokejumper/report';
import { PERF_LIMITS } from './looked';
import { levelOfGroup, type FindingRec, type RunRec } from './record';
import { problemRows } from './rows';
import type { Comparison, Problem } from './rule';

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

function becauseOf(then: RunRec, now: RunRec, members: readonly FindingRec[]): SoftenedProblem['because'] {
  if (members.some((f) => f.status === 'baseline')) return 'baseline';
  if (members.some((f) => movedToDraft(then, now, f.route))) return 'draft';
  return members.some((f) => gateSettings(f).some((key) => settingDiffers(then, now, key))) ? 'setting' : 'unknown';
}

const problem = (groupKey: string, findings: FindingRec[]): Problem => ({ groupKey, findings, level: levelOfGroup(findings) });

function byProblem(list: readonly FindingRec[], keyOf: Comparison['keyOf']): Map<string, FindingRec[]> {
  const out = new Map<string, FindingRec[]>();
  for (const f of list) {
    const key = keyOf(f);
    const group = out.get(key);
    if (group === undefined) out.set(key, [f]);
    else group.push(f);
  }
  return out;
}

function softenedOf(then: RunRec, now: RunRec, c: Comparison): CoverageDiff['softened'] {
  const failed = new Set(c.before.filter((o) => o.finding.gating && o.result === 'still').map((o) => c.keyOf(o.finding)));
  const present = byProblem(now.findings.filter((f) => !f.suppressed), c.keyOf);
  const softened = [...failed].flatMap((key) => {
    const members = present.get(key) ?? [];
    return members.length === 0 || members.some((f) => f.gating) ? [] : [problem(key, members)];
  });
  const because = new Map(softened.map((p) => [p.groupKey, becauseOf(then, now, p.findings)] as const));
  const { rows, total } = problemRows(softened, true);
  return { rows: rows.map((row) => ({ ...row, because: because.get(row.groupKey) ?? 'unknown' })), total };
}

/** The problems this run ignores that the earlier one did not, as this run lists them. */
function ignoredOf(c: Comparison): ProblemList {
  const there = c.before.flatMap((o) => (o.result === 'ignored' && c.results.get(c.keyOf(o.finding)) === 'ignored' && o.with !== undefined ? [o.with] : []));
  const groups = byProblem([...new Set(there)], c.keyOf);
  return problemRows([...groups].map(([key, findings]) => problem(key, findings)), true);
}

export function softenedChanges(then: RunRec, now: RunRec, comparison: Comparison): Pick<CoverageDiff, 'softened' | 'ignoredNow'> {
  return { softened: softenedOf(then, now, comparison), ignoredNow: ignoredOf(comparison) };
}
