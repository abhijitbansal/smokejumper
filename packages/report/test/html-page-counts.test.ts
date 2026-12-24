/** "Also on N other pages" counts routes; the other elements of one route are counted apart, on the card and on the fix card. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { buildCtx } from '../src/html/context';
import { fixList } from '../src/html/tab-overview';
import { findingItem } from '../src/html/tab-findings';
import { report, textOf } from './helpers';
import { manyMembers, membersReport, shownMarkup } from './members-shared';

/** One group of findings, one per entry of `routes`, each with its own element `.row-<n>`. */
const onRoutes = (routes: readonly string[]): Finding[] =>
  manyMembers(routes.length, (i) => ({ route: routes[i]!, url: `http://localhost:3100${routes[i]!}` }));

const cardOf = (findings: Finding[]): string => {
  const ctx = buildCtx(membersReport(findings), {});
  return findingItem(ctx, ctx.groups[0]!);
};
const shownText = (findings: Finding[]): string => textOf(shownMarkup(cardOf(findings)));
const fixText = (findings: Finding[]): string => textOf(fixList(buildCtx(report(findings), {})));

const repeat = (route: string, n: number): string[] => Array.from({ length: n }, () => route);

/** The routes the "Also on" list links to, in page order, hidden ones too. */
const listedPages = (card: string): string[] => [...card.matchAll(/href="#findings\?route=([^"]*)"/g)].map((m) => decodeURIComponent(m[1]!));

describe('165 elements of one problem on one route', () => {
  const findings = onRoutes(repeat('/a', 165));

  it('the card counts no other page and says how many more elements this page has', () => {
    expect(shownText(findings)).not.toContain('Also on');
    expect(shownText(findings)).toContain('and 164 more elements on this page');
    expect(listedPages(cardOf(findings))).toEqual([]);
  });

  it('the card links to every element, the one on screen hidden', () => {
    const card = cardOf(findings);
    expect(card.match(/<li data-el=/g)).toHaveLength(165);
    expect(card).toContain('<li data-el="c00000000001" hidden>');
    expect(card).toContain('<li data-el="c00000000165"><a href="#finding-c00000000165" data-also="c00000000165"><code>.row-165</code></a></li>');
  });

  it('the fix card says the same count', () => {
    expect(fixText(findings)).toContain('.row-1 and 164 more elements on this page · /a');
  });
});

describe('a problem on 4 routes, one element each', () => {
  const findings = onRoutes(['/a', '/b', '/c', '/d']);

  it('counts 3 other pages and no element more', () => {
    expect(shownText(findings)).toContain('Also on 3 other pages');
    expect(cardOf(findings)).not.toContain('on this page');
    expect(fixText(findings)).not.toContain('on this page');
  });
});

describe('a problem with several elements on some routes', () => {
  // /a 25 elements (past the 20 the card renders in full), /b one, /c two
  const findings = onRoutes([...repeat('/a', 25), '/b', ...repeat('/c', 2)]);

  it('counts each route once', () => {
    expect(shownText(findings)).toContain('Also on 2 other pages');
    expect(listedPages(cardOf(findings))).toEqual(['/a', '/b', '/c']);
  });

  it('says the elements of the page on screen, and holds those of the other pages hidden', () => {
    const shown = shownText(findings);
    expect(shown).toContain('and 24 more elements on this page');
    expect(shown).not.toContain('and 1 more element on this page');
    const card = cardOf(findings);
    expect(card).toContain('<details class="also" data-here="/c" hidden><summary>and 1 more element on this page</summary>');
    expect(card).not.toContain('data-here="/b"');
  });

  it('the fix card says the count of its first page', () => {
    expect(fixText(findings)).toContain('.row-1 and 24 more elements on this page · /a');
  });
});

describe('the count of elements on one page', () => {
  it('counts an element once, however many findings name it', () => {
    const findings = onRoutes(repeat('/a', 3)).map((f, i) => ({ ...f, selector: i === 2 ? '.row-1' : f.selector! }));
    expect(shownText(findings)).toContain('and 1 more element on this page');
  });

  it('says no "elements" of findings that name none', () => {
    const findings = onRoutes(repeat('/a', 2)).map((f) => ({ ...f, selector: undefined }));
    expect(shownText(findings)).toContain('and 1 more on this page');
    expect(shownText(findings)).not.toContain('more element');
  });
});
