import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import type { ReviewFinding } from '@smokejumper/core';
import { mergeAnswers } from '../src/commands/review-merge';

// One fault filed once per page is one finding of the report: same category, same title and same quoted texts on two routes.
// It keeps the worst rating, names the other routes in `alsoOn` and loses nothing its members said.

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

const merge = (parts: ReturnType<typeof part>[], routes: string[] = ROUTES, pack?: string[]) =>
  mergeAnswers(parts, {
    context: { routes, widths: [375, 1440], invariants: [], ...(pack === undefined ? {} : { pack: { routes: pack.map((route) => ({ route, urls: [] })), widths: [375, 1440] } }) },
    refreshable: [],
    judgeOnly: false,
    codeFindings: [],
    known: [],
  });

/** The findings of one answer file after the ingest; fails on a refused answer. */
function merged(findings: unknown[], routes: string[] = ROUTES): ReviewFinding[] {
  const result = merge([part('answer.json', findings)], routes);
  expect(result).toMatchObject({ ok: true });
  return result.ok ? result.answer.findings : [];
}

const pages = (found: ReviewFinding[]) => found.map((f) => [f.route, f.alsoOn]);
const APART = [
  ['/a', undefined],
  ['/b', undefined],
];

describe('the review ingest joins one fault of several pages', () => {
  it('into one finding with the worst rating, the other pages in alsoOn and in its detail', () => {
    const result = merge([part('answer.json', [finding(), finding({ route: '/b', severity: 'high' }), finding({ route: '/c' })])]);

    expect(result.ok && result.answer.findings).toEqual([finding({ route: '/b', severity: 'high', alsoOn: ['/a', '/c'], detail: 'The footer says "© 2019". Also on: /a, /c.' })]);
    expect(result.joins).toEqual([{ into: finding({ route: '/b', severity: 'high', alsoOn: ['/a', '/c'], detail: 'The footer says "© 2019". Also on: /a, /c.' }), joined: 3 }]);
  });

  it('across the files of one ingest', () => {
    const result = merge([part('answer.json', [finding()]), part('visual-answer-1.json', [finding({ route: '/b', loss: 'l' })])]);

    expect(result.ok && pages(result.answer.findings)).toEqual([['/a', ['/b']]]);
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    [
      'titles that differ in case, quote marks, an article and the full stop',
      { category: 'visual', title: 'The "Copy page" button reads only "Copy"', detail: 'd' },
      { category: 'visual', title: "'Copy page' button reads only «copy».", detail: 'd' },
    ],
    [
      'details with apostrophes, which are no quote marks',
      { category: 'accessibility', title: 'Search field has no visible label', detail: "The page's field isn't named and the form's button isn't either." },
      { category: 'accessibility', title: 'Search field has no visible label', detail: "The visitor's only hint is the icon's shape, which isn't a name." },
    ],
    ['a text quoted with no-break spaces and without', { title: 'Typo in the page heading', detail: 'It says «\u00a0Pricng\u00a0».' }, { title: 'Typo in the page heading', detail: 'It says "Pricng".' }],
    ['one title and equal details in a category of the words', { title: 'Price list uses two currencies', detail: 'Both are shown.' }, { title: 'Price list uses two currencies', detail: 'both are shown' }],
    ['one width', { viewport: 375 }, { viewport: 375 }],
  ])('with %s', (_name, one, other) => {
    const found = merged([finding(one), finding({ route: '/b', ...other })]);

    expect(pages(found)).toEqual([['/a', ['/b']]]);
  });
});

