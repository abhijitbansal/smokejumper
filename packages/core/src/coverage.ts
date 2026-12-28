/**
 * What a run looked at (v0.4 design, section 4): the checks that ran and the rules they left out (`run.looked`), and for one
 * check on one page whose list was cut or who answered from part of its data (`pages[].capped`). Pure, so the unit project proves
 * it; the page pass and `executeRun` call it.
 */
import type { CheckPlugin, CheckSession, PlacedFinding, RawFinding, RunLooked, RunScope } from './types';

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

/** What one page of the run said for `CheckPlugin.runRules`, and its `pages[].capped`. */
export interface PageShowed {
  readonly facts: readonly string[];
  readonly capped?: readonly string[];
  /** a dark pass (D572) */
  readonly colorScheme?: 'dark';
}

/**
 * The findings and `run.looked` of a run once its last page is done: a rule of `CheckPlugin.runRules` loses its findings
 * when every page of the run said it is `clear` of it, whole. A page that was not read says nothing, so it keeps them, as
 * does a page cut off for the check. A rule with nothing to lose did look: what it found nothing on is fixed, not unknown.
 */
export function applyRunRules<F extends Pick<RawFinding, 'checkId' | 'details'>>(
  checks: readonly CheckPlugin[],
  pages: readonly PageShowed[],
  findings: readonly F[],
  looked: RunLooked,
): { findings: F[]; looked: RunLooked; warnings: string[] } {
  let kept = [...findings];
  const off = [...looked.rulesOff];
  const warnings: string[] = [];
  for (const check of checks) {
    for (const { rule, clear, why } of check.runRules ?? []) {
      if (pages.length === 0 || !pages.every((page) => page.facts.includes(clear) && page.capped?.includes(check.id) !== true)) continue;
      const left = kept.filter((f) => f.checkId !== check.id || f.details?.['ruleId'] !== rule);
      if (left.length === kept.length) continue;
      kept = left;
      off.push(rule);
      warnings.push(why);
    }
  }
  // the findings are those of a run, so each has its place; this function reads only the check and the rule of one
  for (const check of checks) if (check.judgeRun) kept = check.judgeRun(kept as unknown as PlacedFinding[], pages) as unknown as F[];
  return { findings: kept, looked: { ...looked, rulesOff: sortedDistinct(off) }, warnings };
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
