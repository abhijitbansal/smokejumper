import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import type { ReviewFinding } from '@smokejumper/core';
import { mergeAnswers } from '../src/commands/review-merge';

// One fault filed once per page is one finding of the report: it keeps the worst rating and names the other pages in `alsoOn`.
// Two faults are never one: in doubt both stay.

const ROUTES = ['/a', '/b', '/c'];

const finding = (over: Record<string, unknown> = {}) => ({
  route: '/a',
  category: 'wording',
  severity: 'low',
  confidence: 'high',
  title: 'Footer copyright year is wrong',
  detail: 'The footer says "© 2019".',
  evidence: 'e',
  ...over,
});

const part = (file: string, findings: unknown[], rest: Record<string, unknown> = {}) => ({ file, rest: { reviewer: {}, findings, ...rest }, specUpdates: undefined });

const merge = (parts: ReturnType<typeof part>[], routes: string[] = ROUTES) =>
  mergeAnswers(parts, { context: { routes, widths: [375, 1440], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings: [], known: [] });

/** The findings of one answer file after the ingest; fails on a refused answer. */
function merged(findings: unknown[], rest: Record<string, unknown> = {}): ReviewFinding[] {
  const result = merge([part('answer.json', findings, rest)]);
  expect(result).toMatchObject({ ok: true });
  return result.ok ? result.answer.findings : [];
}

describe('the review ingest joins one fault of several pages', () => {
  it('into one finding with the worst rating, the other pages in alsoOn and in its detail', () => {
    const result = merge([part('answer.json', [finding(), finding({ route: '/b', severity: 'high' }), finding({ route: '/c' })])]);

    expect(result.ok && result.answer.findings).toEqual([finding({ route: '/b', severity: 'high', alsoOn: ['/a', '/c'], detail: 'The footer says "© 2019". Also on: /a, /c.' })]);
    expect(result.joins).toEqual([{ into: finding({ route: '/b', severity: 'high', alsoOn: ['/a', '/c'], detail: 'The footer says "© 2019". Also on: /a, /c.' }), joined: 3 }]);
  });

  it('across the files of one ingest', () => {
    const result = merge([part('answer.json', [finding()]), part('visual-answer-1.json', [finding({ route: '/b', loss: 'l' })])]);

    expect(result.ok && result.answer.findings.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('when the titles differ and the same text has the same kind of fault', () => {
    const found = merged([
      finding({ category: 'layout', title: 'The price is cut off', detail: 'The price "$10.00" ends at the edge.' }),
      finding({ route: '/b', category: 'layout', title: 'Price is clipped on the card', detail: 'The text "$10.00" is not whole.' }),
    ]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('when a title says what it is about and neither quotes a text', () => {
    const found = merged([finding({ title: 'Search field has no visible label', detail: 'No label.' }), finding({ route: '/b', title: 'search field has no visible label.', detail: 'Nothing names it.' })]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('of a page template, where each page quotes its own text under one title', () => {
    const found = merged([
      finding({ category: 'layout', title: 'Breadcrumb trail is shown twice', detail: 'It reads "Home / Bags".' }),
      finding({ route: '/b', category: 'layout', title: 'Breadcrumb trail is shown twice', detail: 'It reads "Home / Shirts".' }),
    ]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('when the titles differ only in quote marks, articles and full stops', () => {
    const found = merged([finding({ title: 'The "Copy page" button reads only "Copy"', detail: 'd' }), finding({ route: '/b', title: 'Copy page button reads only Copy.', detail: 'd' })]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('seen at one width on one page and at every width on another, as one of every width', () => {
    const found = merged([finding({ viewport: 375 }), finding({ route: '/b' })]);

    expect(found).toHaveLength(1);
    expect(found[0]).not.toHaveProperty('viewport');
  });

  it('with the loss and the suggestion of a joined one when the kept one has none', () => {
    const found = merged([finding({ severity: 'high' }), finding({ route: '/b', loss: 'A visitor mistrusts the site.', suggestion: 'Write the year.' })]);

    expect(found).toMatchObject([{ route: '/a', loss: 'A visitor mistrusts the site.', suggestion: 'Write the year.' }]);
  });
});

describe('the review ingest keeps apart', () => {
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['two categories', {}, { category: 'layout' }],
    ['two quoted texts under one title', { title: 'Typo in the page heading', detail: 'It says "Pricng".' }, { title: 'Typo in the page heading', detail: 'It says "Abuot".' }],
    ['a header and a footer', { title: 'Header logo link is broken', detail: 'd' }, { title: 'Footer logo link is broken', detail: 'd' }],
    ['a short title with no quoted text', { title: 'Typo in heading', detail: 'd' }, { title: 'Typo in heading', detail: 'd' }],
    ['two widths', { viewport: 375 }, { viewport: 1440 }],
    ['two titles with no quoted text', { title: 'Search field has no visible label', detail: 'd' }, { title: 'Sort field has no visible label', detail: 'd' }],
    ['the same words in another order', { title: 'Banner covers the menu button', detail: 'd' }, { title: 'Menu button covers the banner', detail: 'd' }],
    ['one quoted text under two kinds of fault', { title: 'The price is cut off', detail: '"$10.00"' }, { title: 'The price is hard to read', detail: '"$10.00"' }],
  ])('%s', (_name, one, other) => {
    const found = merged([finding(one), finding({ route: '/b', ...other })]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([
      ['/a', undefined],
      ['/b', undefined],
    ]);
  });

  it('two findings of one page, which the answer numbers instead', () => {
    const found = merged([finding(), finding()]);

    expect(found.map((f) => f.title)).toEqual(['Footer copyright year is wrong', 'Footer copyright year is wrong (2)']);
  });

  it('a finding that only matches one of the pages already joined', () => {
    // the first quotes nothing, so it matches both: the third must still differ from the second
    const title = 'Typo in the page heading';
    const found = merged([finding({ title, detail: 'd' }), finding({ route: '/b', title, detail: '"Pricng"' }), finding({ route: '/c', title, detail: '"Abuot"' })]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([
      ['/a', ['/b']],
      ['/c', undefined],
    ]);
  });
});

describe('alsoOn written by the reviewer', () => {
  it('is kept without the own route and doubles, and said in the detail', () => {
    const found = merged([finding({ alsoOn: ['/b', '/a', '/b', '/c'] })]);

    expect(found).toEqual([finding({ alsoOn: ['/b', '/c'], detail: 'The footer says "© 2019". Also on: /b, /c.' })]);
  });

  it('adds nothing to a detail that names the pages already', () => {
    const found = merged([finding({ alsoOn: ['/b'], detail: 'The same on /b.' })]);

    expect(found[0]?.detail).toBe('The same on /b.');
  });

  it('is dropped when it holds only the own route', () => {
    expect(merged([finding({ alsoOn: ['/a'] })])).toEqual([finding()]);
  });

  it('is refused for a route the run does not have', () => {
    const result = merge([part('answer.json', [finding({ alsoOn: ['/b', '/nope'] })])]);

    expect(result).toEqual({ ok: false, errors: ['routes of this run: /a, /b, /c', 'findings[0].alsoOn[1]: "/nope" is not a route of this run'] });
  });

  it('takes the single filing of the same fault on a listed page into it', () => {
    const found = merged([finding({ alsoOn: ['/b'] }), finding({ route: '/b', severity: 'medium' })]);

    expect(found.map((f) => [f.route, f.alsoOn, f.severity])).toEqual([['/b', ['/a'], 'medium']]);
  });

  it('is not lost when a later file repeats the finding on the same page', () => {
    const result = merge([part('answer.json', [finding()]), part('visual-answer-1.json', [finding({ alsoOn: ['/c'], loss: 'l' })])]);

    expect(result.ok && result.answer.findings.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/c']]]);
  });

  it('counts as naming a page for the warning of something found and not written', () => {
    const result = merge([part('visual-answer-1.json', [finding({ alsoOn: ['/b'], loss: 'l' })], { answers: [{ route: '/b', question: 9, found: true }] })]);

    expect(result.warnings).toEqual([]);
  });
});

describe('what the detail of a joined finding names', () => {
  const routes = Array.from({ length: 30 }, (_, i) => `/products/number-${i + 1}`);

  it('at most ten pages, and counts the rest, while alsoOn holds them all', () => {
    const result = merge(
      [
        part(
          'answer.json',
          routes.map((route) => finding({ route })),
        ),
      ],
      routes,
    );
    const [only] = result.ok ? result.answer.findings : [];

    expect(only?.alsoOn).toEqual(routes.slice(1));
    expect(only?.detail).toBe(`The footer says "© 2019". Also on: ${routes.slice(1, 11).join(', ')} and 19 more.`);
  });

  it('stays within the 1000 characters an answer may hold, also checked again with several files', () => {
    const long = `${'x'.repeat(980)} "© 2019"`;
    const result = merge([part('answer.json', [finding({ detail: long })]), part('visual-answer-1.json', [finding({ route: '/b', detail: long, loss: 'l' })])]);

    expect(result.ok && result.answer.findings.map((f) => [f.detail, f.alsoOn])).toEqual([[long, ['/b']]]);
  });
});

it('holds the limit of 200 against what is left after the join', () => {
  const findings = (route: string) => Array.from({ length: 101 }, (_, i) => finding({ route, title: `Footer link number ${i} is broken`, loss: 'l' }));
  const result = merge([part('answer.json', findings('/a')), part('visual-answer-1.json', findings('/b'))]);

  expect(result.ok && result.answer.findings.length).toBe(101);
});

const anyFinding = fc.record({
  route: fc.constantFrom(...ROUTES),
  alsoOn: fc.option(fc.subarray(ROUTES), { nil: undefined }),
  viewport: fc.constantFrom(375, 1440, undefined),
  category: fc.constantFrom('layout', 'wording'),
  severity: fc.constantFrom('low', 'medium', 'high'),
  title: fc.constantFrom('Footer copyright year is wrong', 'The price is cut off', 'Typo in heading'),
  detail: fc.constantFrom('It says "© 2019".', 'It says "$10.00".', 'No quoted text.'),
});

prop.prop([fc.array(anyFinding, { maxLength: 8 })])('loses no page and no worst rating of any finding', (raw) => {
  const given = raw.map((over) => finding(Object.fromEntries(Object.entries(over).filter(([, v]) => v !== undefined))));
  const out = merged(given);
  const RANK = { low: 0, medium: 1, high: 2 } as Record<string, number>;
  const pagesOf = (f: { route: string; alsoOn?: unknown }) => [f.route, ...((f.alsoOn ?? []) as string[])];

  for (const f of given) {
    // some finding of the outcome covers its pages, says its category and is rated at least as badly
    const covering = out.filter((o) => o.category === f.category && pagesOf(f).every((page) => pagesOf(o).includes(page)) && (RANK[o.severity] as number) >= (RANK[f.severity as string] as number));
    expect(covering.length).toBeGreaterThan(0);
  }
  expect(out.length).toBeLessThanOrEqual(given.length);
});
