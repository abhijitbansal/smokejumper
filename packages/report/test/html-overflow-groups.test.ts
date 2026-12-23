/**
 * A row of boxes of one tag and edges joins several elements (D457): the card and the pull request comment say how many, and
 * never name the first as if it were all of them.
 */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { findingItem } from '../src/html/tab-findings';
import { fixList } from '../src/html/tab-overview';
import { renderMarkdown } from '../src/markdown';
import { finding, report, textOf } from './helpers';
import { ctxOf } from './html-overview-shared';

let made = 0;
function box(route: string, selector: string, sameKind?: number): Finding {
  const id = (++made).toString(16).padStart(12, '0');
  return finding({
    id,
    fingerprint: id.padEnd(64, '0'),
    groupKey: 'k'.repeat(64),
    route,
    url: `http://localhost:3100${route}`,
    selector,
    message: `Page scrolls sideways at 375px: ${selector}`,
    details: { kind: 'page-scroll', viewportWidth: 375, rightEdge: 399, tag: 'aside', leftEdge: 0, ...(sameKind === undefined ? {} : { sameKind }) },
  });
}

/** The line of the fix card under its title, as a reader meets it. */
const whereOfFix = (findings: Finding[]): string => textOf(/<p class="where">(.*?)<\/p>/s.exec(fixList(ctxOf(report(findings))))![1]!);

const cardOf = (findings: Finding[]): string => {
  const ctx = ctxOf(report(findings));
  return findingItem(ctx, ctx.groups[0]!);
};

/** The element cell of each row of the comment's table of findings. */
const commentElements = (findings: Finding[]): string[] =>
  renderMarkdown(report(findings), {}).split('\n').filter((line) => line.startsWith('| Must fix')).map((line) => line.split('|').at(-2)!.trim());

const notes = (): Finding[] => [box('/a', 'aside.tip'), box('/b', 'aside.caution'), box('/c', 'aside.warning')];

describe('a row that joins several elements', () => {
  it('says on the fix card how many elements there are, beside the number of routes', () => {
    expect(whereOfFix(notes())).toBe('aside.tip, 24 px past the edge at 375 px and 2 more elements like it · /a seen on 3 routes');
  });

  it('counts the elements of its first page with those of the others, and each element once', () => {
    const rows = [box('/a', 'aside.tip', 1), box('/a', 'aside.caution'), box('/b', 'aside.tip'), box('/b', 'aside.warning', 2)];
    // tip and one like it, caution, warning and two like it: six
    expect(whereOfFix(rows)).toContain(' and 5 more elements like it · ');
  });

  it('counts the elements like each other on one page too', () => {
    expect(whereOfFix([box('/a', 'aside.tip', 1), box('/a', 'aside.caution', 1)])).toContain(' and 3 more elements on this page · ');
  });

  it.each<[string, Finding[], string]>([
    ['one element of one page', [box('/a', 'aside.tip')], 'aside.tip, 24 px past the edge at 375 px · /a'],
    ['one element that stands for more like it', [box('/a', 'aside.tip', 2)], 'aside.tip, 24 px past the edge at 375 px and 2 more like it · /a'],
    ['the same element on two routes', [box('/a', 'aside.tip'), box('/b', 'aside.tip')], 'aside.tip, 24 px past the edge at 375 px · /a seen on 2 routes'],
  ])('says nothing more of %s (control)', (_name, rows, line) => {
    expect(whereOfFix(rows)).toBe(line);
  });

  it('says it on the card on Findings too, and lists an element of a page with how many are like it', () => {
    const card = textOf(cardOf([box('/a', 'aside.tip'), box('/a', 'aside.caution', 2), box('/b', 'aside.warning')]));
    expect(card).toContain('and 4 more elements like it');
    expect(card).toContain('and 3 more elements on this page');
    expect(card).toContain('aside.caution and 2 more like it');
  });

  it('says it in the pull request comment', () => {
    expect(commentElements(notes())).toEqual(['aside.tip and 2 more elements like it']);
  });

  it('counts one box once, at whatever place among its siblings each page has it', () => {
    const rows = [box('/a', 'div.container'), box('/b', 'div.container:nth-of-type(2)'), box('/c', 'div.container:nth-of-type(5)')];
    expect(whereOfFix(rows)).toBe('div.container, 24 px past the edge at 375 px · /a seen on 3 routes');
    expect(textOf(cardOf(rows))).not.toContain('like it');
    expect(commentElements(rows)).toEqual(['div.container']);
  });

  it('still counts two boxes of one page that read alike with their places left out', () => {
    const rows = [box('/a', 'div.card:nth-of-type(1)'), box('/a', 'div.card:nth-of-type(2)'), box('/b', 'div.card')];
    expect(whereOfFix(rows)).toContain(' and 1 more element on this page · ');
    expect(commentElements(rows)).toEqual(['div.card:nth-of-type(1) and 1 more element like it']);
  });

  it('says in the comment how many elements one page holds too', () => {
    expect(commentElements([box('/a', 'aside.tip'), box('/a', 'aside.caution')])).toEqual(['aside.tip and 1 more element like it']);
  });

  it('leaves the element of a row of one element as it was in the comment (control)', () => {
    expect(commentElements([box('/a', 'aside.tip'), box('/b', 'aside.tip')])).toEqual(['aside.tip']);
  });

  it('adds nothing to the row of another check that joins several elements (control)', () => {
    const rows = [box('/a', 'p.one'), box('/b', 'p.two')].map((f): Finding => ({ ...f, source: 'a11y', details: { ruleId: 'color-contrast' } }));
    expect(commentElements(rows)).toEqual(['p.one']);
    expect(whereOfFix(rows)).not.toContain('like it');
  });
});
