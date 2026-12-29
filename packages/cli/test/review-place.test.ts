/** Where a finding of the AI review is (D545): a box only for a text that is on the page once, stood still and is in a picture. */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PagePlaces, PlacedText, Report, StoredReviewFinding } from '@smokejumper/core';
import { boxOf } from '../src/commands/review-place';
import { pg, project, report, review } from './review-shared';

const box = (x: number, y: number, width = 100, height = 20) => ({ x, y, width, height });
const page = (...texts: PlacedText[]): PagePlaces => ({ pictures: [], texts });

describe('boxOf: the one place of a text', () => {
  it('finds the text whatever its case, spaces and quotes', () => {
    expect(boxOf(' “add  to\nBasket” ', page({ text: '"Add to basket"', box: box(1, 2) }))).toEqual(box(1, 2));
  });

  it('gives none for a text that is there twice, and says how often', () => {
    expect(boxOf('Buy', page({ text: 'Buy', box: box(0, 0) }, { text: 'Buy', box: box(0, 500) }))).toBe('the page has it in 2 places');
  });

  it('counts a text whose place is not known as one more', () => {
    expect(boxOf('Buy', page({ text: 'Buy', box: box(0, 0) }, { text: 'Buy' }))).toBe('the page has it in 2 places');
  });

  it('takes a button and the words in it for one thing, and boxes the words', () => {
    expect(boxOf('Buy', page({ text: 'Buy', box: box(0, 0, 200, 50) }, { text: 'Buy', box: box(80, 15, 40, 20) }))).toEqual(box(80, 15, 40, 20));
  });

  it('prefers the whole text to a longer one that holds it', () => {
    expect(boxOf('Pro', page({ text: 'Pro plan', box: box(0, 0) }, { text: 'Pro', box: box(0, 90) }))).toEqual(box(0, 90));
  });

  it('finds a part of one text, and a part that only the sentence has', () => {
    const sentence = page({ text: 'Read', box: box(0, 0, 30) }, { text: 'the terms', box: box(35, 0, 50) }, { text: 'Read the terms first', whole: true, box: box(0, 0, 150) });
    expect(boxOf('terms', sentence)).toEqual(box(35, 0, 50));
    expect(boxOf('read the terms', sentence)).toEqual(box(0, 0, 150));
  });

  it('finds a part by whole words only', () => {
    expect(boxOf('Pro', page({ text: 'Products', box: box(0, 0) }))).toBe('the page has no such text');
    expect(boxOf('Pro', page({ text: 'Products', box: box(0, 0) }, { text: 'Go Pro today', box: box(0, 50) }))).toEqual(box(0, 50));
    expect(boxOf('$12', page({ text: '$12.99', box: box(0, 0) }, { text: 'from $12.', box: box(0, 50) }, { text: '$12,000', box: box(0, 90) }))).toEqual(box(0, 50));
  });

  it('takes no longer text on a page with a frame, which may hold the text itself', () => {
    const framed = { ...page({ text: 'All prices in USD', box: box(0, 0) }), unread: true as const };
    expect(boxOf('USD', framed)).toContain('a frame or a drawing');
    expect(boxOf('All prices in USD', framed)).toEqual(box(0, 0));
  });

  it('does not look for a text of one or two letters inside others', () => {
    expect(boxOf('x', page({ text: 'Next', box: box(0, 0) }))).toBe('the page has no such text');
  });

  it('gives none for a text that moved, is not there, or stands on a page with too much text', () => {
    expect(boxOf('Slide', page({ text: 'Slide' }))).toBe('it moved while the page was pictured, or a box cuts it off');
    expect(boxOf('Gone', page({ text: 'Slide', box: box(0, 0) }))).toBe('the page has no such text');
    expect(boxOf('Slide', { ...page({ text: 'Slide', box: box(0, 0) }), capped: true })).toBe('the page holds too much text to look through');
  });
});

