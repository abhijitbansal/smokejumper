// A single-page app with a hash router keeps its pages after the `#`: `/#/product/1`, `/#!/about`. Such a hash is part of the
// identity of the page (D452). Every other hash is a place on one page and is dropped, as before. The server never sees a
// hash, so an HTTP probe asks the address without it, and no request guard sees a move from one hash page to another.
import { hasListedQuery, routeMatches, withoutTrailingSlashes } from '@smokejumper/spec';

/** `#/` or `#!/` with something behind it: more than slashes. Nothing behind it is the document itself. */
const PAGE_HASH = /^#!?\/(?!\/*$)/;

/** Whether the hash of an address names a page of its own. */
export const isHashPage = (url: URL): boolean => PAGE_HASH.test(url.hash);

/** Whether a spec route names a hash page: such a route is claimed by its own words only, never by a pattern. */
export const isHashRoute = (route: string): boolean => /#!?\//.test(route);

/** A route as two of them are compared: a route behind a hash has no trailing slash, and one with nothing behind it is the document's. */
function placeRoute(route: string): string {
  if (!isHashRoute(route)) return route;
  const trimmed = withoutTrailingSlashes(route);
  return trimmed.endsWith('#') || trimmed.endsWith('#!') ? trimmed.slice(0, trimmed.lastIndexOf('#')) : trimmed;
}

/**
 * Whether the spec of `specRoute` covers the page at `route`. A hash page is covered only by a spec that names its route,
 * and such a spec covers no document: a route pattern reads a path, and the path of a hash page is its document's.
 */
export function specClaimsRoute(specRoute: string, route: string): boolean {
  const [spec, page] = [placeRoute(specRoute), placeRoute(route)];
  return spec === page || (!isHashRoute(spec) && !isHashRoute(page) && routeMatches(spec, page));
}

/** A hash page without the trailing slashes of the route behind its hash, so that two addresses of one page compare alike. */
export function placeOf(address: string): string {
  const url = new URL(address);
  if (isHashPage(url)) {
    const [path, ...query] = url.hash.split('?');
    url.hash = [withoutTrailingSlashes(path as string), ...query].join('?');
  }
  return url.href;
}

/**
 * What tells two pages of a site apart: the path without a trailing slash (behind a hash too), the query (`/item?id=1` is not `/item?id=2`)
 * and the hash of a page that is routed by it (`#/`, `#!/`). The origin does not; an address that is none is itself.
 */
export function addressKey(address: string): string {
  try {
    const url = new URL(placeOf(address));
    return `${withoutTrailingSlashes(url.pathname)}${url.search}${/^#!?\//.test(url.hash) ? url.hash : ''}`;
  } catch {
    return address;
  }
}

/** The address as a crawl keeps it: with the hash of a hash page, without any other. A trailing slash is kept. */
export function pageUrl(raw: string, base?: string): string {
  const url = new URL(raw, base);
  if (!isHashPage(url)) url.hash = '';
  return url.href;
}

/** The address of the document of a page, which is what a server is asked for. */
export function documentUrl(address: string): string {
  const url = new URL(address);
  url.hash = '';
  return url.href;
}

/** The path inside the hash of a hash page (`/product/1`), without its query; undefined for any other address. */
export function hashPathOf(url: URL): string | undefined {
  return isHashPage(url) ? (url.hash.replace(/^#!?/, '').split('?')[0] as string) : undefined;
}

/** The route of an address: its path, and for a hash page the hash without its query (`/#/product/1`). */
export function routeOfUrl(url: URL): string {
  return isHashPage(url) ? `${url.pathname}${url.hash.split('?')[0]}` : url.pathname;
}

const decodedSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** What the words behind a hash are joined to, to be read as an address: any host serves, and none of it is ever asked. */
const READ_BASE = 'http://x';

/**
 * The ways a client router may read the path behind a hash. No URL parser and no server has touched it: a router may
 * decode `%2F` first and so see more segments, and may resolve `..`.
 */
function routerReadings(inside: string): string[] {
  const decoded = inside.split('/').map(decodedSegment).join('/');
  // joined and not resolved against the base: `//a/b` is a path here, and no host
  const resolved = (path: string): string => new URL(`${READ_BASE}${path}`).pathname;
  return [inside, decoded, resolved(inside), resolved(decoded)];
}

/**
 * Each path of an address that a list of paths is asked about (the safety list, the exclude globs, the login paths): the
 * pathname, and for a hash page the path inside the hash, as written and as a client router may read it, and the whole route.
 * A pathname is taken as it is: a server rarely reads `%2F` as a slash.
 */
export function addressPaths(url: URL): string[] {
  const inside = hashPathOf(url);
  return inside === undefined ? [url.pathname] : [...new Set([url.pathname, ...routerReadings(inside), routeOfUrl(url)])];
}

/** The path and query inside a hash, as an address of their own, for the rules that read a query; undefined with none. */
export function hashQueryUrl(url: URL): URL | undefined {
  if (!isHashPage(url)) return undefined;
  const inside = url.hash.replace(/^#!?/, '');
  // `about:`, `data:` and `file:` addresses have the origin `null`
  return inside.includes('?') ? new URL(`${url.origin === 'null' ? READ_BASE : url.origin}${inside}`) : undefined;
}

/** Whether the query inside a hash holds a parameter of `listed` (`#/cart?action=delete`), as the query of an address can (D438). */
export function hashQueryListed(url: URL, listed: readonly string[]): boolean {
  const inside = hashQueryUrl(url);
  return inside !== undefined && hasListedQuery(inside, listed);
}

/**
 * Where a document was sent, with the hash page of the address that was asked: a browser keeps the fragment across a
 * redirect unless the redirect names one of its own.
 */
export function keepHashPage(final: string, asked: string): string {
  const to = new URL(pageUrl(final));
  const from = new URL(asked);
  if (!isHashPage(to) && isHashPage(from)) to.hash = from.hash;
  return to.href;
}
