/** The fix list holds no two equal cards: same title, element and amount are one card with the routes joined (D447). */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import type { RouteSpecFacts } from '../src/html/extras';
import { fixList } from '../src/html/tab-overview';
import { THEME } from '../src/html/theme';
import { dataValues, report, textOf } from './helpers';
import { ctxOf, mustFix, pageFinding, times } from './html-overview-shared';

/** A sideways scroll of `button.next`, on its own route and in a group of its own. */
const scroll = (id: string, over: Partial<Finding> = {}, past = 7): Finding =>
  mustFix({ id, route: `/${id}`, source: 'overflow', selector: 'button.next', details: { kind: 'page-scroll', rightEdge: 375 + past, viewportWidth: 375 }, ...over });

const cardsOf = (findings: Finding[], specs?: RouteSpecFacts[]): string[] =>
  dataValues(fixList(ctxOf(report(findings), specs === undefined ? {} : { specs })), 'fix');

describe('two groups with the same title, element and amount', () => {
  it('are one card, linked to the first, with the routes joined', () => {
    const html = fixList(ctxOf(report([scroll('a'), scroll('b')])));
    expect(dataValues(html, 'fix')).toEqual(['a']);
    expect(textOf(html)).toContain('button.next, 7 px past the edge at 375 px · /a, /b');
    expect(textOf(html)).not.toContain('seen on');
  });

  it('name at most three routes and count the rest', () => {
    const html = fixList(ctxOf(report(['a', 'b', 'c', 'd', 'e'].map((id) => scroll(id)))));
    expect(textOf(html)).toContain('/a, /b, /c and 2 more');
  });

  it('are one card on one route too, which is then named once', () => {
    const html = fixList(ctxOf(report([scroll('a'), scroll('b', { route: '/a' })])));
    expect(dataValues(html, 'fix')).toEqual(['a']);
    expect(textOf(html)).toContain('button.next, 7 px past the edge at 375 px · /a stands for 2 problems');
  });

  it('take the criticality of the most critical of all their routes', () => {
    const html = fixList(ctxOf(report([scroll('a'), scroll('b')]), { specs: [{ route: '/b', criticality: 'high' }] }));
    expect(dataValues(html, 'criticality')).toEqual(['high']);
  });

  it('stand where the most severe of them stands, among cards of as many routes', () => {
    const wide = { severity: 'high' as const, selector: '.other', groupKey: 'm'.repeat(64) };
    const findings = [scroll('low', { severity: 'medium' }), scroll('mid', wide), scroll('mid2', wide), scroll('top', { severity: 'critical' })];
    expect(cardsOf(findings)).toEqual(['top', 'mid']);
  });

  it('take the best severity of them, whichever stands on more routes', () => {
    const wide = { severity: 'medium' as const, groupKey: 'w'.repeat(64) };
    const other = { severity: 'high' as const, selector: '.other', groupKey: 'm'.repeat(64) };
    const findings = [scroll('few', wide), scroll('few2', wide), scroll('mid', other), scroll('mid2', other), scroll('mid3', other), scroll('top', { severity: 'critical' })];
    expect(cardsOf(findings)).toEqual(['few', 'mid']);
  });
});

describe('cards that differ stay apart', () => {
  it.each<[string, Finding]>([
    ['another amount', scroll('b', {}, 9)],
    ['another element', scroll('b', { selector: 'button.prev' })],
    ['another title', scroll('b', { source: 'a11y', details: { ruleId: 'target-size' } })],
  ])('with %s', (_label, other) => {
    expect(cardsOf([scroll('a'), other])).toEqual(['a', 'b']);
  });

  // cut to 80 characters both lines read the same; they are still two elements
  it('with two long selectors that differ only in what is cut off', () => {
    const tail = ' > div.row'.repeat(12);
    expect(cardsOf([scroll('a', { selector: `main${tail}` }), scroll('b', { selector: `aside${tail}` })])).toEqual(['a', 'b']);
  });

  it('when neither names anything, unless both say a page could not be checked for the same reason', () => {
    const nameless = (id: string): Finding => mustFix({ id, route: `/${id}`, source: 'console', selector: undefined, message: '' });
    expect(cardsOf([nameless('a'), nameless('b')])).toEqual(['a', 'b']);
    expect(cardsOf([pageFinding('unreachable', { id: 'a', route: '/a' }), pageFinding('unreachable', { id: 'b', route: '/b' })])).toEqual(['a']);
    expect(cardsOf([pageFinding('unreachable', { id: 'a', route: '/a' }), pageFinding('redirected-offsite', { id: 'b', route: '/b' })])).toEqual(['a', 'b']);
  });
});

describe('the heading of the fix list', () => {
  const heading = (findings: Finding[]): string => textOf(/<h2[^>]*>(.*?)<\/h2>/s.exec(fixList(ctxOf(report(findings))))![1]!);
  const distinct = (n: number): Finding[] => times(n, (i) => scroll(`r${i}`, { selector: `.e${i}` }));

  it('counts the groups its cards stand for, not the cards', () => {
    expect(heading([scroll('a'), scroll('b'), scroll('c', { selector: '.other' })])).toBe(`${COPY.overview.fixTitle} 3`);
  });

  it('says how many of all the groups are listed when some are on Findings only', () => {
    const shown = THEME.layout.fixesShown;
    expect(heading(distinct(shown + 2))).toBe(`${COPY.overview.fixTitle} ${shown} of ${shown + 2}`);
  });

  it('counts the groups it does not list in the link to the rest', () => {
    const shown = THEME.layout.fixesShown;
    const html = fixList(ctxOf(report([...distinct(shown + 1), scroll('twin', { selector: '.e0' })])));
    expect(textOf(html)).toContain(COPY.overview.fixRest(1));
  });
});