describe('the review ingest keeps apart', () => {
  const heading = 'Typo in the page heading';
  const says = (detail: string) => ({ category: 'layout', title: heading, detail });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['two categories', {}, { category: 'layout' }],
    ['one title in a visual and a layout finding', { category: 'visual' }, { category: 'layout' }],
    ['a button that does not open and one that does not close', { category: 'ux', title: '"Menu" button does not open the list' }, { category: 'ux', title: '"Menu" button does not close the list' }],
    ['two edges', { category: 'layout', title: '"Save" button is cut off at the left edge' }, { category: 'layout', title: '"Save" button is cut off at the right edge' }],
    ['two wordings of one title', { category: 'layout', title: 'The price is cut off' }, { category: 'layout', title: 'Price is clipped on the card' }],
    ['the same words in another order', { category: 'visual', title: 'Banner covers the menu button' }, { category: 'visual', title: 'Menu button covers the banner' }],
    ['two titles that differ in signs', { category: 'layout', title: 'C++ sample runs past the edge' }, { category: 'layout', title: 'C# sample runs past the edge' }],
    ['two widths', { viewport: 375 }, { viewport: 1440 }],
    ['one width and every width', { viewport: 375 }, {}],
    ['two quoted texts', says('It says "Pricng".'), says('It says "Abuot".')],
    ['two texts in single quotes', says("It says 'Pricng'."), says("It says 'Abuot us'.")],
    ['two texts in curly single quotes', says('It says ‘Pricng’.'), says('It says ‘Abuot us’.')],
    ['two texts in backticks', says('It starts `npm install`.'), says('It starts `yarn add`.')],
    ['two texts in guillemets', says('It says «Pricng».'), says('It says «Abuot us».')],
    ['two texts in low and high quotes', says('It says „Pricng“.'), says('It says „Abuot us“.')],
    ['two texts in corner brackets', says('It says 「Pricng」.'), says('It says 「Abuot us」.')],
    ['two texts of one character', says('The button "+" has no name.'), says('The button "×" has no name.')],
    ['two punctuation marks of one character', says('The button "!" has no name.'), says('The button "." has no name.')],
    ['a low and high quote before a curly one', says('It says „Pricng“ by “Home”.'), says('It says „Abuot“ by “Home”.')],
    ['one quoted text and that text with a second one', says('"Pricng"'), says('"Pricng" and "Abuot"')],
    ['a fault of the words quoted on one side only', { title: 'Product price is shown as zero', detail: 'The price of the bag is 0.' }, { title: 'Product price is shown as zero', detail: 'The total reads "$0.00".' }],
    ['a fault of the words with no quoted text and two details', { title: heading, detail: 'It says Pricng.' }, { title: heading, detail: 'It says Abuot us.' }],
  ])('%s', (_name, one, other) => {
    const found = merged([finding(one), finding({ route: '/b', ...other })]);

    expect(pages(found)).toEqual(APART);
  });

  it.each([
    [[0, 1, 2]],
    [[2, 1, 0]],
    [[1, 0, 2]],
  ])('all of one kind when one page has two of them, in the order %j', (order) => {
    const card = (route: string, detail: string) => finding({ route, category: 'layout', title: 'Card button is cut off', detail });
    const all = [card('/a', 'The button.'), card('/b', 'The first card.'), card('/b', 'The third card.')];
    const found = merged(order.map((i) => all[i]));

    expect(found.map((f) => [f.detail, f.alsoOn])).toEqual(order.map((i) => [all[i]?.detail, undefined]));
  });
});

