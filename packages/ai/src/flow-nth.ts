// Which of several elements of one name a step means: `(nth 2)` in a step is `nth` beside the name of its target (D646).
import type { Locator as PwLocator } from 'playwright';
import type { Action, Locator } from './schemas';

export const nthOf = (t: Locator | undefined): number | undefined => (t !== undefined && 'nth' in t ? t.nth : undefined);

/** The visible matches of what a locator found, or with `nth` only that one. */
export function visibleOf(found: PwLocator, t: Locator): PwLocator {
  const all = found.filter({ visible: true });
  const nth = nthOf(t);
  return nth === undefined ? all : all.nth(nth - 1);
}

/** One rule alternative that is asked for the nth of all that answer: its action, its target and the target's visible matches. */
export interface Asked {
  alt: Action;
  target: Locator;
  all: PwLocator;
}

/**
 * The nth element in page order of all that the alternatives answer, as the action of the alternative it belongs to, with
 * its place among that one's own matches. `several`: some answer, so no looser match is asked, also when they are too few.
 */
export async function nthAnswering(asked: readonly Asked[], nth: number, ms: number): Promise<{ found: Action | null; several: boolean }> {
  const [head, ...rest] = asked.map((one) => one.all);
  if (head === undefined) return { found: null, several: false };
  const joined = rest.reduce((all, next) => all.or(next), head).filter({ visible: true });
  const count = await joined.count();
  if (count < nth) return { found: null, several: count > 0 };
  const element = await joined.nth(nth - 1).elementHandle({ timeout: ms }).catch(() => null);
  for (const { alt, target, all } of element === null ? [] : asked) {
    const at = await all.evaluateAll((nodes, sought) => (nodes as Node[]).indexOf(sought as Node), element);
    if (at >= 0) return { found: { ...alt, target: { ...target, nth: at + 1 } } as Action, several: false };
  }
  return { found: null, several: true };
}
