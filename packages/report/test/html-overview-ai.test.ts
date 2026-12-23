/** The Overview shows the three strongest suggestions of the AI review under the fix list, marked as AI and advisory (D448). */
import { describe, expect, it } from 'vitest';
import type { Report, ReviewFinding } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import { CSS } from '../src/html/css';
import { aiSuggestions } from '../src/html/tab-overview';
import { dataValues, report, textOf } from './helpers';
import { ctxOf, mustFix, overviewOf, partsOf, T } from './html-overview-shared';

const item = (title: string, severity: ReviewFinding['severity'], confidence: ReviewFinding['confidence'] = 'medium', route = '/a'): ReviewFinding => ({
  route, severity, confidence, category: 'visual', title, detail: 'd', evidence: 'e',
});

const reviewed = (findings: ReviewFinding[]): Report => report([mustFix()], { review: { reviewer: {}, ingestedAt: T, kind: 'pages', findings } });
const blockOf = (findings: ReviewFinding[]): string => aiSuggestions(ctxOf(reviewed(findings)));
const titles = (html: string): string[] => [...html.matchAll(/<h3>(.*?)<\/h3>/gs)].map((m) => textOf(m[1]!));

describe('the AI suggestions on the Overview', () => {
  it('are the three strongest: high before medium, high confidence first, else in the order of the review', () => {
    const html = blockOf([
      item('medium sure', 'medium', 'high'),
      item('high unsure', 'high', 'low'),
      item('low sure', 'low', 'high'),
      item('high sure', 'high', 'high'),
      item('medium second', 'medium', 'high'),
    ]);
    expect(titles(html)).toEqual(['high sure', 'high unsure', 'medium sure']);
  });

  it('are each marked as AI, with their own words and no level chip, and link to the Review tab', () => {
    const html = blockOf([item('The hero text is hard to read', 'high', 'medium', '/pricing')]);
    expect(dataValues(html, 'ai-item')).toEqual(['finding']);
    expect(textOf(html)).toContain(`${COPY.ai.badge} · high importance · medium confidence`);
    expect(textOf(html)).toContain('/pricing');
    expect(html).toContain('<a href="#review">');
    expect(dataValues(html, 'level')).toEqual([]);
  });

  it('mark AI in the colour the report gives to AI', () => {
    const page = overviewOf(reviewed([item('x', 'high')]));
    expect(page).toContain(`<b>${COPY.ai.badge}</b>`);
    expect(CSS).toMatch(/\[data-part="ai-findings"\] b[^{]*\{[^}]*color:var\(--sj-ai\)/);
  });

  it('are said to be advisory in the heading', () => {
    expect(textOf(/<h2[^>]*>(.*?)<\/h2>/s.exec(blockOf([item('x', 'high')]))![1]!)).toBe(COPY.overview.aiSuggestTitle);
    expect(COPY.overview.aiSuggestTitle).toMatch(/AI.*advisory/);
  });

  it('stand right under the fix list', () => {
    const parts = partsOf(overviewOf(reviewed([item('x', 'medium')]))).filter((part) => part !== 'hint');
    expect(parts.slice(parts.indexOf('fix-list'), parts.indexOf('fix-list') + 2)).toEqual(['fix-list', 'ai-findings']);
  });

  it.each<[string, Report]>([
    ['nothing was reviewed', report([mustFix()])],
    ['only the spec rules were judged', report([mustFix()], { review: { reviewer: {}, ingestedAt: T, kind: 'judge-only', findings: [] } })],
    ['every suggestion is low', reviewed([item('x', 'low', 'high'), item('y', 'low')])],
  ])('are absent when %s', (_label, r) => {
    expect(aiSuggestions(ctxOf(r))).toBe('');
    expect(partsOf(overviewOf(r))).not.toContain('ai-findings');
  });

  it('show the title and route of the model as text, cut to a line', () => {
    const html = blockOf([item(`<img src=x> ${'t'.repeat(200)}`, 'high', 'high', `/<script>${'r'.repeat(200)}`)]);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect([...titles(html)[0]!]).toHaveLength(80);
    expect(textOf(html)).not.toContain('r'.repeat(80));
  });
});
