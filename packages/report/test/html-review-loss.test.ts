/** What a visitor loses, when an AI review finding says so: one line on the Review tab and in the Overview's AI block. */
import { describe, expect, it } from 'vitest';
import type { Report, ReviewFinding } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { report, tab, textOf } from './helpers';

/** A review with one finding; `loss` is taken as the file holds it, which may be anything. */
const reviewed = (loss?: unknown): Report =>
  report([], {
    review: {
      reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z',
      findings: [{ route: '/a', category: 'ux', severity: 'high', confidence: 'high', title: 'T', detail: 'D', evidence: 'E', ...(loss === undefined ? {} : { loss }) } as ReviewFinding],
    },
  });

const PLACES = ['review', 'overview'] as const;
const sectionOf = (r: Report, id: (typeof PLACES)[number]): string => tab(renderHtml(r), id);

describe.each(PLACES)('the loss of a finding on %s', (place) => {
  it('is one line, with its breaks and runs of space closed up', () => {
    const html = sectionOf(reviewed('They cannot\n  see the\tprice.'), place);
    expect(textOf(html)).toContain('What the visitor loses: They cannot see the price.');
  });

  it('is cut at 200 characters', () => {
    const html = sectionOf(reviewed('a'.repeat(500)), place);
    expect(textOf(html)).toContain(`What the visitor loses: ${'a'.repeat(199)}…`);
    expect(html).not.toContain('a'.repeat(200));
  });

  it('shows markup as text', () => {
    const html = sectionOf(reviewed('<img src=x onerror=alert(1)>'), place);
    expect(html).not.toContain('<img src=x');
    expect(textOf(html)).toContain('What the visitor loses: <img src=x onerror=alert(1)>');
  });

  it.each<[string, unknown]>([
    ['absent', undefined],
    ['empty', ''],
    ['only space', ' \n '],
    ['a number', 7],
    ['an object', { text: 'x' }],
    ['null', null],
  ])('is left out when it is %s', (_label, loss) => {
    const html = sectionOf(reviewed(loss), place);
    expect(textOf(html)).not.toContain('visitor loses');
    expect(textOf(html)).toContain('T');
  });
});
