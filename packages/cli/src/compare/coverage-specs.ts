// The specs of two runs against each other (D419): which are gone, new or left out, what changed inside the ones that ran, and the
// diff of each changed one. A renamed spec or flow is told as renamed (D423). Nothing is said of specs unless both runs recorded them.
import type { AskedSpec, RunAsked } from '@smokejumper/core';
import { COVERAGE_SPECS_MAX, type CoverageChange, type CoverageDiff, type SpecDiff } from '@smokejumper/report';
import { byText, changeOf } from './coverage-change';
import { partChanges } from './coverage-spec-parts';
import type { RunRec } from './record';
import { renamedFlows, renamedSpecs, underOldNames } from './renames';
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

/**
 * What a crawl takes from a spec that a run without it does not check: its budgets, its sign-in and its count of duplicate requests
 * to other origins. A crawl runs no flow and finds a route by its links.
 */
const addsToCrawl = (spec: AskedSpec | undefined): boolean => spec?.budgets !== undefined || spec?.auth !== undefined || spec?.crossOrigin === true;

/**
 * How a whole spec came or went; null when it ran in both runs or in neither. Between two crawls (`crawled`), a deleted spec that
 * added nothing to a crawl took nothing away (D423).
 */
function wholeOf([a, b]: Pair, crawled: boolean): Pick<CoverageChange, 'effect' | 'cause'> | null {
  const [was, is] = [a?.run === 'yes', b?.run === 'yes'];
  if (was === is) return null;
  if (is) return { effect: 'more' };
  if (b?.run === 'not-chosen') return { effect: 'narrowed', cause: 'not-chosen' };
  if (b !== undefined) return { effect: 'less', cause: 'exclude' };
  // a spec that the whole list of the later run does not hold was deleted
  return { effect: crawled && !addsToCrawl(a) ? 'neutral' : 'less', cause: 'spec-gone' };
}

/** A spec of one id that names another route now (D423). */
const hasMoved = ([a, b]: Pair): boolean => a !== undefined && b !== undefined && a.route !== b.route;

const movedChanges = (pairs: readonly Pair[]): CoverageChange[] =>
  pairs.filter(hasMoved).map(([a, b]) => ({
    effect: 'neutral', kind: 'spec', subject: (b as AskedSpec).id, cause: 'moved', count: 1, names: [], then: (a as AskedSpec).route, now: (b as AskedSpec).route,
  }));

/** The specs that came or went, one change for those of one effect and cause. */
function wholeChanges(pairs: readonly Pair[], crawled: boolean): CoverageChange[] {
  const groups = new Map<string, { how: Pick<CoverageChange, 'effect' | 'cause'>; ids: string[] }>();
  for (const pair of pairs) {
    const how = wholeOf(pair, crawled);
    if (how === null) continue;
    const key = `${how.effect} ${how.cause ?? ''}`;
    const group = groups.get(key) ?? { how, ids: [] };
    group.ids.push((pair[1] ?? pair[0])?.id as string);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ how, ids }) => changeOf({ ...how, kind: 'spec', subject: '' }, ids));
}

const renameOf = (was: string, is: string): Pick<CoverageChange, 'effect' | 'cause' | 'count' | 'names' | 'then' | 'now'> => ({
  effect: 'neutral', cause: 'renamed', count: 1, names: [], then: was, now: is,
});

/** The flows of these pairs that have another name now, a change each. */
function flowRenames(pairs: ReadonlyArray<readonly [AskedSpec, AskedSpec]>): CoverageChange[] {
  return pairs.flatMap(([a, b]) => renamedFlows(a, b).map(([was, is]): CoverageChange => ({ ...renameOf(was.id, is.id), kind: 'flow', subject: b.id, route: b.route, flow: was.id })));
}

/** The diff of a changed spec; null when its flows got other names and no line says anything else. */
function diffOf([a, b]: Pair): SpecDiff | null {
  const renamed = a !== undefined && b !== undefined ? renamedFlows(a, b) : [];
  const diff = specDiffOf(a, b === undefined ? undefined : underOldNames(b, renamed));
  const nothingElse = diff.lines.length === 0 && diff.more === 0 && diff.notStored !== true;
  return renamed.length > 0 && nothingElse ? null : diff;
}

const differs = ([a, b]: Pair): boolean => a === undefined || b === undefined || a.digest !== b.digest;

export type Specs = Pick<CoverageDiff, 'specs' | 'specsTotal'> & { changes: CoverageChange[] };

/** `moved`: the routes only one run loaded; what their specs hold is told as the route. */
export function specChanges(then: RunRec, now: RunRec, moved: ReadonlySet<string>): Specs {
  if (then.asked === null || now.asked === null) return { changes: [], specs: [], specsTotal: 0 };
  const renamed = renamedSpecs(then.asked, now.asked);
  const oldNames = new Set(renamed.map(([a]) => a.id));
  const newNames = new Set(renamed.map(([, b]) => b.id));
  const pairs = pairsOf(then.asked, now.asked).filter(([a, b]) => !(b === undefined && oldNames.has(a?.id ?? '')) && !(a === undefined && newNames.has(b?.id ?? '')));
  const stayed = pairs.filter(([a, b]) => !moved.has((b ?? a)?.route as string));
  const flowsRun = !then.crawl && !now.crawl;
  // the inside of a spec that moved is compared too: its old route being gone does not say what else it lost
  const compared = pairs.filter((pair) => hasMoved(pair) || stayed.includes(pair));
  const ran = compared.flatMap(([a, b]): Array<[AskedSpec, AskedSpec]> => (a?.run === 'yes' && b?.run === 'yes' ? [[a, b]] : []));
  const inside = ran.flatMap(([a, b]) => partChanges(a, underOldNames(b, renamedFlows(a, b)), flowsRun));
  const specRenames = renamed.map(([a, b]): CoverageChange => ({ ...renameOf(a.id, b.id), kind: 'spec', subject: b.id }));
  const changed = pairs.filter(differs).flatMap((pair) => diffOf(pair) ?? []);
  return {
    changes: [...wholeChanges(stayed, then.crawl && now.crawl), ...movedChanges(pairs),...specRenames, ...flowRenames([...ran, ...renamed]), ...inside],
    specs: changed.slice(0, COVERAGE_SPECS_MAX),
    specsTotal: changed.length,
  };
}
