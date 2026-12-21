import { plural, words } from './rule';
import type { Word } from './types';
import { ext, ph } from './words';

/**
 * The reason for new routes that no spec covers. A route with a parameter in its path (`/products/[id]`) is a pattern: no page can be
 * drafted from it, and `plan` visits the path it is given, so it names no route text and says that a real path is needed for it.
 */
export function noSpecReason(plain: number, withParameter: number): string {
  const needsPath = 'a parameter in the path';
  if (withParameter === 0) return `${plural(plain, 'new route has', 'new routes have')} no spec`;
  if (plain === 0) return `${plural(withParameter, 'new route has', 'new routes have')} ${needsPath} and no spec; plan needs a real path for each`;
  return `${plural(plain, 'new route has', 'new routes have')} no spec; ${withParameter} more ${withParameter === 1 ? 'has' : 'have'} ${needsPath}, so plan needs a real path for each`;
}

/**
 * The command for them: the one plain route, `--all` for several plain ones, a placeholder for a real path when every new route has a
 * parameter. `named` is the route's text when the one plain route is known (impact knows only counts).
 */
export function planWords(plain: number, named: string | undefined): Word[] {
  if (plain === 0) return words('plan', ph('path'));
  return plain === 1 && named !== undefined ? words('plan', ext(named, 'route')) : words('plan', '--all');
}
