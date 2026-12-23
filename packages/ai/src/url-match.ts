import { redactText } from '@smokejumper/core';

/** What may follow a pattern inside the compared text: the end of a segment or of a query value. */
const BOUNDARY = new Set(['/', '?', '&']);

/**
 * The path a pattern is compared with. Specs and `goto` actions are relative to the path of the base URL
 * (`resolveSpecUrl`), so the base's path prefix is cut off: with a base of `http://host/app/`, `/app/cart` is
 * `/cart` and `/app` is `/`. A landing outside the prefix never matches any pattern.
 */
function appPath(url: URL, base: URL): { path: string; insidePrefix: boolean } {
  const prefix = base.pathname.replace(/\/+$/, '');
  if (prefix === '') return { path: url.pathname, insidePrefix: true };
  if (url.pathname === prefix) return { path: '/', insidePrefix: true };
  if (url.pathname.startsWith(`${prefix}/`)) return { path: url.pathname.slice(prefix.length), insidePrefix: true };
  return { path: url.pathname, insidePrefix: false };
}

/**
 * The paths that name the page at `path` (D459): a static server serves the page `/x` as `/x.html` or as
 * `/x/index.html`. The path as it is comes first and is always one of them, so what held before still holds.
 */
function samePagePaths(path: string): string[] {
  if (path.endsWith('/index.html')) {
    const folder = path.slice(0, -'index.html'.length);
    return [path, folder, folder.slice(0, -1) || '/'];
  }
  return path.endsWith('.html') ? [path, path.slice(0, -'.html'.length)] : [path];
}

/** Whether `pattern` stands in `path + rest`, from a start and to an end that the rule of `urlAssertionHolds` allows. */
function appears(path: string, rest: string, pattern: string, anchored: boolean): boolean {
  const target = path + rest;
  // a pattern of the hash alone ("#/cart") starts where the hash does, after the path
  const hashAt = pattern.startsWith('#') ? target.indexOf('#') : -1;
  for (let at = target.indexOf(pattern); at !== -1; at = target.indexOf(pattern, at + 1)) {
    if (anchored ? at !== 0 : at >= path.length && at !== hashAt) continue;
    const next = target[at + pattern.length];
    // a pattern that does not start with "/" or "#" must start at a segment or query-value boundary, not inside a word
    const startsAtBoundary = pattern.startsWith('/') || pattern.startsWith('#') || at === 0 || BOUNDARY.has(target[at - 1] as string);
    if (startsAtBoundary && (next === undefined || pattern.endsWith('/') || BOUNDARY.has(next))) return true;
  }
  return false;
}

/**
 * Whether a `url` assertion holds. Only the app's own origin matches. The text compared is the path
 * (below the base URL's path prefix) plus the search string; the hash is added only for a pattern that
 * holds a "#" (D459). A path that ends in `.html` or `/index.html` also reads without it (`samePagePaths`).
 * A pattern of exactly "/" means the path is "/". Any other pattern must appear whole, start inside the
 * path (so `/login?next=/cart` is not /cart) and end at a boundary: "/cart" matches /cart, /cart/42 and
 * /cart?x=1 but not /cart-error, and "/search?q=sale" does not match /search?q=salesman. With `anchored`
 * the pattern must also start at the beginning of the path, so "goes to /cart" is not satisfied by /shop/cart.
 */
export function urlAssertionHolds(landed: string, baseURL: string, pattern: string, anchored = false): boolean {
  let url: URL;
  let base: URL;
  try {
    url = new URL(landed);
    base = new URL(baseURL);
  } catch {
    return false;
  }
  if (url.origin !== base.origin) return false;
  const { path, insidePrefix } = appPath(url, base);
  if (!insidePrefix) return false;
  const paths = samePagePaths(path);
  if (pattern === '/') return paths.includes('/');
  const hashed = pattern.includes('#');
  const rest = url.search + (hashed ? url.hash : '');
  // "/docs" holds on the folder "/docs/"; with a "#part" after it the slash would stand between them
  const folder = hashed && path.length > 1 && path.endsWith('/') ? [path.slice(0, -1)] : [];
  return [...paths, ...folder].some((candidate) => appears(candidate, rest, pattern, anchored));
}

/**
 * Whether the error of a flow says that its page went to another origin: `OffOriginError` of a step, or `urlMismatch`
 * below. A picture taken after such a flow may show another site.
 */
export function saysOffOrigin(error: string): boolean {
  return /navigated off-origin to |the page is on \S+, not /.test(error);
}

/**
 * Why a `url` assertion did not hold. The whole address is shown, hash included, so that a step which moved to a
 * `#part` does not read as a click that did nothing; a credential in it is masked (D178), before the text reaches a
 * model that is asked for a new assertion.
 */
export function urlMismatch(landed: string, baseURL: string, pattern: string): string {
  const url = new URL(landed);
  const base = new URL(baseURL);
  if (url.origin !== base.origin) return `the page is on ${url.origin}, not ${base.origin}`;
  return `the URL ${redactText(`${url.pathname}${url.search}${url.hash}`)} does not match ${JSON.stringify(pattern)}`;
}
