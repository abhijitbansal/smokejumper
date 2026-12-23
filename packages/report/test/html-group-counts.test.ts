/** The verdict, the header, the tab, the heading of the fix list and "Show N more" all count groups; a card says how many it stands for. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import { fixList } from '../src/html/tab-overview';
import { THEME } from '../src/html/theme';
import { renderHtml } from '../src/index';
import { dataValues, report, tab, textOf } from './helpers';
import { ctxOf, mustFix, pageFinding, times } from './html-overview-shared';

/** A sideways scroll of `button.next`, 7 px past the edge, on its own route and in a group of its own. */
const scroll = (id: string, over: Partial<Finding> = {}): Finding =>
  mustFix({ id, route: `/${id}`, source: 'overflow', selector: 'button.next', details: { kind: 'page-scroll', rightEdge: 382, viewportWidth: 375 }, ...over });

const failed = (id: string, method: string): Finding =>
  mustFix({ id, source: 'failed-requests', selector: undefined, request: { method, url: 'http://localhost:3100/api/x', status: 500 } });

const fixOf = (findings: Finding[]): string => fixList(ctxOf(report(findings)));

describe('a card that stands for more than one group', () => {
  it('says how many and links to each', () => {
    const html = fixOf([scroll('a'), scroll('b'), scroll('c')]);
    expect(textOf(html)).toContain('stands for 3 problems');
    expect(html.match(/<a href="#finding-[abc]">Problem \d on [^<]*<code>[^<]*<\/code><\/a>/g)).toEqual([
      '<a href="#finding-a">Problem 1 on <code>/a</code></a>',
      '<a href="#finding-b">Problem 2 on <code>/b</code></a>',
      '<a href="#finding-c">Problem 3 on <code>/c</code></a>',
    ]);
  });

  it('a card of one group says no such thing', () => {
    expect(textOf(fixOf([scroll('a')]))).not.toContain('stands for');
  });
});

describe('two failed requests of one address with different methods', () => {
  const findings = [failed('get', 'GET'), failed('post', 'POST')];

  it('are two cards, each naming its method', () => {
    const html = fixOf(findings);
    expect(dataValues(html, 'fix')).toEqual(['get', 'post']);
    expect(textOf(html)).toContain('500 GET /api/x');
    expect(textOf(html)).toContain('500 POST /api/x');
  });
});

describe('the counts of one run agree', () => {
  // 4 groups that read alike (one card), 3 pages that did not load (one card), 4 more groups, 1 ignored group
  const unreachable = times(3, (i) => pageFinding('unreachable', { id: `down${i}`, route: `/down${i}`, groupKey: `down${i}` }));
  const alike = times(4, (i) => scroll(`same${i}`, { groupKey: `same${i}` }));
  const distinct = times(4, (i) => scroll(`own${i}`, { selector: `.e${i}`, groupKey: `own${i}` }));
  const ignored = scroll('off', { selector: '.off', status: 'suppressed', gating: false, groupKey: 'off' });
  const findings = [...alike, ...unreachable, ...distinct, ignored];
  const must = 4 + 3 + 4;
  const html = renderHtml(report(findings));
  const list = fixOf(findings);
  const shownCards = THEME.layout.fixesShown;
  const shownGroups = (): number =>
    [...list.matchAll(/<li data-fix="[^"]*">([\s\S]*?)(?=<li data-fix=|<\/ol>)/g)].reduce((sum, card) => sum + Number(/stands for (\d+) problems/.exec(textOf(card[1]!))?.[1] ?? 1), 0);

  it('the header, the tab and the Findings heading say the number of groups', () => {
    expect(textOf(html)).toContain(`${must} Must fix`);
    expect(textOf(html)).toContain(`${must} must fix`);
    expect(tab(html, 'findings')).toContain(`<span class="lv-n">${must}</span>`);
  });

  it('the heading of the fix list says the groups it lists of all groups', () => {
    expect(dataValues(list, 'fix')).toHaveLength(shownCards);
    const heading = textOf(/<h2[^>]*>(.*?)<\/h2>/s.exec(list)![1]!);
    expect(heading).toBe(`${COPY.overview.fixTitle} ${shownGroups()} of ${must}`);
  });

  it('"Show N more" says the groups it does not list', () => {
    expect(textOf(list)).toContain(COPY.overview.fixRest(must - shownGroups()));
  });

  it('the verdict counts the problem groups and says the unchecked pages apart', () => {
    expect(textOf(tab(html, 'overview'))).toContain(COPY.verdict.failAndUnchecked(must - unreachable.length, unreachable.length));
  });
});