describe('a joined finding loses nothing', () => {
  const title = 'Search field has no visible label';
  const said = (over: Record<string, unknown> = {}) => finding({ category: 'accessibility', title, detail: 'No label beside it.', ...over });

  it('adds a detail that differs, under the page that has it', () => {
    const found = merged([said({ severity: 'high' }), said({ route: '/b', detail: 'Only a magnifier names it.' }), said({ route: '/c' })]);

    expect(found).toEqual([said({ severity: 'high', alsoOn: ['/b', '/c'], detail: 'No label beside it. On /b: Only a magnifier names it. Also on: /c.' })]);
  });

  it('adds the evidence, the loss and the suggestion that differ, each in its own field and under its page', () => {
    const own = { evidence: 'screenshots/a@375.png', loss: 'A search is not found.', suggestion: 'Add a label.' };
    const other = { evidence: 'screenshots/b@375.png', loss: 'A visitor guesses.', suggestion: 'Name the field.' };
    const found = merged([said({ severity: 'high', ...own }), said({ route: '/b', ...other })]);

    expect(found).toEqual([
      said({
        severity: 'high',
        alsoOn: ['/b'],
        detail: 'No label beside it. Also on: /b.',
        evidence: 'screenshots/a@375.png. On /b: screenshots/b@375.png',
        loss: 'A search is not found. On /b: A visitor guesses.',
        suggestion: 'Add a label. On /b: Name the field.',
      }),
    ]);
  });

  it('gives the loss and the suggestion of another page only with that page beside them', () => {
    const found = merged([said({ severity: 'high' }), said({ route: '/b', loss: 'No message is sent.', suggestion: 'Post the form.' })]);

    expect(found).toMatchObject([{ route: '/a', loss: 'On /b: No message is sent.', suggestion: 'On /b: Post the form.' }]);
  });

  // `suggestion` may be empty in an answer: there is nothing of it to put under a page
  it.each([
    ['neither has another', {}, ''],
    ['the kept one has one', { suggestion: 'Add a label.' }, 'Add a label.'],
  ])('puts no page over an empty suggestion when %s', (_name, kept, suggestion) => {
    const [only] = merged([said({ severity: 'high', ...kept }), said({ route: '/b', suggestion: '' })]);

    expect(only?.alsoOn).toEqual(['/b']);
    expect(only?.suggestion ?? '').toBe(suggestion);
  });

  it('says one text once for all the pages that have it', () => {
    const found = merged([said({ severity: 'high' }), said({ route: '/b', detail: 'A magnifier only.' }), said({ route: '/c', detail: 'A magnifier only.' })]);

    expect(found.map((f) => f.detail)).toEqual(['No label beside it. On /b, /c: A magnifier only.']);
  });

  it.each([
    ['detail', 600],
    ['evidence', 300],
    ['loss', 300],
    ['suggestion', 300],
  ])('leaves both when the two do not fit in the %s of one', (field, length) => {
    const [one, other] = [said({ [field]: `first ${'x'.repeat(length)}` }), said({ route: '/b', [field]: `second ${'y'.repeat(length)}` })];

    expect(merged([one, other])).toEqual([one, other]);
  });

  it('keeps the confidence of the kept one', () => {
    const found = merged([said({ route: '/b', confidence: 'low' }), said({ severity: 'high' })]);

    expect(found).toMatchObject([{ confidence: 'high' }]);
  });
});

describe('the pages of a joined finding', () => {
  it('are those of its members only, never one that a text mentions', () => {
    const link = { category: 'ux', title: 'Footer link opens the wrong page', detail: 'The first link in the footer opens /careers, unlike on /c.', evidence: 'seen on /careers' };
    const found = merged([finding(link), finding({ ...link, route: '/b' })], ['/a', '/b', '/c', '/careers']);

    expect(pages(found)).toEqual([['/a', ['/b']]]);
  });

  it('may be pages the pack did not show, also with several answer files', () => {
    const overlap = { category: 'visual', title: 'Card titles overlap the pictures', detail: 'The titles lie on the pictures.' };
    const files = [part('answer.json', [finding(overlap)]), part('visual-answer-1.json', [finding({ ...overlap, route: '/pricing', loss: 'A title is not read.' })])];
    const result = merge(files, ['/a', '/b', '/pricing'], ['/a', '/b']);

    expect(result).toMatchObject({ ok: true });
    expect(result.ok && pages(result.answer.findings)).toEqual([['/a', ['/pricing']]]);
  });

  it('are still refused when a file writes one the pack did not show', () => {
    const files = [part('answer.json', [finding({ alsoOn: ['/c'] })]), part('visual-answer-1.json', [finding({ route: '/b', loss: 'l' })])];
    const result = merge(files, ROUTES, ['/a', '/b']);

    expect(result).toEqual({ ok: false, errors: ['answer.json: findings[0].alsoOn[0]: "/c" is not a route of the pack; write one of /a, /b'] });
  });
});

