import { describe, expect, it } from 'vitest';
import type { Finding, ReviewFinding } from '@smokejumper/core';
import { dropRepeats } from '../src/commands/review-repeats';
import { gatingFinding } from './review-shared';

// A drop must lose nothing: a repeat of an earlier file hands its words to the finding that is kept, and a finding is a
// repeat of a code check only when it says nothing the check does not.

const finding = (over: Partial<ReviewFinding> = {}): ReviewFinding => ({
  route: '/pricing',
  viewport: 375,
  category: 'layout',
  severity: 'medium',
  confidence: 'high',
  title: 'Label is cut off',
  detail: 'In "Pro" the price is cut.',
  evidence: 'screen',
  ...over,
});

const merge = (answers: Array<Partial<ReviewFinding>>, widths: number[] = [375, 1440]) => {
  const { kept, dropped } = dropRepeats(answers.map((over, i) => ({ name: `f${i}.json`, findings: [finding(over)] })), [], widths);
  return { kept: kept.flat(), reasons: dropped.map((d) => d.reason) };
};

describe('a repeat of an earlier file hands its words to the kept finding', () => {
  it('adds a detail that differs, and the line says so', () => {
    const r = merge([{}, { detail: 'In "Pro" the renewal date at the bottom is cut.' }]);
    expect(r.kept.map((f) => f.detail)).toEqual(['In "Pro" the price is cut. Also reported: In "Pro" the renewal date at the bottom is cut.']);
    expect(r.reasons).toEqual([expect.stringMatching(/; the kept one takes its detail$/)]);
  });

  it('adds the title too when it says more than the kept one', () => {
    const r = merge([
      { title: 'Price is cut off', detail: 'The "$10" of the first card.' },
      { title: 'Old price is cut off in the last card', detail: 'The "$10" of the last card.' },
    ]);
    expect(r.kept.map((f) => f.detail)).toEqual(['The "$10" of the first card. Also reported: Old price is cut off in the last card. The "$10" of the last card.']);
  });

  it.each<[string, string, string]>([
    ['names one more element', 'The label "Save" is cut.', 'The labels "Save" and "Cancel order" are cut.'],
    ['quotes a text the earlier one does not', 'In "Pro" the price is cut.', 'In "Pro" the text "Cancel plan" is cut.'],
  ])('keeps both when the later one %s', (_what, first, second) => {
    expect(merge([{ detail: first }, { detail: second }]).kept).toHaveLength(2);
  });

  it('keeps both when the two details do not fit in one', () => {
    const long = (word: string) => `In "Pro" ${word.repeat(140)}.`;
    const r = merge([{ detail: long('left ') }, { detail: long('last ') }]);
    expect(r.kept.map((f) => f.detail)).toEqual([long('left '), long('last ')]);
    expect(r.reasons).toEqual([]);
  });

  it('adds a detail once, however many files say it', () => {
    const other = { detail: 'In "Pro" the date is cut.' };
    const r = merge([{}, other, other]);
    expect(r.kept[0]?.detail).toBe('In "Pro" the price is cut. Also reported: In "Pro" the date is cut.');
    expect(r.reasons).toHaveLength(2);
  });

  it('takes a suggestion and a loss the kept one does not have', () => {
    const r = merge([{}, { suggestion: 'Let the card grow.', loss: 'The price cannot be read.' }]);
    expect(r.kept[0]).toMatchObject({ suggestion: 'Let the card grow.', loss: 'The price cannot be read.' });
  });
});

describe('"all widths" is said only when every width of the run was seen', () => {
  const run = [375, 768, 1440];

  it('names the widths in the detail when a width of the run was not reported', () => {
    const quoted = merge([{ detail: '"Buy" is cut.' }, { viewport: 1440, detail: '"Buy" is cut.' }], run);
    expect(quoted.kept).toEqual([expect.objectContaining({ viewport: 375, detail: '"Buy" is cut. Seen at 375 and 1440 px.' })]);
    expect(quoted.reasons).toEqual([expect.stringMatching(/; the kept one takes the widths 375 and 1440 px, named in its detail$/)]);
  });

  it('says all widths once the files together have seen each', () => {
    const buy = { detail: '"Buy" is cut.' };
    const r = merge([buy, { ...buy, viewport: 1440 }, { ...buy, viewport: 768 }], run);
    expect(r.kept).toEqual([expect.objectContaining({ detail: '"Buy" is cut.' })]);
    expect(r.kept[0]).not.toHaveProperty('viewport');
  });
});

