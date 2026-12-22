import type { Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { renderReviewLine } from '../src/review-line';
import { report, tab, textOf } from './helpers';

type Review = NonNullable<Report['review']>;

/**
 * A review whose reviewer, in a hand-edited report or one from another writer, lists routes the pack never held
 * (the stored schema is lenient: `--ingest` checks the list, the report does not see it).
 */
const handEdited = (): Report => {
  const review: Review = {
    reviewer: { model: 'm', harness: 'h' },
    ingestedAt: '2026-12-19T10:00:00.000Z',
    kind: 'pages',
    findings: [],
    coverage: {
      // /a and /b share one URL: the pack held 2 distinct URLs, which a sum would call 3
      offered: [{ route: '/a', urls: ['http://x/a', 'http://x/shared'] }, { route: '/b', urls: ['http://x/shared'] }, { route: '/c', urls: ['http://x/c'] }],
      widths: [375], runWidths: [375], notReviewable: [], leftOut: [], leftOutMore: 0,
      reviewed: [{ route: '/a' }, { route: '/b' }, { route: '/c' }, { route: '/not-in-pack-1' }, { route: '/not-in-pack-2', url: 'http://x/elsewhere' }],
    },
  };
  return report([], { review });
};

describe('the coverage of a review is counted one way (F8 of the 0.3 review)', () => {
  it('the summary line, the Overview and the Review tab agree: 3 of 3, never 5 of 3', () => {
    const run = handEdited();
    const html = renderHtml(run);
    expect(renderReviewLine(run)).toContain('3 of 3 routes in the pack');
    expect(renderReviewLine(run)).not.toMatch(/\b5 of 3\b/);
    expect(textOf(tab(html, 'overview'))).toContain(COPY.ai.lineRan(3, 3, 0).split(',')[0]!);
    expect(textOf(tab(html, 'review'))).toContain(COPY.ai.reviewed);
    expect(textOf(tab(html, 'review'))).toContain(COPY.review.routes(3, 3));
    expect(textOf(tab(html, 'review'))).not.toMatch(/\(reported by the reviewer\) 5 routes/);
  });

  it('a URL held under two routes counts once: 3 distinct URLs on 3 routes name no URLs, in the line, the Overview and the Review tab', () => {
    const run = handEdited(); // 4 URLs are listed, 3 are distinct
    const html = renderHtml(run);
    expect(renderReviewLine(run)).not.toContain('URL');
    expect(textOf(tab(html, 'review'))).toContain(`${COPY.review.routes(3, 3)} at 375 px`);
    expect(textOf(tab(html, 'review'))).not.toContain('URLs');
    expect(textOf(tab(html, 'overview'))).not.toContain('4 URLs');
  });

  it('a judge-only review that was declined says so in the summary line, as the Review tab does', () => {
    const run = report([], {
      review: { reviewer: { model: 'm', harness: 'h' }, ingestedAt: '2026-12-19T10:00:00.000Z', kind: 'judge-only', findings: [] },
      reviewStatus: { state: 'not-run', reason: 'declined', recordedAt: '2026-12-19T10:00:00.000Z' },
    });
    expect(renderReviewLine(run)).toBe('AI review (advisory): spec rules judged, pages not reviewed (declined)');
    expect(textOf(tab(renderHtml(run), 'review'))).toContain(COPY.review.judgeOnly('declined'));
  });
});