describe('alsoOn written by the reviewer', () => {
  it('is kept without the own route and doubles, and said in the detail', () => {
    const found = merged([finding({ alsoOn: ['/b', '/a', '/b', '/c'] })]);

    expect(found).toEqual([finding({ alsoOn: ['/b', '/c'], detail: 'The footer says "© 2019". Also on: /b, /c.' })]);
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

    expect(result.ok && pages(result.answer.findings)).toEqual([['/a', ['/c']]]);
  });

  it('counts as naming a page for the warning of something found and not written', () => {
    const result = merge([part('visual-answer-1.json', [finding({ alsoOn: ['/b'], loss: 'l' })], { answers: [{ route: '/b', question: 9, found: true }] })]);

    expect(result.warnings).toEqual([]);
  });
});

describe('what the detail of a joined finding names', () => {
  const routes = Array.from({ length: 30 }, (_, i) => `/products/number-${i + 1}`);

  it('at most ten pages, and counts the rest, while alsoOn holds them all', () => {
    const [only] = merged(
      routes.map((route) => finding({ route })),
      routes,
    );

    expect(only?.alsoOn).toEqual(routes.slice(1));
    expect(only?.detail).toBe(`The footer says "© 2019". Also on: ${routes.slice(1, 11).join(', ')} and 19 more.`);
  });

  // real findings name their own pictures, so the 500 characters of `evidence` end a join long before the pages end
  it('joins as many pages as the evidence holds, and leaves the others as they were', () => {
    const own = routes.map((route) => finding({ route, evidence: `screenshots/${route.slice(1).replace('/', '-')}@375.png` }));
    const found = merged(own, routes);

    expect(found[0]?.alsoOn).toEqual(routes.slice(1, 8));
    expect(found.slice(1)).toEqual(own.slice(8));
  });

  it('keeps two findings whose details leave no room to name the other page', () => {
    const long = `${'x'.repeat(980)} "© 2019"`;
    const result = merge([part('answer.json', [finding({ detail: long })]), part('visual-answer-1.json', [finding({ route: '/b', detail: long, loss: 'l' })])]);

    expect(result.ok && pages(result.answer.findings)).toEqual(APART);
  });

  it('counts the pages where the detail has no room for their names, and stays within 1000 characters', () => {
    const detail = `${'x'.repeat(970)}.`;
    const long = `/${'section-'.repeat(5)}`;
    const found = merged([finding({ detail, alsoOn: [long, '/c'] })], ['/a', long, '/c']);

    expect(found.map((f) => f.detail)).toEqual([`${detail} Also on 2 more pages.`]);
  });

  it('cuts a detail at its end rather than leave the other pages unsaid', () => {
    const detail = 'word '.repeat(200).trim();
    const [only] = merged([finding({ detail, alsoOn: ['/b', '/c'] })]);

    expect(only?.detail).toMatch(/^(?:word )+word… Also on 2 more pages\.$/);
    expect(only?.detail.length).toBeGreaterThan(990);
    expect(only?.detail.length).toBeLessThanOrEqual(1000);
  });

  // the schema counts characters, not UTF-16 units
  it('cuts whole characters, and no more of them than the room asks', () => {
    const [only] = merged([finding({ detail: '\u{1f600}'.repeat(1000), alsoOn: ['/b', '/c'] })]);

    expect(only?.detail).toMatch(/^(?:\u{1f600})+… Also on 2 more pages\.$/u);
    expect([...(only?.detail ?? '')]).toHaveLength(1000);
  });
});

it('holds the limit of 200 against what is left after the join', () => {
  const findings = (route: string) => Array.from({ length: 101 }, (_, i) => finding({ route, title: `Footer link number ${i} is broken`, loss: 'l' }));
  const result = merge([part('answer.json', findings('/a')), part('visual-answer-1.json', findings('/b'))]);

  expect(result.ok && result.answer.findings.length).toBe(101);
});

