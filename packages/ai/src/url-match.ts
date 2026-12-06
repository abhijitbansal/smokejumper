/** What may follow a pattern inside the path and search string: the end of a segment or of a query value. */
const BOUNDARY = new Set(['/', '?', '&']);

/**
 * Whether a `url` assertion holds. Only the app's own origin matches. The text compared is the
 * path plus the search string (never the hash). A pattern of exactly "/" means the path is "/".
 * Any other pattern must appear whole, start inside the path (so `/login?next=/cart` is not /cart)
 * and end at a boundary: "/cart" matches /cart, /cart/42 and /cart?x=1 but not /cart-error, and
 * "/search?q=sale" does not match /search?q=salesman. With `anchored` the pattern must also start
 * at the beginning of the path, so "goes to /cart" is not satisfied by /shop/cart.
 */
export function urlAssertionHolds(landed: string, baseOrigin: string, pattern: string, anchored = false): boolean {
  let url: URL;
  let origin: string;
  try {
    url = new URL(landed);
    origin = new URL(baseOrigin).origin;
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (pattern === '/') return url.pathname === '/';
  const target = url.pathname + url.search;
  const lastStart = anchored ? 0 : url.pathname.length - 1;
  for (let at = target.indexOf(pattern); at !== -1 && at <= lastStart; at = target.indexOf(pattern, at + 1)) {
    const next = target[at + pattern.length];
    if (next === undefined || pattern.endsWith('/') || BOUNDARY.has(next)) return true;
  }
  return false;
}
