/** The strongest findings of the AI review stand in the one list of fixes, marked as AI and as suggestions (D448). */
import { describe, expect, it } from 'vitest';
import type { Finding, Report, ReviewFinding } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import { CSS } from '../src/html/css';
import { fixList } from '../src/html/tab-overview';
import { dataValues, finding, report, textOf } from './helpers';
import { ctxOf, mustFix, overviewOf, T } from './html-overview-shared';

const item = (title: string, severity: ReviewFinding['severity'], confidence: ReviewFinding['confidence'] = 'medium', route = '/a'): ReviewFinding => ({
  route, severity, confidence, category: 'visual', title, detail: 'd', evidence: 'e',
});

const reviewed = (findings: ReviewFinding[]): Report => report([mustFix()], { review: { reviewer: {}, ingestedAt: T, kind: 'pages', findings } });
const blockOf = (findings: ReviewFinding[]): string => fixList(ctxOf(reviewed(findings)));
const itemsOf = (html: string): string => [...html.matchAll(/<li data-ai-item="finding".*?<\/li>/gs)].map((m) => m[0]).join('');
const titles = (html: string): string[] => [...itemsOf(html).matchAll(/<h3>(.*?)<\/h3>/gs)].map((m) => textOf(m[1]!));

describe('the AI findings in the list of fixes', () => {
  it('are the three strongest beside failures: high before medium, high confidence first, else in the order of the review', () => {
    const html = blockOf([
      item('medium sure', 'medium', 'high'),
      item('high unsure', 'high', 'low'),
      item('low sure', 'low', 'high'),
      item('high sure', 'high', 'high'),
      item('medium second', 'medium', 'high'),
    ]);
    expect(titles(html)).toEqual(['high sure', 'high unsure', 'medium sure']);
  });

  it('are each marked as AI and as a suggestion, with their own words and no level chip, and link to the Review tab', () => {
    const html = itemsOf(blockOf([item('The hero text is hard to read', 'high', 'medium', '/pricing')]));
    expect(dataValues(html, 'ai-item')).toEqual(['finding']);
    expect(textOf(html)).toContain(`${COPY.ai.badge} · suggestion, high importance · medium confidence`);
    expect(textOf(html)).toContain('/pricing');
    expect(html).toContain('<a href="#review">');
    expect(dataValues(html, 'level')).toEqual([]);
  });

  it('mark AI in the colour the report gives to AI', () => {
    expect(overviewOf(reviewed([item('x', 'high')]))).toContain(`<b>${COPY.ai.badge}</b>`);
    expect(CSS).toMatch(/\[data-ai-item\] \.chips b[^{]*\{[^}]*color:var\(--sj-ai\)/);
  });

  /** What each item of the list is, for a run of these findings. */
  const orderOf = (runFindings: Finding[], findings: ReviewFinding[]): string[] => {
    const html = fixList(ctxOf(report(runFindings, { review: { reviewer: {}, ingestedAt: T, kind: 'pages', findings } })));
    return [...html.matchAll(/<li data-(ai-item|fix)=/g)].map((m) => m[1]!);
  };
  // text that is hard to read: a visitor loses nothing that the order knows of
  const shouldFix = finding({ id: 'suggest00001', gating: false, severity: 'high', source: 'a11y', details: { ruleId: 'color-contrast' } });

  it.each<[string, ReviewFinding]>([
    ['a suggestion of high importance, however sure', item('x', 'high', 'low')],
    ['one of medium importance that the model is sure of', item('x', 'medium', 'high')],
    ['one of medium importance that it is not sure of', item('x', 'medium', 'low')],
  ])('stand before a warning that costs a visitor nothing known: %s', (_label, said) => {
    expect(orderOf([shouldFix], [said])).toEqual(['ai-item', 'fix']);
  });

  it('stand behind a warning about something a visitor misses, unless they are of high importance', () => {
    const cut = finding({ id: 'cut', gating: false });
    expect(orderOf([cut], [item('x', 'medium', 'medium')])).toEqual(['fix', 'ai-item']);
    expect(orderOf([cut], [item('x', 'high', 'low')])).toEqual(['ai-item', 'fix']);
  });

  it('stand behind what must be fixed, however strong', () => {
    expect(orderOf([mustFix(), shouldFix], [item('x', 'high', 'high')])).toEqual(['fix', 'ai-item']);
  });

  it.each<[string, Report]>([
    ['nothing was reviewed', report([mustFix()])],
    ['only the spec rules were judged', report([mustFix()], { review: { reviewer: {}, ingestedAt: T, kind: 'judge-only', findings: [] } })],
    ['every suggestion is low', reviewed([item('x', 'low', 'high'), item('y', 'low')])],
  ])('are absent when %s', (_label, r) => {
    expect(dataValues(overviewOf(r), 'ai-item')).toEqual([]);
  });

  it('show the title and route of the model as text, cut to a line', () => {
    const html = blockOf([item(`<img src=x> ${'t'.repeat(200)}`, 'high', 'high', `/<script>${'r'.repeat(200)}`)]);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect([...titles(html)[0]!]).toHaveLength(120);
    expect(textOf(html)).not.toContain('r'.repeat(80));
  });
});
