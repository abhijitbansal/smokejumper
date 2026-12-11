/**
 * Resolves a spec's `url` (or `route`) against `baseURL`: a path starting with "/" is relative to the
 * path of baseURL, so `/checkout` against `http://host/app` is `http://host/app/checkout`. For every
 * value that is not a URL with a scheme, the origin is baseURL's: `//evil.example/x` is a path under
 * baseURL, not a host. A URL with a scheme is returned as it is, so its origin is its own; the spec
 * schema never lets one through (a spec `url` must start with a single "/"), and a caller that takes a
 * path from elsewhere (a flow's `goto` step) compares the origin of the result with baseURL's itself.
 */
export function resolveSpecUrl(baseURL: string, rel: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rel)) return rel;
  const base = new URL(baseURL);
  const prefix = base.pathname.replace(/\/+$/, '');
  return new URL(`${base.origin}${prefix}${rel.startsWith('/') ? rel : `/${rel}`}`).href;
}