// 200 is the most one file holds; matching each finding with each other took a minute here
it('joins 200 findings of one title with long details in a few seconds', { timeout: 15_000 }, () => {
  const routes = Array.from({ length: 200 }, (_, i) => `/page-${i + 1}`);
  const started = performance.now();
  const found = merged(
    routes.map((route, i) => finding({ route, category: 'layout', detail: `${i} ${"the 'card' and the 'list' ".repeat(34)}` })),
    routes,
  );

  expect(found.flatMap((f) => [f.route, ...(f.alsoOn ?? [])]).sort()).toEqual([...routes].sort());
  expect(performance.now() - started).toBeLessThan(10_000);
});

const SEEN = ['/a', '/b', '/c', '/careers'];
const anyFinding = fc.record({
  // no finding is of `/careers`: texts name it, and it must never become a page of a finding
  route: fc.constantFrom(...ROUTES),
  alsoOn: fc.option(fc.subarray(ROUTES), { nil: undefined }),
  viewport: fc.constantFrom(375, 1440, undefined),
  category: fc.constantFrom('layout', 'wording'),
  severity: fc.constantFrom('low', 'medium', 'high'),
  title: fc.constantFrom('Footer copyright year is wrong', 'Typo in heading'),
  detail: fc.constantFrom('It says "© 2019".', 'No quoted text, see /careers.', 'Another line of text.'),
  evidence: fc.constantFrom('first evidence', 'second evidence /careers', `third ${'x'.repeat(300)}`),
  loss: fc.option(fc.constantFrom('one loss', 'another loss'), { nil: undefined }),
  suggestion: fc.option(fc.constantFrom('one suggestion', 'another suggestion'), { nil: undefined }),
});

const given = (raw: Record<string, unknown>[]) => raw.map((over) => finding(Object.fromEntries(Object.entries(over).filter(([, v]) => v !== undefined))));
const pagesOf = (f: { route: string; alsoOn?: unknown }) => [f.route, ...((f.alsoOn ?? []) as string[])];
const untitled = (title: string) => title.replace(/ \(\d+\)$/, '');

prop.prop([fc.array(anyFinding, { maxLength: 8 })])('loses no page, no worst rating and no text of any finding, and adds no page', (raw) => {
  const all = given(raw) as ReviewFinding[];
  const out = merged(all, SEEN);
  const RANK = { low: 0, medium: 1, high: 2 } as Record<string, number>;
  const members = new Set(all.flatMap(pagesOf));

  for (const f of all) {
    // some finding of the outcome covers its pages, is rated at least as badly and still holds every text of it
    const covering = out.filter(
      (o) =>
        pagesOf(f).every((page) => pagesOf(o).includes(page)) &&
        (RANK[o.severity] as number) >= (RANK[f.severity] as number) &&
        untitled(o.title) === f.title &&
        (['detail', 'evidence', 'loss', 'suggestion'] as const).every((field) => f[field] === undefined || o[field]?.includes(f[field] as string) === true),
    );
    expect(covering.length).toBeGreaterThan(0);
  }
  for (const page of out.flatMap(pagesOf)) expect(members).toContain(page);
  expect(out.length).toBeLessThanOrEqual(all.length);
});

prop.prop([fc.array(anyFinding, { maxLength: 8 }).chain((raw) => fc.tuple(fc.constant(raw), fc.shuffledSubarray(raw, { minLength: raw.length })))])(
  'gives the same findings for any order of the input',
  ([raw, shuffled]) => {
    // the number that tells two alike findings apart is given by their place, and is no part of the join
    const set = (all: Record<string, unknown>[]) => merged(given(all), SEEN).map((f) => JSON.stringify({ ...f, title: untitled(f.title) })).sort();

    expect(set(shuffled)).toEqual(set(raw));
  },
);
