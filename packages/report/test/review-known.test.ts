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
    expect(textOf(fold)).toContain('Pricing is misspelled /a · wording · medium · run 20261201-080000-aaaa');
    expect(textOf(fold)).toContain('The total is cut off /cart · wording · low · run 20261130-070000-bbbb');
  });

  it.each(['known', 'known-print'])('leads each line of "%s" with the title in bold, the rest on a quiet second line', (part) => {
    const box = new RegExp(`<(details|div)[^>]*data-part="${part}"[^>]*>.*?</\\1>`, 's').exec(html)?.[0] ?? '';
    expect(box).toMatch(/<li><b[^>]*>Pricing is misspelled<\/b><br><span class="muted">.*?medium.*?<\/span><\/li>/);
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

  it('counts the ones the reviewer says are gone apart, on the same line', () => {
    expect(renderReviewLine(reviewed([known('a'), known('b', { gone: true })]))).toBe('AI review (advisory): 0 suggestions; 1 reported by an earlier review, not checked again; 1 no longer there, says the reviewer');
    expect(renderReviewLine(reviewed([known('b', { gone: true })]))).toBe('AI review (advisory): 0 suggestions; 1 no longer there, says the reviewer');
  });
});

describe('the Review tab with a finding the reviewer says is gone', () => {
  const html = reviewTab(reviewed([known('Still there'), known('Fixed since', { gone: true })]));
  const part = (name: string): string => textOf(new RegExp(`<details[^>]*data-part="${name}"[^>]*>.*?</details>`, 's').exec(html)?.[0] ?? '');

  it('lists it apart, in the words of the reviewer', () => {
    expect(part('known')).toContain('Reported by an earlier review, not checked again here (1)');
    expect(part('known')).not.toContain('Fixed since');
    expect(part('known-gone')).toContain('No longer there, says the reviewer (1)');
    expect(part('known-gone')).toContain('Fixed since');
  });

  it('has no list of unchecked ones when all are gone', () => {
    const all = reviewTab(reviewed([known('Fixed since', { gone: true })]));
    expect(all).not.toContain('not checked again');
    expect(all).toContain('No longer there, says the reviewer (1)');
  });
});
