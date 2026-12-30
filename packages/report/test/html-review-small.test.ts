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

describe('a line that holds several small findings', () => {
  const each = [made('Small1', 'low'), { ...made('Small2', 'low'), route: '/b', suggestion: 'Move it' }];
  const line = { ...made('2 small wording points', 'low'), alsoOn: ['/b'], detail: '/a: Small1. /b: Small2.', small: each };
  const page = renderHtml(reviewed([made('Big1', 'high'), line]));
  const html = withoutRoles(tab(page, 'review'));
  const fold = FOLD.exec(html)![0];

  it('says the width of each, or that it is of all', () => {
    const two = { ...line, small: [{ ...each[0]!, viewport: 375 }, each[1]!] };
    const said = textOf(FOLD.exec(withoutRoles(tab(renderHtml(reviewed([two])), 'review')))![0]);
    expect(said).toContain('375 px: screenshot');
    expect(said).toContain('all widths: screenshot');
  });

  it('is one row that names each with its page, its detail and what to do', () => {
    expect(fold.match(/<tr data-ai-item="finding">/g)).toHaveLength(1);
    const said = textOf(fold);
    expect(said).toContain('2 small wording points');
    for (const words of ['/a Small1', 'Small1 detail', '/b Small2', 'Small2 detail', 'Suggestion: Move it']) expect(said).toContain(words);
    expect(said).not.toContain('/a: Small1.');
  });

  it('is counted as the one finding it is', () => {
    expect(textOf(html)).toContain('made 2 suggestions');
    expect(textOf(fold)).toContain('Small things (1)');
  });

  it('stands on the Overview behind the small ones with a line of their own, each with its page', () => {
    const overview = tab(renderHtml(reviewed([line, made('Small3', 'low')])), 'overview');
    const polish = textOf(/<details data-part="polish">.*?<\/details>/s.exec(overview)![0]);
    expect(polish).toContain('3 small things');
    expect(polish).toContain('/b Small2: Move it');
    expect(polish.indexOf('Small3')).toBeLessThan(polish.indexOf('Small1'));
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
