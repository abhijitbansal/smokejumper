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

  it('when a title says what it is about, neither quotes a text and the fault is not the words', () => {
    const found = merged([
      finding({ category: 'accessibility', title: 'Search field has no visible label', detail: 'No label.' }),
      finding({ route: '/b', category: 'accessibility', title: 'search field has no visible label.', detail: 'Nothing names it.' }),
    ]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('of the words, when the details are equal and nothing is quoted', () => {
    const found = merged([finding({ title: 'Price list uses two currencies', detail: 'Both are shown.' }), finding({ route: '/b', title: 'Price list uses two currencies', detail: 'both are shown' })]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('when two titles word it differently, quote the same text and share half of their words', () => {
    const found = merged([
      finding({ category: 'visual', title: '"More info" link has no underline, unlike other links in the text', detail: 'Only colour marks it.' }),
      finding({ route: '/b', category: 'visual', title: "'More info' link is not underlined while other text links are", detail: "Next to 'sizes', which is underlined." }),
    ]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('where the details hold apostrophes, which are no quote marks', () => {
    const title = 'Search field has no visible label';
    const found = merged([
      finding({ category: 'accessibility', title, detail: "The page's field isn't named and the form's button isn't either." }),
      finding({ route: '/b', category: 'accessibility', title, detail: "The visitor's only hint is the icon's shape, which isn't a name." }),
    ]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('when a visual and a layout finding have one title', () => {
    const found = merged([
      finding({ category: 'visual', title: 'Cookie notice hides the last button', detail: 'd' }),
      finding({ route: '/b', category: 'layout', title: 'Cookie notice hides the last button', detail: 'd' }),
    ]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('when the titles differ only in quote marks, articles and full stops', () => {
    const found = merged([
      finding({ category: 'visual', title: 'The "Copy page" button reads only "Copy"', detail: 'd' }),
      finding({ route: '/b', category: 'visual', title: 'Copy page button reads only Copy.', detail: 'd' }),
    ]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b']]]);
  });

  it('seen at one width on one page and at every width on another, as one of every width that says which was narrow', () => {
    const found = merged([finding({ viewport: 375 }), finding({ route: '/b' })]);

    expect(found).toEqual([finding({ alsoOn: ['/b'], detail: 'The footer says "© 2019". Seen on /a at 375 px. Also on: /b.' })]);
  });

  it('with the width of a page that is not the first kept beside that page', () => {
    const found = merged([finding(), finding({ route: '/b', viewport: 1440 })]);

    expect(found).toEqual([finding({ alsoOn: ['/b'], detail: 'The footer says "© 2019". On /b at 1440 px: the same.' })]);
  });

  it('and keeps the width when all of them have it', () => {
    const found = merged([finding({ viewport: 375 }), finding({ route: '/b', viewport: 375 })]);

    expect(found).toEqual([finding({ viewport: 375, alsoOn: ['/b'], detail: 'The footer says "© 2019". Also on: /b.' })]);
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
    ['two link texts under one title of a use fault', { category: 'ux', title: 'Link goes to the wrong page', detail: 'The link "Terms" opens careers.' }, { category: 'ux', title: 'Link goes to the wrong page', detail: 'The link "Invoice" opens the start.' }],
    ['two picture names under one title of an accessibility fault', { category: 'accessibility', title: 'Image has no text alternative', detail: 'The one beside "Team".' }, { category: 'accessibility', title: 'Image has no text alternative', detail: 'The one beside "Offices".' }],
    ['two typos a picture job reports', { category: 'visual', title: 'Typo in the page heading', detail: 'It says "Pricng".' }, { category: 'visual', title: 'Typo in the page heading', detail: 'It says "Abuot us".' }],
    ['two texts in single quotes', { title: 'Typo in the page heading', detail: "It says 'Pricng'." }, { title: 'Typo in the page heading', detail: "It says 'Abuot us'." }],
    ['two texts in curly single quotes', { title: 'Typo in the page heading', detail: 'It says \u2018Pricng\u2019.' }, { title: 'Typo in the page heading', detail: 'It says \u2018Abuot us\u2019.' }],
    ['two texts in backticks', { category: 'layout', title: 'Code sample runs past the edge', detail: 'It starts `npm install`.' }, { category: 'layout', title: 'Code sample runs past the edge', detail: 'It starts `yarn add`.' }],
    ['a fault of the words quoted on one side only', { title: 'Product price is shown as zero', detail: 'The price of the bag is 0.' }, { title: 'Product price is shown as zero', detail: 'The total reads "$0.00".' }],
    ['one quoted text and that text with a second one', { title: 'Typo in the page heading', detail: '"Pricng"' }, { title: 'Typo in the page heading', detail: '"Pricng" and "Abuot"' }],
    ['a fault of the words with no quoted text and two details', { title: 'Price list uses two currencies', detail: 'Dollars and euros.' }, { title: 'Price list uses two currencies', detail: 'Pounds and yen.' }],
    ['one title with a text of its own on each page', { category: 'layout', title: 'Breadcrumb trail is shown twice', detail: 'It reads "Home / Bags".' }, { category: 'layout', title: 'Breadcrumb trail is shown twice', detail: 'It reads "Home / Shirts".' }],
    ['one typo in the diagrams of two pages', { category: 'visual', title: 'Typo "Recieve" in the order diagram', detail: 'An arrow says "Recieve".' }, { category: 'visual', title: 'Typo "Recieve" in the refund diagram', detail: 'An arrow says "Recieve".' }],
    ['one label in the charts of two pages', { category: 'visual', title: 'Traffic chart axis reads "Vists"', detail: 'd' }, { category: 'visual', title: 'Signup chart axis reads "Vists"', detail: 'd' }],
    ['one quoted button with two faults', { category: 'ux', title: '"Save" button does nothing', detail: 'd' }, { category: 'ux', title: '"Save" button has no label', detail: 'd' }],
    ['one quoted button that fails on one page and wraps on the other', { category: 'ux', title: '"Save" button fails', detail: 'd' }, { category: 'ux', title: '"Save" button wraps', detail: 'd' }],
    ['one title in a content and a visual finding', { category: 'content', title: 'Cookie notice hides the last button', detail: 'd' }, { category: 'visual', title: 'Cookie notice hides the last button', detail: 'd' }],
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

  it.each([
    [[0, 1, 2]],
    [[2, 1, 0]],
    [[1, 0, 2]],
  ])('all three when one matches two that differ, in the order %j', (order) => {
    const title = 'Card button is cut off';
    const all = [
      finding({ category: 'layout', title, detail: 'The button.' }),
      finding({ route: '/b', category: 'layout', title, detail: 'It says "Save".' }),
      finding({ route: '/b', category: 'layout', title, detail: 'It says "Delete".' }),
    ];
    const found = merged(order.map((i) => all[i]));

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual(order.map((i) => [i === 0 ? '/a' : '/b', undefined]));
  });
});

describe('a joined finding loses nothing', () => {
  const title = 'Search field has no visible label';
  const said = (over: Record<string, unknown>) => finding({ category: 'accessibility', title, detail: 'No label beside it.', ...over });

  it('adds a detail that differs, under the page that has it', () => {
    const found = merged([said({ severity: 'high' }), said({ route: '/b', detail: 'Only a magnifier names it.' }), said({ route: '/c' })]);

    expect(found).toEqual([said({ severity: 'high', alsoOn: ['/b', '/c'], detail: 'No label beside it. On /b: Only a magnifier names it. Also on: /c.' })]);
  });

  it('says one detail once for all the pages that have it', () => {
    const found = merged([said({ severity: 'high' }), said({ route: '/b', detail: 'A magnifier only.' }), said({ route: '/c', detail: 'A magnifier only.' })]);

    expect(found.map((f) => f.detail)).toEqual(['No label beside it. On /b, /c: A magnifier only.']);
  });

  it('takes the routes of the run that a member names into alsoOn', () => {
    const found = merged([
      finding({ detail: 'The footer says "© 2019".' }),
      finding({ route: '/b', detail: 'The footer says "© 2019".', evidence: 'also seen on /c' }),
    ]);

    expect(found.map((f) => [f.route, f.alsoOn])).toEqual([['/a', ['/b', '/c']]]);
  });

  it('leaves both when the two details do not fit in one', () => {
    const [one, other] = [said({ detail: `first ${'x'.repeat(600)}` }), said({ route: '/b', detail: `second ${'y'.repeat(600)}` })];

    expect(merged([one, other])).toEqual([one, other]);
  });

  it('keeps the loss and the confidence of the kept one', () => {
    const found = merged([said({ route: '/b', loss: 'other', confidence: 'low' }), said({ severity: 'high', loss: 'kept' })]);

    expect(found).toMatchObject([{ loss: 'kept', confidence: 'high' }]);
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

  it('keeps two findings whose details leave no room to name the other page', () => {
    const long = `${'x'.repeat(980)} "© 2019"`;
    const result = merge([part('answer.json', [finding({ detail: long })]), part('visual-answer-1.json', [finding({ route: '/b', detail: long, loss: 'l' })])]);

    expect(result.ok && result.answer.findings.map((f) => [f.route, f.alsoOn])).toEqual([
      ['/a', undefined],
      ['/b', undefined],
    ]);
  });

  it('counts the pages where the detail has no room for their names, and stays within 1000 characters', () => {
    const detail = `${'x'.repeat(970)}.`;
    const long = `/${'section-'.repeat(5)}`;
    const result = merge([part('answer.json', [finding({ detail, alsoOn: [long, '/c'] })])], ['/a', long, '/c']);

    expect(result.ok && result.answer.findings.map((f) => f.detail)).toEqual([`${detail} Also on 2 more pages.`]);
  });

  it('cuts a detail at its end rather than leave the other pages unsaid', () => {
    const detail = 'word '.repeat(200).trim();
    const [only] = merged([finding({ detail, alsoOn: ['/b', '/c'] })]);

    expect(only?.detail).toMatch(/^(?:word )+word… Also on 2 more pages\.$/);
    expect(only?.detail.length).toBeGreaterThan(990);
    expect(only?.detail.length).toBeLessThanOrEqual(1000);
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
  category: fc.constantFrom('layout', 'visual', 'wording'),
  severity: fc.constantFrom('low', 'medium', 'high'),
  title: fc.constantFrom('Footer copyright year is wrong', 'The price is cut off', 'Typo in heading'),
  detail: fc.constantFrom('It says "© 2019".', 'It says "$10.00".', 'No quoted text.', 'Another line of text.'),
});

const given = (raw: Record<string, unknown>[]) => raw.map((over) => finding(Object.fromEntries(Object.entries(over).filter(([, v]) => v !== undefined))));
const pagesOf = (f: { route: string; alsoOn?: unknown }) => [f.route, ...((f.alsoOn ?? []) as string[])];

prop.prop([fc.array(anyFinding, { maxLength: 8 })])('loses no page, no worst rating and no detail of any finding', (raw) => {
  const all = given(raw);
  const out = merged(all);
  const RANK = { low: 0, medium: 1, high: 2 } as Record<string, number>;

  for (const f of all) {
    // some finding of the outcome covers its pages, is rated at least as badly and still says what it said
    const covering = out.filter(
      (o) => pagesOf(f).every((page) => pagesOf(o).includes(page)) && (RANK[o.severity] as number) >= (RANK[f.severity as string] as number) && o.detail.includes(f.detail as string),
    );
    expect(covering.length).toBeGreaterThan(0);
  }
  expect(out.length).toBeLessThanOrEqual(all.length);
});

prop.prop([fc.array(anyFinding, { maxLength: 8 }).chain((raw) => fc.tuple(fc.constant(raw), fc.shuffledSubarray(raw, { minLength: raw.length })))])(
  'gives the same findings for any order of the input',
  ([raw, shuffled]) => {
    // the number that tells two alike findings apart is given by their place, and is no part of the join
    const set = (all: Record<string, unknown>[]) => merged(given(all)).map((f) => JSON.stringify({ ...f, title: f.title.replace(/ \(\d+\)$/, '') })).sort();

    expect(set(shuffled)).toEqual(set(raw));
  },
);