const check = (source: string, message: string, over: Partial<Finding> = {}): Finding => ({
  ...gatingFinding(),
  source: source as Finding['source'],
  severity: 'high',
  status: 'new',
  route: '/pricing',
  url: 'http://localhost:3100/pricing',
  viewports: [375, 1440],
  message,
  ...over,
});

const droppedFor = (of: Finding, over: Partial<ReviewFinding>): number => dropRepeats([{ name: 'a.json', findings: [finding(over)] }], [of], [375, 1440]).dropped.length;

describe('a finding repeats a code check only when it says nothing more', () => {
  const covered = check('layout', 'div.chat covers "Buy" at 375px', { severity: 'medium' });
  const sideways = check('overflow', 'Page scrolls sideways at 375px: footer.links extends past the right edge (to 400px)');
  const logo = check('failed-requests', 'GET /header/logo.png returned 404 (image)');
  const bubble = { title: 'The chat bubble covers the button', detail: 'The chat bubble covers "Buy".' };

  it.each<[string, Finding, Partial<ReviewFinding>]>([
    ['is more severe than the check', covered, { ...bubble, severity: 'high' }],
    ['has a second sentence', covered, { ...bubble, detail: 'The chat bubble covers "Buy". The button also has white text on pale grey that cannot be read.' }],
    ['joins a second fault in one sentence', covered, { ...bubble, detail: 'The chat bubble covers "Buy" and its text is unreadable.' }],
    ['names a second fault without joining it', covered, { ...bubble, detail: 'The chat bubble covers the unreadable "Buy".' }],
    ['names another cause', sideways, { title: 'The page scrolls sideways', detail: 'The price table is 900 px wide and its last column cannot be reached.' }],
    ['names another cause in one short clause', sideways, { title: 'The page scrolls sideways', detail: 'The price table is too wide.' }],
    ['quotes a text the check does not', sideways, { title: 'The page scrolls sideways', detail: 'The "Compare plans" part is off the screen.' }],
    ['says what else the covered text does', covered, { ...bubble, detail: 'The chat bubble covers "Buy" that opens the wrong page.' }],
    ['says when it happens', covered, { ...bubble, detail: 'The chat bubble covers "Buy" when the menu is open.' }],
    ['speaks of a label of the box', covered, { title: 'The chat label covers the button', detail: 'The chat label covers "Buy".' }],
    ['speaks of a part of the box, not the box', covered,{ title: 'The close button of the chat covers the button', detail: 'The close button of the chat covers "Buy".' }],
    ["speaks of the box's own button", covered, { title: "The chat's close button covers the button", detail: 'It lies over "Buy".' }],
    ['names another place of a file of one name', logo, { title: 'The team logo is missing', detail: 'logo.png of the partner row.' }],
    ['says only in its title where the file stands', logo, { title: 'The partner logo is missing', detail: 'logo.png does not load.' }],
  ])('keeps one that %s', (_what, of, over) => {
    expect(droppedFor(of, over)).toBe(0);
  });

  it('keeps one that the check has only as a known fault of the baseline', () => {
    expect(droppedFor({ ...sideways, status: 'baseline' }, { title: 'The page scrolls sideways', detail: 'Its right part is off the screen.' })).toBe(0);
  });

  it.each<[string, Finding, Partial<ReviewFinding>]>([
    ['a covered text', covered, bubble],
    ['a sideways page, naming the element of the check', sideways, { title: 'The page scrolls sideways', detail: 'The footer links reach past the right edge.' }],
    ['a missing picture by its bare name', logo, { title: 'The logo is missing', detail: 'logo.png does not load.' }],
    ['a missing picture of the folder of the file', logo, { title: 'The header logo is missing', detail: 'An empty box where /header/logo.png belongs.' }],
  ])('drops %s', (_what, of, over) => {
    expect(droppedFor(of, over)).toBe(1);
  });
});
