import { describe, expect, it } from 'vitest';
import { draftFromPlannerOutput, type DraftSpecResult } from '@smokejumper/ai';
import { LEGEND_BEGIN, legendText, parseSpec, readMarks, resolveSpecUrl, serializeSpec } from '@smokejumper/spec';
import { draftSpecUrl, draftUrl, runDraftText } from '../src/commands/drafts';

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
    ['a query after the base path does not make the route another path (D230)', 'https://host/docs', '/docs?tab=1', 'https://host/docs?tab=1'],
    ['a fragment after the base path does not either', 'https://host/docs', '/docs#top', 'https://host/docs#top'],
    ['a query on a route under the base path is kept', 'https://host/docs', '/docs/about?tab=1', 'https://host/docs/about?tab=1'],
    ['a route that only shares the first letters, with a query, is a path under the base (control)', 'https://host/docs', '/docsify?x=1', 'https://host/docs/docsify?x=1'],
  ])('%s', (_name, baseURL, route, expected) => {
    expect(draftUrl(baseURL, route)).toBe(expected);
  });
});

/**
 * An approved draft is run with the same `--base-url`, and the run puts the path of baseURL in front of a spec's `url`
 * or route (D120). A route that already carries that path (D149) would be run at `/docs/docs/about`, so the draft
 * writes a `url` relative to the path of baseURL (D228). Every other route writes none.
 */
describe('draftSpecUrl: the url a draft carries so its run URL is the URL it was drafted at', () => {
  it.each([
    ['a route under the base path gets the rest of the path', 'https://host/docs', '/docs/about', '/about', 'https://host/docs/about'],
    ['a nested route', 'https://host/docs', '/docs/guide/intro', '/guide/intro', 'https://host/docs/guide/intro'],
    ['a trailing slash on baseURL does not matter', 'https://host/docs/', '/docs/about', '/about', 'https://host/docs/about'],
    ['a nested base path', 'https://host/a/b', '/a/b/about', '/about', 'https://host/a/b/about'],
    ['the base path itself is the root of the app (the run adds a slash, which the app redirects)', 'https://host/docs', '/docs', '/', 'https://host/docs/'],
    ['the query of baseURL plays no part', 'https://host/docs?x=1', '/docs/about', '/about', 'https://host/docs/about'],
    ['a query on the base path itself stays a query of the root', 'https://host/docs', '/docs?tab=1', '/?tab=1', 'https://host/docs/?tab=1'],
  ])('%s', (_name, baseURL, route, url, runUrl) => {
    expect(draftSpecUrl(baseURL, route)).toBe(url);
    expect(resolveSpecUrl(baseURL, url)).toBe(runUrl);
  });

  it.each([
    ['baseURL without a path (control: the route is already complete)', 'https://host', '/docs/about'],
    ['baseURL with a root path only', 'https://host/', '/docs/about'],
    ['a route that does not start with the base path', 'https://host/docs', '/about'],
    ['a route that only shares the first letters with the base path', 'https://host/docs', '/docsify/x'],
  ])('carries no url when %s', (_name, baseURL, route) => {
    expect(draftSpecUrl(baseURL, route)).toBeUndefined();
  });
});

/**
 * A user copies a file of `<run>/drafts/` into the specs folder, so it is a spec file smokejumper wrote: it has the legend
 * and the marks (D351). `runDraftText` is the pure text of one such file.
 */
describe('runDraftText: the text a run writes into <run>/drafts/', () => {
  const DAY = '2026-12-19';
  const made = draftFromPlannerOutput({ route: '/docs/about', url: 'https://host/docs/about' }, { purpose: 'Says who we are.', flows: [], invariants: ['It has a heading'] }, 'A note.');

  it('gives a model draft the legend and the marks, and parses to the draft with the url of the base path', () => {
    const text = runDraftText('https://host/docs', '/docs/about', made, DAY);
    expect(text.split(LEGEND_BEGIN)).toHaveLength(2);
    expect(readMarks(text, 'md')).toEqual({
      route: { source: 'plan' },
      url: { source: 'plan' },
      purpose: { source: 'ai', detail: `the planner model, ${DAY}` },
      invariants: { source: 'ai', detail: `the planner model, ${DAY}` },
      status: { source: 'plan' },
    });
    const spec = parseSpec(text, '/s/about.md', '/s').spec;
    expect([spec.frontmatter.route, spec.frontmatter.url, spec.frontmatter.purpose, spec.frontmatter.invariants, spec.frontmatter.status, spec.body.trim()]).toEqual([
      '/docs/about',
      '/about',
      'Says who we are.',
      ['It has a heading'],
      'draft',
      'A note.',
    ]);
  });

  it('names the model the planner call used, when the caller gives it', () => {
    const text = runDraftText('https://host', '/about', made, DAY, { model: 'claude-sonnet-5-5' });
    expect(readMarks(text, 'md').purpose).toEqual({ source: 'ai', detail: `claude-sonnet-5-5, ${DAY}` });
  });

  it('gives a skeleton the legend and marks its purpose from: plan skeleton, with no from: ai', () => {
    const skeleton: DraftSpecResult = {
      frontmatter: { route: '/about', purpose: 'About', sources: [], flows: [], invariants: [], checks: {}, status: 'draft' },
      body: 'TODO.',
      drafted: 'skeleton',
    };
    const text = runDraftText('https://host', '/about', skeleton, DAY);
    expect(text.split(LEGEND_BEGIN)).toHaveLength(2);
    expect(readMarks(text, 'md')).toEqual({ route: { source: 'plan' }, purpose: { source: 'plan skeleton' }, status: { source: 'plan' } });
    expect(text.replace(legendText(), '')).not.toContain('from: ai'); // the legend itself explains the word
  });

  it('parses to the same spec as the text without the legend and the marks', () => {
    const plain = parseSpec(serializeSpec({ ...made.frontmatter, url: '/about' }, made.body), '/s/about.md', '/s').spec;
    const spec = parseSpec(runDraftText('https://host/docs', '/docs/about', made, DAY), '/s/about.md', '/s').spec;
    expect([spec.frontmatter, spec.body]).toEqual([plain.frontmatter, plain.body]);
  });
});
