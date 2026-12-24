// What a crawl does with a redirect that a probe stopped before: the page is not visited, and the report says why.
import { destructiveRoute, maskPath } from './destructive-paths';
import { InfraError } from './errors';
import { addressPaths, routeOfUrl } from './hash-page';
import { excludeListsOf, isExcludedPath, isLeftOut, recordLeftOutByRedirect, type RunSession } from './run-session';

/** The route of an address as a message names it, masked. */
export const maskedRoute = (address: string): string => maskPath(routeOfUrl(new URL(address)));

/** One line per link, however many pages of the round carry it. */
export function warnOnce(s: RunSession, note: string): void {
  if (!s.warnings.includes(note)) s.warnings.push(note);
}

/**
 * A probe that carries the session stopped before `stopped`, a hop on the safety list or an excluded path, and
 * requested nothing there. A start URL has nothing to crawl (an `InfraError`); a link is not visited and is named:
 * the safety list for a logout or delete path (it wins when both match), `excludedPaths` and one warning otherwise.
 */
export function refuseStoppedHop(s: RunSession, stopped: URL, url: string, isStart: boolean): null {
  const paths = addressPaths(stopped);
  const destructive = destructiveRoute(stopped);
  const masked = maskPath(destructive ?? routeOfUrl(stopped));
  if (destructive !== undefined) {
    if (isStart) throw new InfraError(`cannot crawl ${url}: it redirects to ${masked}, which a signed-in run never requests (logout and delete paths are skipped)`);
    s.skippedByAdmission.add(masked);
    return null;
  }
  const named = paths.some((path) => isExcludedPath(s, path) || isLeftOut(s, path));
  if (isStart) {
    const why = named ? `which is excluded (${excludeListsOf(s)})` : 'which crawl.excludeQuery names';
    throw new InfraError(`cannot crawl ${url}: it redirects to ${masked}, ${why}, so no page would be visited`);
  }
  // a hop that only its query names is counted already (D438), and its path is left out for nothing else
  if (!named) return null;
  // the path only: a query can carry a credential; both paths masked, a token can sit in either (D304)
  warnOnce(s, `link ${new URL(url).origin}${maskedRoute(url)} redirects to the excluded path ${masked}; not visited`);
  s.excludedByAdmission.add(masked);
  // the link itself is left out too, when `exclude` names where it leads: a baseline or a comparison must not read its entries as gone or fixed
  if (paths.some((path) => isLeftOut(s, path))) recordLeftOutByRedirect(s, maskedRoute(url));
  return null;
}
