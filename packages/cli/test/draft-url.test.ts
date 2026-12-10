import { describe, expect, it } from 'vitest';
import { draftUrl } from '../src/commands/drafts';

/**
 * `computeImpact` reports a new route as the browser sees it, basePath included (D149), and
 * `--base-url` may already carry that basePath, so the draft step must not add it twice (D227).
 */
describe('draftUrl: the URL a draft visits for a new route', () => {
  it.each([
    ['baseURL already has the basePath: the route is not prefixed twice', 'https://host/docs', '/docs/about', 'https://host/docs/about'],
    ['the route is the basePath itself (the home page of a basePath app)', 'https://host/docs', '/docs', 'https://host/docs'],
    ['a trailing slash on baseURL does not matter', 'https://host/docs/', '/docs/about', 'https://host/docs/about'],
    ['a nested basePath', 'https://host/a/b', '/a/b/about', 'https://host/a/b/about'],
    ['baseURL without a path: the route is already complete (control)', 'https://host', '/docs/about', 'https://host/docs/about'],
    ['baseURL with a path the route does not start with follows resolveSpecUrl (control)', 'https://host/docs', '/about', 'https://host/docs/about'],
    ['a route that only shares the first letters with the base path is a path under it (control)', 'https://host/docs', '/docsify/x', 'https://host/docs/docsify/x'],
    ['the port and scheme of baseURL are kept', 'http://127.0.0.1:3000/docs', '/docs/about', 'http://127.0.0.1:3000/docs/about'],
  ])('%s', (_name, baseURL, route, expected) => {
    expect(draftUrl(baseURL, route)).toBe(expected);
  });
});
