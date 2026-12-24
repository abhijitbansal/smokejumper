/** A layout finding is titled by its rule, says what to do about that rule, and names what is covered or by how much it spills. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { COPY, titleOf, whatToDo } from '../src/html/copy';
import { findingItem } from '../src/html/tab-findings';
import { fixList } from '../src/html/tab-overview';
import { dataValues, report, textOf } from './helpers';
import { ctxOf, mustFix } from './html-overview-shared';

const layout = (rule: string, details: Record<string, unknown> = {}, over: Partial<Finding> = {}): Finding =>
  mustFix({ source: 'layout', gating: false, severity: 'medium', selector: '.banner', details: { ruleId: rule, ...details }, ...over });

const listOf = (findings: Finding[]): string => fixList(ctxOf(report(findings)));

function thingOf(f: Finding): string | null {
  const found = /<span data-field="thing">(.*?)<\/span>/s.exec(listOf([f]));
  return found === null ? null : textOf(found[1]!);
}

describe('the title and the advice of a layout finding', () => {
  it.each([
    ['covered', 'Something covers this content', 'Open the page at that width, then move the box, make it smaller or let it be closed, so what is under it can be read and pressed. A tip does not fail the run.'],
    ['spills', 'Content runs into the next block', 'Give the block room for what it holds: let it grow or wrap, and drop a fixed height. A tip does not fail the run.'],
  ])('is that of its rule for %s, on the fix card and on Findings', (rule, title, todo) => {
    const ctx = ctxOf(report([layout(rule)]));
    for (const html of [fixList(ctx), findingItem(ctx, ctx.groups[0]!)]) {
      expect(textOf(html)).toContain(title);
      expect(textOf(html)).toContain(todo);
    }
  });

  it('keeps the words of the source for a rule it does not know', () => {
    expect(titleOf('layout', 'overlaps')).toBe('Something covers or runs into something else');
    expect(whatToDo('layout', 'overlaps')).toBe(whatToDo('layout'));
  });

  it('two rules on one element are two cards', () => {
    expect(dataValues(listOf([layout('covered', {}, { id: 'a' }), layout('spills', {}, { id: 'b' })]), 'fix')).toEqual(['a', 'b']);
  });
});

describe('the amount of a layout finding', () => {
  it.each<[string, Finding, string]>([
    ['the one thing it covers', layout('covered', { covered: ['Buy now'], count: 1 }), '.banner, covers "Buy now"'],
    ['the names it covers and how many more', layout('covered', { covered: ['Buy', 'Total', 'Pay'], count: 5 }), '.banner, covers "Buy", "Total", "Pay" and 2 more'],
    ['the count alone when no name is stored', layout('covered', { count: 4 }), '.banner, covers 4 items'],
    ['one item, counted', layout('covered', { count: 1 }), '.banner, covers 1 item'],
    ['the pixels it spills', layout('spills', { past: 24 }), '.banner, 24 px into the next block'],
  ])('is %s', (_label, f, thing) => {
    expect(thingOf(f)).toBe(thing);
  });

  it.each<[string, Finding]>([
    ['nothing stored', layout('covered')],
    ['names that are not text and a count that is not a number', layout('covered', { covered: [3, null], count: '4' })],
    ['pixels that are not a number', layout('spills', { past: '24' })],
    ['no overlap', layout('spills', { past: 0 })],
  ])('is left out with %s, and the element stands alone', (_label, f) => {
    expect(thingOf(f)).toBe('.banner');
  });

  it('keeps the element and counts the names that do not fit in 80 characters', () => {
    const covered = ['a', 'b', 'c'].map((letter) => letter.repeat(60));
    const thing = thingOf(layout('covered', { covered, count: 5 }, { selector: 'div.cookie-banner' }))!;
    // a second name of 20 characters would push the element off the line
    expect(thing).toBe(`div.cookie-banner, covers "${'a'.repeat(19)}…" and 4 more`);
  });

  it('shows markup in a covered name as text', () => {
    const html = listOf([layout('covered', { covered: ['<img src=x>'], count: 1 })]);
    expect(html).not.toContain('<img');
    expect(textOf(html)).toContain('covers "<img src=x>"');
  });

  it('two boxes that cover different things are two cards', () => {
    const findings = [layout('covered', { covered: ['Buy'], count: 1 }, { id: 'a', route: '/a' }), layout('covered', { covered: ['Pay'], count: 1 }, { id: 'b', route: '/b' })];
    expect(dataValues(listOf(findings), 'fix')).toEqual(['a', 'b']);
  });

  it('is on a list that says it gives suggestions, since a layout finding fails no run', () => {
    expect(textOf(listOf([layout('spills', { past: 24 })]))).toContain(COPY.overview.fixTitleSuggestions);
  });
});
