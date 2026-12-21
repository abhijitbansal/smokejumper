/**
 * What a run looked at (v0.4 design, section 4): the checks that ran and the rules they left out (`run.looked`), and for one
 * check on one page whose list was cut or who answered from part of its data (`pages[].capped`). Pure, so the unit project proves
 * it; the page pass and `executeRun` call it.
 */
import type { CheckPlugin, CheckSession, RunLooked, RunScope } from './types';

/**
 * Whether the check cannot give its result without a live page (D292): a check that reads the page does, and a `listener` one,
 * which reads what it heard, does not, unless it says so.
 */
export const needsPage = (plugin: CheckPlugin): boolean => plugin.needsPage ?? !plugin.listener;

const sortedDistinct = (ids: Iterable<string>): string[] => [...new Set(ids)].sort();

/** `run.looked`: the ids of the checks that ran, and the rules each of them says the run leaves out for `scope`. */
export function lookedOf(checks: readonly CheckPlugin[], scope: RunScope): RunLooked {
  return { checks: sortedDistinct(checks.map((c) => c.id)), rulesOff: sortedDistinct(checks.flatMap((c) => c.rulesOff?.(scope) ?? [])) };
}

/**
 * The ids of `pages[].capped` that one check gives for one page, read after its `evaluate`: what its session says was cut, and the
 * check itself when it needs no page and answered after the page stalled (it read what it could, so its list may be short).
 * A check that needs the page is `unfinished` after a stall, and is not named here. A session whose list of cuts throws names its
 * check: nothing is known of what it cut, and a mark that is too wide only makes the comparison more careful.
 */
export function cappedMarks(plugin: CheckPlugin, session: CheckSession, stalled: boolean): string[] {
  const ids = new Set<string>();
  if (stalled && !needsPage(plugin)) ids.add(plugin.id);
  try {
    for (const id of session.capped?.() ?? []) ids.add(id);
  } catch {
    ids.add(plugin.id);
  }
  return sortedDistinct(ids);
}
