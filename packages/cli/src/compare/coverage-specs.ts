// The specs of two runs against each other (D419): which are gone, new or left out, what changed inside the ones that ran, and the
// diff of each changed one. Nothing is said of specs unless both runs recorded them.
import type { AskedSpec, RunAsked } from '@smokejumper/core';
import { COVERAGE_SPECS_MAX, type CoverageChange, type CoverageDiff } from '@smokejumper/report';
import { byText, changeOf } from './coverage-change';
import { partChanges } from './coverage-spec-parts';
import type { RunRec } from './record';
import { specDiffOf } from './spec-diff';

/** A spec of the two runs; a side is absent when its run did not have it, as far as its list tells. */
type Pair = readonly [AskedSpec | undefined, AskedSpec | undefined];

/** By id. A spec missing from a list that was cut may be past the cut: it is in no pair. */
function pairsOf(then: RunAsked, now: RunAsked): Pair[] {
  const after = new Map(now.specs.map((s) => [s.id, s] as const));
  const before = new Map(then.specs.map((s) => [s.id, s] as const));
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort(byText);
  return ids
    .map((id): Pair => [before.get(id), after.get(id)])
    .filter(([a, b]) => (a !== undefined || then.more === 0) && (b !== undefined || now.more === 0));
}

/** How a whole spec came or went; null when it ran in both runs or in neither. */
function wholeOf([a, b]: Pair): Pick<CoverageChange, 'effect' | 'cause'> | null {
  const [was, is] = [a?.run === 'yes', b?.run === 'yes'];
  if (was === is) return null;
  if (is) return { effect: 'more' };
  if (b?.run === 'not-chosen') return { effect: 'narrowed', cause: 'not-chosen' };
  // a spec that the whole list of the later run does not hold was deleted
  return { effect: 'less', cause: b === undefined ? 'spec-gone' : 'exclude' };
}

/** A spec of one id that names another route now (D423). */
const hasMoved = ([a, b]: Pair): boolean => a !== undefined && b !== undefined && a.route !== b.route;

const movedChanges = (pairs: readonly Pair[]): CoverageChange[] =>
  pairs.filter(hasMoved).map(([a, b]) => ({
    effect: 'neutral', kind: 'spec', subject: (b as AskedSpec).id, cause: 'moved', count: 1, names: [], then: (a as AskedSpec).route, now: (b as AskedSpec).route,
  }));

/** The specs that came or went, one change for those of one effect and cause. */
function wholeChanges(pairs: readonly Pair[]): CoverageChange[] {
  const groups = new Map<string, { how: Pick<CoverageChange, 'effect' | 'cause'>; ids: string[] }>();
  for (const pair of pairs) {
    const how = wholeOf(pair);
    if (how === null) continue;
    const key = `${how.effect} ${how.cause ?? ''}`;
    const group = groups.get(key) ?? { how, ids: [] };
    group.ids.push((pair[1] ?? pair[0])?.id as string);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ how, ids }) => changeOf({ ...how, kind: 'spec', subject: '' }, ids));
}

const differs = ([a, b]: Pair): boolean => a === undefined || b === undefined || a.digest !== b.digest;

export type Specs = Pick<CoverageDiff, 'specs' | 'specsTotal'> & { changes: CoverageChange[] };

/** `moved`: the routes only one run loaded; what their specs hold is told as the route. */
export function specChanges(then: RunRec, now: RunRec, moved: ReadonlySet<string>): Specs {
  if (then.asked === null || now.asked === null) return { changes: [], specs: [], specsTotal: 0 };
  const pairs = pairsOf(then.asked, now.asked);
  const stayed = pairs.filter(([a, b]) => !moved.has((b ?? a)?.route as string));
  const flowsRun = !then.crawl && !now.crawl;
  // the inside of a spec that moved is compared too: its old route being gone does not say what else it lost
  const compared = pairs.filter((pair) => hasMoved(pair) || stayed.includes(pair));
  const inside = compared.flatMap(([a, b]) => (a?.run === 'yes' && b?.run === 'yes' ? partChanges(a, b, flowsRun) : []));
  const changed = pairs.filter(differs);
  return {
    changes: [...wholeChanges(stayed), ...movedChanges(pairs), ...inside],
    specs: changed.slice(0, COVERAGE_SPECS_MAX).map(([a, b]) => specDiffOf(a, b)),
    specsTotal: changed.length,
  };
}
