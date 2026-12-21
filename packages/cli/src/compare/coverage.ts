// `ComparedRun.coverage` (D419): what a run was asked to check and how it judged, against an earlier one, from the two digests.
// Each change is told once: a route that is gone says its spec and the setting behind it; a spec that is gone says its flows.
import type { CoverageDiff } from '@smokejumper/report';
import { siteKey } from '../provenance/shown';
import { ordered } from './coverage-change';
import { lookedChanges, routeChanges, sizeChanges } from './coverage-routes';
import { flagChanges, rulesOfDevServer, settingChanges } from './coverage-settings';
import { specChanges } from './coverage-specs';
import type { RunRec } from './record';
import type { Comparison } from './rule';
import { softenedChanges } from './softened';

/** Two runs of one command and address that both finished; else their lists compare unlike things, and no headline is drawn. */
const isComparable = (then: RunRec, now: RunRec): boolean =>
  then.command === now.command && siteKey(then.baseURL) === siteKey(now.baseURL) && then.verdict !== 'INCOMPLETE' && now.verdict !== 'INCOMPLETE';

export function coverageOf(then: RunRec, now: RunRec, comparison: Comparison): CoverageDiff {
  const routes = routeChanges(then, now);
  const specs = specChanges(then, now, routes.moved);
  const told = rulesOfDevServer(then, now);
  const changes = [
    ...routes.changes,
    ...sizeChanges(then, now),
    ...lookedChanges(then, now, told),
    ...specs.changes,
    ...settingChanges(then, now, routes),
    ...flagChanges(then, now, told),
  ];
  return {
    ...ordered(changes),
    comparable: isComparable(then, now),
    specsRecorded: { then: then.asked !== null, now: now.asked !== null },
    specs: specs.specs,
    specsTotal: specs.specsTotal,
    ...softenedChanges(then, now, comparison),
  };
}
