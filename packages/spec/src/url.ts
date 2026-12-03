/**
 * Resolves a spec's `url` (or `route`) against `baseURL`: a path starting with "/" is relative to the
 * path of baseURL, so `/checkout` against `http://host/app` is `http://host/app/checkout`. An absolute
 * URL is returned as it is. The origin is always baseURL's.
 */
export function resolveSpecUrl(baseURL: string, rel: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rel)) return rel;
  const base = new URL(baseURL);
  const prefix = base.pathname.replace(/\/+$/, '');
  return new URL(`${base.origin}${prefix}${rel.startsWith('/') ? rel : `/${rel}`}`).href;
}
