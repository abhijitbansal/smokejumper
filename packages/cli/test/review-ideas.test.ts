import { describe, expect, it } from 'vitest';
import type { Report, ReviewFinding, ReviewIdea } from '@smokejumper/core';
import { keptIdeas } from '../src/commands/review-ideas';

const idea = (title: string, page = '/pricing', over: Partial<ReviewIdea> = {}): ReviewIdea => ({ title, page, evidence: '3 filled buttons', suggestion: 'Fill one.', ...over });
const finding = (over: Partial<ReviewFinding> = {}): ReviewFinding => ({
  route: '/pricing',
  category: 'ux',
  severity: 'low',
  confidence: 'high',
  title: 'Three plan buttons compete',
  detail: 'All three are filled.',
  evidence: 'the buttons "Buy now" and "Start trial"',
  ...over,
});
const titles = (ideas: ReviewIdea[]) => ideas.map((i) => i.title);
const check = (message: string): Report['findings'][number] => ({ source: 'a11y', route: '/pricing', status: 'new', message }) as Report['findings'][number];

describe('keptIdeas', () => {
  it('keeps every idea that is within the limits and repeats nothing, in the order given', () => {
    const given = [idea('One'), idea('Two'), idea('Three'), idea('Four', '/about')];
    expect(keptIdeas(given, [], [])).toEqual({ ideas: given, lines: [] });
  });

  it('cuts the ideas of a page past three, and says which', () => {
    const given = ['One', 'Two', 'Three', 'Four', 'Five'].map((t) => idea(t));
    const kept = keptIdeas(given, [], []);
    expect(titles(kept.ideas)).toEqual(['One', 'Two', 'Three']);
    expect(kept.lines).toEqual(['cut 2 usability ideas over the limit of 3 a page: "Four" (`/pricing`), "Five" (`/pricing`)']);
  });

  it('keeps ten ideas of a run and cuts the eleventh, saying so', () => {
    const given = Array.from({ length: 11 }, (_v, i) => idea(`Idea ${i}`, `/p${Math.floor(i / 3)}`));
    const kept = keptIdeas(given, [], []);
    expect(titles(kept.ideas)).toEqual(titles(given.slice(0, 10)));
    expect(kept.lines).toEqual(['cut 1 usability idea over the limit of 10 a run: "Idea 10" (`/p3`)']);
    expect(keptIdeas(given.slice(0, 10), [], []).lines).toEqual([]);
  });

  it.each([
    ['the same title, whatever its case and articles', idea('The three plan buttons compete')],
    ['a title whose words are all in the finding title', idea('Plan buttons compete')],
    ['the text the finding quotes, under a title that shares a word', idea('Too many buttons', '/pricing', { evidence: '"Buy now" stands beside two more' })],
  ])('drops an idea that says again %s', (_name, repeat) => {
    const kept = keptIdeas([repeat], [finding()], []);
    expect(kept.ideas).toEqual([]);
    expect(kept.lines).toEqual([`dropped the usability idea ${JSON.stringify(repeat.title)} (\`/pricing\`): it repeats the finding "Three plan buttons compete"`]);
  });

  it.each([
    ['of a page the finding does not name', idea('Three plan buttons compete', '/about')],
    ['whose shorter title is two words', idea('Buttons compete')],
    ['that quotes the same text under a title with no shared word', idea('Show a price first', '/pricing', { evidence: '"Buy now"' })],
  ])('keeps an idea %s', (_name, other) => {
    expect(keptIdeas([other], [finding()], []).ideas).toEqual([other]);
  });

  it('drops an idea that says again a finding of a page the finding names in alsoOn', () => {
    expect(keptIdeas([idea('Three plan buttons compete', '/about')], [finding({ alsoOn: ['/about'] })], []).ideas).toEqual([]);
  });

  it('drops the second of two ideas of one page with one title, and keeps both of two pages', () => {
    const kept = keptIdeas([idea('Shorter intro'), idea('shorter intro'), idea('Shorter intro', '/about')], [], []);
    expect(kept.ideas.map((i) => i.page)).toEqual(['/pricing', '/about']);
    expect(kept.lines).toEqual(['dropped the usability idea "shorter intro" (`/pricing`): it is there twice']);
  });

  it('drops an idea whose title a code check of the page already says', () => {
    const kept = keptIdeas([idea('Form field has no label')], [], [check('Form elements must have labels: a form field has no label (label)')]);
    expect(kept).toEqual({ ideas: [], lines: ['dropped the usability idea "Form field has no label" (`/pricing`): it repeats the code check a11y'] });
  });
});