describe('review --ingest and the place of a finding', () => {
  const SCREEN = 'screenshots/pricing@375.png';
  const WHOLE = 'screenshots/pricing@375-full.png';
  const PLACES: PagePlaces = {
    pictures: [{ path: SCREEN, x: 0, y: 0, width: 375, height: 812 }, { path: 'screenshots/pricing@375-part2.png', x: 0, y: 1200, width: 375, height: 1200 }, { path: WHOLE, x: 0, y: 0, width: 375, height: 3000 }],
    texts: [{ text: 'Pricng that scales', box: box(20, 100) }, { text: '$12 / month', box: box(30, 1500) }, { text: 'Buy', box: box(0, 300) }, { text: 'Buy', box: box(0, 900) }],
  };
  const RUN = (): Report => report([pg('/pricing', 375, { screenshotFull: WHOLE, screenshotParts: ['screenshots/pricing@375-part1.png', 'screenshots/pricing@375-part2.png'] }), pg('/pricing', 1440)]);
  const said = (at: string | undefined, evidence = 'the page', title = 'T') => ({ route: '/pricing', category: 'visual', severity: 'medium', confidence: 'high', title, detail: 'D', evidence, ...(at === undefined ? {} : { at }) });

  async function ingest(findings: unknown[], { args = [], places = PLACES as unknown, run = RUN() }: { args?: string[]; places?: unknown; run?: Report } = {}) {
    const { cwd, dir } = await project(run);
    if (places !== null) await writeFile(join(dir, 'snapshots/pricing@375.places.json'), JSON.stringify(places));
    const answer = join(cwd, 'answer.json');
    await writeFile(answer, JSON.stringify({ reviewer: {}, findings }));
    const result = await review(cwd, [dir, '--ingest', answer, ...args]);
    const stored = (JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report).review?.findings as StoredReviewFinding[];
    return { ...result, stored, html: await readFile(join(dir, 'report.html'), 'utf8') };
  }

  it('stores the box in px of the first picture that shows it, and draws it', async () => {
    const { code, stored, html } = await ingest([said('Pricng that scales'), said('$12 / month', 'the page', 'U')]);
    expect(code).toBe(0);
    expect(stored.map((f) => f.place)).toEqual([
      { picture: SCREEN, box: box(20, 100), size: { width: 375, height: 812 } },
      { picture: 'screenshots/pricing@375-part2.png', box: box(30, 300), size: { width: 375, height: 1200 } },
    ]);
    // once on Review and once in the list of fixes
    expect(html.match(/class="marked"/g)).toHaveLength(4);
  });

  it('takes the picture the finding names when that one shows it', async () => {
    const { stored } = await ingest([said('$12 / month', WHOLE)]);
    expect(stored[0]?.place).toEqual({ picture: WHOLE, box: box(30, 1500), size: { width: 375, height: 3000 } });
  });

  it.each([
    ['the text is there twice', 'Buy', PLACES],
    ['the run is older and has no such file', 'Pricng that scales', null],
    ['the file is broken', 'Pricng that scales', { texts: 'x' }],
    ['no picture shows the text', '$12 / month', { ...PLACES, pictures: PLACES.pictures.slice(0, 1) }],
  ])('keeps the finding without a box when %s', async (_why, at, places) => {
    const { code, stored, html } = await ingest([said(at)], { places });
    expect(code).toBe(0);
    expect(stored).toEqual([said(at)]);
    expect(html).not.toContain('class="marked"');
  });

  it('does not guess the address of a route with several', async () => {
    const run = report([pg('/pricing', 375, { screenshotFull: WHOLE }), pg('/pricing', 1440, { url: 'http://localhost:3100/pricing?b' })]);
    expect((await ingest([said('Pricng that scales')], { run })).stored[0]?.place).toBeUndefined();
  });

  it('counts an address whose page text is missing, too', async () => {
    const { snapshot: _none, ...second } = pg('/pricing', 375, { url: 'http://localhost:3100/pricing?b' });
    const run = report([pg('/pricing', 375, { screenshotFull: WHOLE }), second]);
    expect((await ingest([said('Pricng that scales')], { run })).stored[0]?.place).toBeUndefined();
  });

  it('refuses a place the answer brings itself', async () => {
    const { code, stderr } = await ingest([{ ...said('Buy'), place: { picture: SCREEN, box: box(0, 0), size: { width: 375, height: 812 } } }]);
    expect(code).toBe(2);
    expect(stderr).toContain('place');
  });

  it('--check names in one line the findings whose text gives no box, and none that has one', async () => {
    const { code, stderr } = await ingest([said('Buy'), said('Pricng that scales', 'the page', 'U'), said('Gone', 'the page', 'V')], { args: ['--check'] });
    expect(code).toBe(0);
    expect(stderr).toBe('no box for 2 findings: answer.json#0, answer.json#2 (a box is optional: they are attached all the same; --verbose says why)\n');
  });

  it('--check --verbose says why a text gives no box and what to do, and nothing of one that does', async () => {
    const { code, stderr } = await ingest([said('Buy'), said('Pricng that scales', 'the page', 'U')], { args: ['--check', '--verbose'] });
    expect(code).toBe(0);
    expect(stderr).toContain('no box for answer.json#0 at "Buy": the page has it in 2 places. For a box, write `at` as a longer text that stands once\n');
    expect(stderr).toContain('no box for 1 finding: answer.json#0 (a box is optional: it is attached all the same)\n');
    expect(stderr).not.toContain('answer.json#1 at');
  });

  it('--check --verbose names no way out where the answer can change nothing', async () => {
    const { stderr } = await ingest([said('Pricng that scales')], { args: ['--check', '--verbose'], places: null });
    expect(stderr).toContain('no box for answer.json#0 at "Pricng that scales": this run folder does not hold where the texts of the page stand\n');
    expect(stderr).not.toContain('For a box');
  });

  it('--check says nothing about the box of a finding that is left out', async () => {
    const { cwd, dir } = await project(RUN());
    await writeFile(join(dir, 'snapshots/pricing@375.places.json'), JSON.stringify(PLACES));
    const answer = join(cwd, 'answer.json');
    await writeFile(answer, JSON.stringify({ reviewer: {}, findings: [said('Buy'), said('Gone', 'the page', 'U')], leaveOut: [{ finding: 'answer.json#0', kind: 'wrong', checked: 'the page has one button' }] }));
    const { code, stderr } = await review(cwd, [dir, '--ingest', answer, '--check', '--verbose']);
    expect(code).toBe(0);
    expect(stderr).not.toContain('no box for answer.json#0');
    expect(stderr).toContain('no box for answer.json#1 at "Gone": the page has no such text. For a box, copy `at` from the page text file\n');
  });
});
