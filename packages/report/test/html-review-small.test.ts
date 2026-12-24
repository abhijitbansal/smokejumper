/** The `low` findings of an AI review are folded at the end of the Review tab, so the stronger ones lead. */
import { describe, expect, it } from 'vitest';
import type { Report, ReviewFinding } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { report, tab, textOf, withoutRoles } from './helpers';

const made = (title: string, severity: ReviewFinding['severity']): ReviewFinding =>
  ({ route: '/a', category: 'wording', severity, confidence: 'high', title, detail: `${title} detail`, evidence: 'screenshot' });

const reviewed = (findings: ReviewFinding[], over: Partial<Report> = {}): Report =>
  report([], { review: { reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z', findings }, ...over });

const reviewTab = (findings: ReviewFinding[], over?: Partial<Report>): string => withoutRoles(tab(renderHtml(reviewed(findings, over)), 'review'));

const FOLD = /<details[^>]*data-part="small-things"[^>]*>.*?<\/details>/s;
/** The titles of the finding rows of a piece of the page. */
const titles = (html: string): string[] => [...html.matchAll(/<tr data-ai-item="finding">.*?<\/tr>/gs)].map((row) => textOf(row[0]).split(' ').find((word) => /^(Big|Mid|Small)\d$/.test(word))!);

describe('a review with findings of every severity', () => {
  const html = reviewTab([made('Small1', 'low'), made('Big1', 'high'), made('Small2', 'low'), made('Mid1', 'medium')], { drafts: [{ route: '/new', file: 'drafts/new.md', drafted: 'skeleton' }] });
  const fold = FOLD.exec(html)![0];

  it('leads with the stronger ones, in the order of the review', () => {
    expect(titles(html.replace(FOLD, ''))).toEqual(['Big1', 'Mid1']);
    expect(textOf(html.replace(FOLD, ''))).toContain('2 findings from a review of the pages');
  });

  it('puts the low ones under one closed line that counts them', () => {
    expect(fold).toMatch(/^<details(?![^>]*\sopen)[^>]*><summary>Small things \(2\)<\/summary>/);
    expect(titles(fold)).toEqual(['Small1', 'Small2']);
    expect(html.match(/Small things \(/g)).toHaveLength(2); // the line of the fold and the heading of the printed copy
  });

  it('puts that line at the end of the tab, after the drafts', () => {
    expect(html.indexOf('data-part="small-things"')).toBeGreaterThan(html.indexOf('data-part="drafts"'));
  });

  it('keeps a second, open copy for print, which counts no finding twice', () => {
    const print = /<div[^>]*data-part="small-things-print"[^>]*>.*$/s.exec(html)![0];
    expect(textOf(print)).toContain('Small things (2)');
    expect(textOf(print)).toContain('Small1 detail');
    expect(textOf(print)).toContain('Small2 detail');
    expect(print).not.toContain('data-ai-item');
    expect(print).not.toContain('<details');
  });
});

describe('a review with no low finding', () => {
  it('has no fold', () => {
    const html = reviewTab([made('Big1', 'high'), made('Mid1', 'medium')]);
    expect(html).not.toContain('Small things');
    expect(titles(html)).toEqual(['Big1', 'Mid1']);
  });

  it('has none when the review found nothing', () => {
    expect(reviewTab([])).not.toContain('Small things');
  });
});

describe('a review with only low findings', () => {
  const html = reviewTab([made('Small1', 'low')]);

  it('says where they are and draws no empty table', () => {
    expect(textOf(html)).toContain('Every finding of this review is a small thing: they are under the line at the end of this tab.');
    expect(html.replace(FOLD, '').split('data-part="small-things-print"')[0]).not.toContain('<table');
  });

  it('folds them', () => {
    expect(textOf(FOLD.exec(html)![0])).toContain('Small things (1)');
    expect(titles(html)).toEqual(['Small1']);
  });

  it('still shows the verdicts on the invariants above the fold', () => {
    const judged = reviewed([made('Small1', 'low')]);
    judged.review!.judgments = [{ specId: 'cart', route: '/a', invariant: 'Totals add up', verdict: 'fail', reason: 'They do not' }];
    const page = tab(renderHtml(judged), 'review');
    expect(page.indexOf('Totals add up')).toBeGreaterThan(-1);
    expect(page.indexOf('Totals add up')).toBeLessThan(page.indexOf('data-part="small-things"'));
  });
});
