// Where the links of a signed-in crawl led. A lost sign-in that sends to the login page or answers 401 or 403 gates its
// page; one that sends to another address is only seen across the links, so it is judged when the crawl has ended.
import { withoutTrailingSlashes } from '@smokejumper/spec';
import { maskPath } from './destructive-paths';
import { routeOfUrl } from './hash-page';
import { LOST_SIGN_IN, UNREAD_LINKS } from './pass-warnings';
import type { RunSession } from './run-session';

/** Where one link was sent: an address of another origin, or a path of this one. */
interface SentTo {
  /** the origin and path as they are, to tell two addresses apart: never written anywhere */
  key: string;
  /** as a warning names it: paths masked, no query */
  address: string;
  /** the path on this origin, or undefined for another origin */
  path?: string;
}

export interface LinkTrail {
  /** the paths that the start URL and the links name */
  named: Set<string>;
  /** each link that was asked for, and where it was sent; null when it was not sent away from its path */
  asked: Map<string, SentTo | null>;
}

/** The route of an address without its trailing slash: a hash page is an address of its own (D452). */
const pathKey = (url: URL): string => withoutTrailingSlashes(routeOfUrl(url)) || '/';

export const newLinkTrail = (): LinkTrail => ({ named: new Set(), asked: new Map() });

/** A URL that the start or a link names. */
export function noteNamed(trail: LinkTrail, url: string): void {
  trail.named.add(pathKey(new URL(url)));
}

/** A link that is about to be asked for. */
export function noteAsked(trail: LinkTrail, link: string): void {
  if (!trail.asked.has(link)) trail.asked.set(link, null);
}

/** An asked link that was sent to `to`: another origin, or another path of the crawl origin. */
export function noteSent(trail: LinkTrail, link: string, to: string, origin: string): void {
  if (!trail.asked.has(link)) return;
  const url = new URL(to);
  const path = pathKey(url);
  const address = maskPath(routeOfUrl(url));
  // the hash of another origin is no page of the app, and is not named
  if (url.origin !== origin) trail.asked.set(link, { key: `${url.origin}${path}`, address: `${url.origin}${maskPath(url.pathname)}` });
  else if (path !== pathKey(new URL(link))) trail.asked.set(link, { key: path, address, path });
}

/** The address that two or more links were sent to, the most first, with how many addresses more there are. */
function mostSentTo(trail: LinkTrail): { to: SentTo; links: number; others: number } | undefined {
  const counts = new Map<string, { to: SentTo; links: number }>();
  for (const to of trail.asked.values()) {
    // a redirect of an old link to a page that a link names is normal
    if (to === null || (to.path !== undefined && trail.named.has(to.path))) continue;
    const seen = counts.get(to.key);
    if (seen) seen.links++;
    else counts.set(to.key, { to, links: 1 });
  }
  const shared = [...counts.values()].filter((c) => c.links >= 2).sort((a, b) => b.links - a.links || a.to.address.localeCompare(b.to.address));
  return shared[0] ? { ...shared[0], others: shared.length - 1 } : undefined;
}

function sharedAddressWarning(trail: LinkTrail): string | undefined {
  const most = mostSentTo(trail);
  if (most === undefined) return undefined;
  const { to, links, others } = most;
  const more = others === 0 ? '' : ` (and more links to ${others} other ${others === 1 ? 'address' : 'addresses'})`;
  if (to.path === undefined) {
    return `signed-in crawl: ${links} links were sent to ${to.address}${more}, on another origin, so the pages behind them were not checked; if that is where you sign in, the saved sign-in may be lost (loginPaths covers sign-in pages of this origin only)`;
  }
  return `signed-in crawl: ${links} links were sent to ${to.address}${more}, which no link names; if that is a sign-in page, the pages behind them were not checked: add its path to loginPaths, so that such a link fails the run`;
}

/** Every link that was asked for, two or more, was sent to another origin: no linked page was checked. */
function sentAway(trail: LinkTrail): { links: number; address: string } | undefined {
  const all = [...trail.asked.values()];
  const away = all.filter((to): to is SentTo => to !== null && to.path === undefined);
  if (all.length < 2 || away.length < all.length) return undefined;
  return { links: all.length, address: away.map((to) => to.address).sort()[0] as string };
}

/**
 * What a signed-in crawl says of its links when it has ended. With every link sent to another origin the pages of the
 * start page (`startURL`) are incomplete; else links that share one unexpected address are named in a warning only.
 */
export function judgeLinkTrail(s: RunSession, trail: LinkTrail, startURL: string): void {
  // a link to where the start page had moved is no linked page either
  trail.asked.delete(startURL);
  const lost = sentAway(trail);
  if (lost === undefined) {
    const warning = sharedAddressWarning(trail);
    if (warning !== undefined) s.warnings.push(warning);
    return;
  }
  for (const page of s.pages.filter((p) => p.url === startURL && p.skipped === undefined)) {
    // for a comparison the pages behind the links are gone because no link was followed, as for links it could not read
    page.unfinished = [...(page.unfinished ?? page.incomplete ?? []), UNREAD_LINKS];
    page.incomplete = [...(page.incomplete ?? []), LOST_SIGN_IN];
  }
  s.warnings.push(
    `signed-in crawl: all ${lost.links} links it followed were sent to another origin, such as ${lost.address}, so no linked page was checked and the crawl is incomplete; the sign-in may be lost`,
  );
}
