/** What an earlier review reported and this run did not check again (`review.known`): folded on the Review tab, one count in the summary. */
import { describe, expect, it } from 'vitest';
import type { Report, ReviewFinding } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { renderReviewLine } from '../src/review-line';
import { report, tab, textOf, withoutRoles } from './helpers';

type Known = NonNullable<NonNullable<Report['review']>['known']>[number];

const known = (title: string, over: Partial<Known> = {}): Known => ({ route: '/a', url: 'http://x/a', category: 'wording', severity: 'medium', title, run: '20261201-080000-aaaa', ...over });

const finding: ReviewFinding = { route: '/a', category: 'layout', severity: 'high', confidence: 'high', title: 'Big1', detail: 'd', evidence: 'e' };

const reviewed = (entries: Known[] | undefined, findings: ReviewFinding[] = []): Report =>
  report([], { review: { reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z', findings, ...(entries === undefined ? {} : { known: entries }) } });

const reviewTab = (rep: Report): string => withoutRoles(tab(renderHtml(rep), 'review'));
const FOLD = /<details[^>]*data-part="known"[^>]*>.*?<\/details>/s;

describe('the Review tab with findings of an earlier review', () => {
  const html = reviewTab(reviewed([known('Pricing is misspelled'), known('The total is cut off', { route: '/cart', severity: 'low', run: '20261130-070000-bbbb' })], [finding]));
  const fold = FOLD.exec(html)?.[0] ?? '';

  it('folds them under a line that counts them and says they were not checked', () => {
    expect(fold).toMatch(/^<details(?![^>]*\sopen)[^>]*><summary>Reported by an earlier review, not checked again here \(2\)<\/summary>/);
    expect(textOf(fold)).toContain('/a wording · medium Pricing is misspelled run 20261201-080000-aaaa');
    expect(textOf(fold)).toContain('/cart wording · low The total is cut off run 20261130-070000-bbbb');
  });

  it('counts none of them as a finding of this run', () => {
    expect(html.match(/data-ai-item="finding"/g)).toHaveLength(1);
    expect(textOf(html)).toContain('made 1 suggestion.');
  });

  it('keeps an open copy for print', () => {
    const print = /<div[^>]*data-part="known-print"[^>]*>.*?<\/div>/s.exec(html)?.[0] ?? '';
    expect(textOf(print)).toContain('Pricing is misspelled');
    expect(print).not.toContain('<details');
  });

  it('says "nothing new" when the reviewer found nothing and some are known', () => {
    const empty = textOf(reviewTab(reviewed([known('Pricing is misspelled')])));
    expect(empty).toContain('An AI reviewed the pages and found nothing new to suggest.');
    expect(empty).toContain('The reviewer found nothing new to report.');
    expect(FOLD.test(reviewTab(reviewed([known('Pricing is misspelled')])))).toBe(true);
  });

  it('escapes a title, which is text of the site', () => {
    const page = renderHtml(reviewed([known('<script>alert(1)</script>', { route: '<b>', run: '<i>' })]));
    expect(page).not.toContain('<script>alert(1)');
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(tab(page, 'review')).not.toMatch(/<b>|<i>/);
  });

  it.each<[string, Known[] | undefined]>([
    ['a report from before the key', undefined],
    ['an empty list', []],
  ])('shows no such part for %s', (_what, entries) => {
    const tabHtml = reviewTab(reviewed(entries));
    expect(tabHtml).not.toContain('not checked again');
    expect(textOf(tabHtml)).toContain('An AI reviewed the pages and found nothing to suggest.');
  });
});

describe('the review line of summary.md', () => {
  it('counts them apart from the suggestions', () => {
    expect(renderReviewLine(reviewed([known('a'), known('b')], [finding]))).toBe('AI review (advisory): 1 suggestion; 2 reported by an earlier review, not checked again');
  });

  it('says nothing of them without any', () => {
    expect(renderReviewLine(reviewed(undefined, [finding]))).toBe('AI review (advisory): 1 suggestion');
  });
});
