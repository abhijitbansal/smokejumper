/** What may follow a pattern inside the path and search string: the end of a segment or of a query value. */
const BOUNDARY = new Set(['/', '?', '&']);

/**
 * The path a pattern is compared with. Specs and `goto` actions are relative to the path of the base URL
 * (`resolveSpecUrl`), so the base's path prefix is cut off: with a base of `http://host/app/`, `/app/cart` is
 * `/cart` and `/app` is `/`. A landing outside the prefix keeps its full path and never counts as the app's "/".
 */
function appPath(url: URL, base: URL): { path: string; insidePrefix: boolean } {
  const prefix = base.pathname.replace(/\/+$/, '');
  if (prefix === '') return { path: url.pathname, insidePrefix: true };
  if (url.pathname === prefix) return { path: '/', insidePrefix: true };
  if (url.pathname.startsWith(`${prefix}/`)) return { path: url.pathname.slice(prefix.length), insidePrefix: true };
  return { path: url.pathname, insidePrefix: false };
}

/**
 * Whether a `url` assertion holds. Only the app's own origin matches. The text compared is the path
 * (below the base URL's path prefix) plus the search string, never the hash. A pattern of exactly "/"
 * means the path is "/". Any other pattern must appear whole, start inside the path (so
 * `/login?next=/cart` is not /cart) and end at a boundary: "/cart" matches /cart, /cart/42 and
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
  if (pattern === '/') return insidePrefix && path === '/';
  const target = path + url.search;
  const lastStart = anchored ? 0 : path.length - 1;
  for (let at = target.indexOf(pattern); at !== -1 && at <= lastStart; at = target.indexOf(pattern, at + 1)) {
    const next = target[at + pattern.length];
    if (next === undefined || pattern.endsWith('/') || BOUNDARY.has(next)) return true;
  }
  return false;
}
