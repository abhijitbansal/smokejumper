/** What the Review tab's tables say about themselves, so that stacking them on a phone takes nothing from a screen reader. */
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { report, tab } from './helpers';

const full = (): Report =>
  report([], {
    judgments: [{ specId: 'cart', route: '/a', invariant: 'Totals add up', verdict: 'fail', reason: 'They do not', evidence: {} }],
    review: {
      reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z',
      findings: [
        { route: '/a', category: 'ux', severity: 'high', confidence: 'high', title: 'A <td> in a title', detail: 'D', evidence: 'E' },
        { route: '/a', category: 'ux', severity: 'low', confidence: 'high', title: 'T', detail: 'D', evidence: 'E' },
      ],
      judgments: [{ specId: 'cart', route: '/a', invariant: 'The sum shows', verdict: 'pass', reason: 'It does' }],
    },
  });

const ROLE = { table: 'table', thead: 'rowgroup', tbody: 'rowgroup', tr: 'row', th: 'columnheader', td: 'cell' } as const;

describe('the tables of the Review tab', () => {
  const html = tab(renderHtml(full()), 'review');

  it.each(Object.entries(ROLE))('say the role of every %s', (tag, role) => {
    const openings = html.match(new RegExp(`<${tag}\\b[^>]*>`, 'g')) ?? [];
    expect(openings.length).toBeGreaterThan(0);
    for (const opening of openings) expect(opening).toContain(` role="${role}"`);
  });

  it('add a role to the page\'s own tags only, not to text that looks like one', () => {
    expect(html).toContain('A &lt;td&gt; in a title');
  });

  it('add no suggestion copy to a finding with no suggestion', () => {
    expect(html).not.toContain('stack-narrow');
    expect(html).not.toContain('stack-wide');
  });
});
