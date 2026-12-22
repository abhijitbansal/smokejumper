// What changed inside a spec that ran in both runs (D419): flows, steps, expectations, invariants, ignore entries, budgets and
// status. A step or an invariant with other words is neither lost nor gained: only the count of them says less was asked.
import type { AskedSpec } from '@smokejumper/core';
import { COVERAGE_NAMES_MAX, type CoverageChange, type CoverageKind } from '@smokejumper/report';
import { byText, changeOf } from './coverage-change';

type Flow = AskedSpec['flows'][number];
type About = Pick<CoverageChange, 'subject' | 'route' | 'flow'>;

/** The entries of `a` that `b` does not have, each counted as often as it is more often in `a`. */
function missing(a: readonly string[], b: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const value of b) left.set(value, (left.get(value) ?? 0) + 1);
  return a.filter((value) => {
    const have = left.get(value) ?? 0;
    left.set(value, have - 1);
    return have <= 0;
  });
}

/** `less` when the later list asks for fewer, `more` when for more; nothing when only the words differ. */
function countChange(about: About, kind: CoverageKind, then: readonly string[], now: readonly string[]): CoverageChange[] {
  const [out, put] = [missing(then, now), missing(now, then)];
  if (out.length === put.length) return [];
  const effect = out.length > put.length ? 'less' : 'more';
  const names = (effect === 'less' ? out : put).sort(byText).slice(0, COVERAGE_NAMES_MAX);
  return [{ effect, kind, ...about, count: Math.abs(out.length - put.length), names }];
}

const one = (value: string | undefined): string[] => (value === undefined ? [] : [value]);

function flowChanges(about: About, then: readonly Flow[], now: readonly Flow[]): CoverageChange[] {
  const after = new Map(now.map((f) => [f.id, f] as const));
  const before = new Set(then.map((f) => f.id));
  const gone = then.filter((f) => !after.has(f.id)).map((f) => f.id);
  const added = now.filter((f) => !before.has(f.id)).map((f) => f.id);
  const whole: CoverageChange[] = [];
  if (gone.length > 0) whole.push(changeOf({ effect: 'less', kind: 'flow', ...about }, gone));
  if (added.length > 0) whole.push(changeOf({ effect: 'more', kind: 'flow', ...about }, added));
  const inside = then.flatMap((f) => {
    const other = after.get(f.id);
    if (other === undefined) return [];
    const of = { ...about, flow: f.id };
    return [...countChange(of, 'step', f.steps, other.steps), ...countChange(of, 'expect', one(f.expect), one(other.expect))];
  });
  return [...whole, ...inside];
}

function ignoreChanges(about: About, then: AskedSpec, now: AskedSpec): CoverageChange[] {
  const names = (spec: AskedSpec): Set<string> => new Set(spec.ignores.map((i) => `${i.check}: ${i.pattern}`));
  const [before, after] = [names(then), names(now)];
  const added = [...after].filter((name) => !before.has(name));
  const gone = [...before].filter((name) => !after.has(name));
  const out: CoverageChange[] = [];
  if (added.length > 0) out.push(changeOf({ effect: 'softer', kind: 'ignore', ...about }, added));
  if (gone.length > 0) out.push(changeOf({ effect: 'stricter', kind: 'ignore', ...about }, gone));
  return out;
}

/** A budget raised or taken off judges more softly; one lowered or put on more strictly. */
function budgetChanges(about: About, then: AskedSpec, now: AskedSpec): CoverageChange[] {
  const [before, after] = [then.budgets ?? {}, now.budgets ?? {}];
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])] as Array<keyof typeof before>;
  return keys.flatMap((key) => {
    const [a, b] = [before[key], after[key]];
    if (a === b) return [];
    const softer = b === undefined || (a !== undefined && b > a);
    const values = { ...(a === undefined ? {} : { then: String(a) }), ...(b === undefined ? {} : { now: String(b) }) };
    return [{ effect: softer ? ('softer' as const) : ('stricter' as const), kind: 'budget' as const, ...about, count: 1, names: [key], ...values }];
  });
}

function statusChanges(about: About, then: AskedSpec, now: AskedSpec): CoverageChange[] {
  if (then.status === now.status) return [];
  const effect = now.status === 'draft' ? 'softer' : 'stricter';
  return [{ effect, kind: 'status', ...about, count: 1, names: [about.subject], then: then.status, now: now.status }];
}

/**
 * A sign-in or a count of other origins that was taken out is checked less, one that was put on is checked more; another sign-in is
 * only a line of the spec (D423). Specs with one digest ask the same, also when one report was written without these keys.
 */
function reachChanges(about: About, then: AskedSpec, now: AskedSpec): CoverageChange[] {
  if (then.digest === now.digest) return [];
  const out: CoverageChange[] = [];
  if ((then.auth === undefined) !== (now.auth === undefined)) {
    out.push({ effect: now.auth === undefined ? 'less' : 'more', kind: 'auth', ...about, count: 1, names: [(then.auth ?? now.auth) as string] });
  }
  if (then.crossOrigin !== now.crossOrigin) out.push({ effect: now.crossOrigin === true ? 'more' : 'less', kind: 'cross-origin', ...about, count: 1, names: [] });
  return out;
}

/** `flowsRun`: both runs ran the flows of their specs (a crawl runs none). */
export function partChanges(then: AskedSpec, now: AskedSpec, flowsRun: boolean): CoverageChange[] {
  const about: About = { subject: now.id, route: now.route };
  const numbers = [...budgetChanges(about, then, now), ...statusChanges(about, then, now), ...reachChanges(about, then, now)];
  if (then.cut === true || now.cut === true) return numbers;
  const texts = ignoreChanges(about, then, now);
  if (!flowsRun) return [...numbers, ...texts];
  return [...numbers, ...texts, ...flowChanges(about, then.flows, now.flows), ...countChange(about, 'invariant', then.invariants, now.invariants)];
}
