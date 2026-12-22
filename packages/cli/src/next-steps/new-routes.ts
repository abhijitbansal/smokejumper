import { plural, words } from './rule';
import type { Word } from './types';
import { ext, ph } from './words';

/** Whether the command for these routes is `plan --all`, which drafts every route that has no spec and not only the new ones (H12). */
export const planIsAll = (plain: number, named: string | undefined): boolean => plain > 1 || (plain === 1 && named === undefined);

/**
 * The reason for new routes that no spec covers. A route with a parameter in its path (`/products/[id]`) is a pattern: no page can be
 * drafted from it, and `plan` visits the path it is given, so it names no route text and says that a real path is needed for it.
 * When the command is `plan --all` the reason says what that does (it drafts every route without a spec, which may be more than the
 * new ones); when the command names the one route, the route is in the command.
 */
export function noSpecReason(plain: number, withParameter: number, all: boolean): string {
  const needsPath = 'a parameter in the path';
  const routes = plural(plain, 'new route has', 'new routes have');
  if (all) {
    const drafts = `${routes} no spec; plan --all drafts every route with no spec`;
    return withParameter === 0 ? drafts : `${drafts}; ${withParameter} with a parameter ${withParameter === 1 ? 'needs' : 'need'} a real path`;
  }
  if (withParameter === 0) return `${routes} no spec`;
  if (plain === 0) return `${plural(withParameter, 'new route has', 'new routes have')} ${needsPath} and no spec; plan needs a real path for each`;
  return `${routes} no spec; ${withParameter} more ${withParameter === 1 ? 'has' : 'have'} ${needsPath}, so plan needs a real path for each`;
}

/**
 * The command for them: the one plain route, `--all` for several plain ones, a placeholder for a real path when every new route has a
 * parameter. `named` is the route's text when the one plain route is known (impact knows only counts).
 */
export function planWords(plain: number, named: string | undefined): Word[] {
  if (plain === 0) return words('plan', ph('path'));
  return planIsAll(plain, named) ? words('plan', '--all') : words('plan', ext(named ?? '', 'route'));
}
