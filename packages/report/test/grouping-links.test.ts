/** Many dead links of one page are one card that names every address (D528); a few, or those of other pages, stay apart. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { groupFindings } from '../src/groups';
import { renderHtml, renderMarkdown } from '../src/index';
import { finding, report, tab, textOf } from './helpers';

const deadLink = (n: number, over: Partial<Finding> = {}): Finding => {
  const id = n.toString(16).padStart(12, '0');
  return finding({
    id, fingerprint: id.padEnd(64, '0'), groupKey: id.padEnd(64, '1'), source: 'broken-links', severity: 'medium', route: '/samples', url: 'http://localhost:3100/samples',
    message: `Link to /missing-${n}.html returns 404`, selector: `li:nth-of-type(${n}) > a`, evidence: {}, details: { url: `http://localhost:3100/missing-${n}.html`, status: 404 }, ...over,
  });
};
const links = (count: number, over: Partial<Finding> = {}, from = 1): Finding[] => Array.from({ length: count }, (_, i) => deadLink(from + i, over));
const sizes = (findings: Finding[]): number[] => groupFindings(findings).map((g) => g.members.length);

describe('dead links on one page', () => {
  it('are one card from five on, and rows of their own below that', () => {
    expect(sizes(links(5))).toEqual([5]);
    expect(sizes(links(4))).toEqual([1, 1, 1, 1]);
  });

  it('stay apart from those of another page, of another status and those already known', () => {
    const all = [...links(5), ...links(5, { route: '/other' }, 10), ...links(5, { details: { status: 500 } }, 20), ...links(5, { status: 'baseline', gating: false }, 30)];
    expect(sizes(all)).toEqual([5, 5, 5, 5]);
  });

  it('do not pull in a dead link that every page has', () => {
    const everywhere = ['/samples', '/other'].map((route, i) => deadLink(99, { route, id: `${i}`.padStart(12, 'e') }));
    expect(sizes([...links(5), ...everywhere])).toEqual([5, 2]);
  });

  it('leave the place of the card and the other findings as they were', () => {
    const clip = finding({ id: 'c'.repeat(12), groupKey: 'c'.repeat(64) });
    expect(groupFindings([clip, ...links(6)]).map((g) => g.first.source)).toEqual(['overflow', 'broken-links']);
  });

  it('are named by address in the page and in the comment', () => {
    const r = report(links(6));
    const page = textOf(tab(renderHtml(r), 'findings'));
    const comment = renderMarkdown(r);
    for (let n = 1; n <= 6; n++) {
      expect(page).toContain(`/missing-${n}.html`);
      expect(comment).toContain(`/missing-${n}.html`);
    }
    expect(page).toContain('and 5 more on this page');
  });
});
