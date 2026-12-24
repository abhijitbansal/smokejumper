/**
 * The readable formats hold one card for one cause: the accessibility findings of one rule on one page, a contrast fault per
 * colour pair, the layout and speed tips of one rule on one page. report.json keeps every finding and every `groupKey`.
 */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { groupFindings } from '../src/groups';
import { COPY } from '../src/html/copy';
import { findingRows, renderFindings } from '../src/html/tab-findings';
import { renderNetwork } from '../src/html/tab-network';
import { renderHtml, renderMarkdown } from '../src/index';
import { finding, report, textOf } from './helpers';
import { ctxOf } from './html-overview-shared';

let made = 0;
/** A finding of its own `groupKey` and id, so that only what the case says joins it to another. */
function one(over: Partial<Finding> & { rule?: string }): Finding {
  made += 1;
  const id = made.toString(16).padStart(12, '0');
  const { rule = 'link-name', ...rest } = over;
  return finding({ id, groupKey: id.padStart(64, 'f'), source: 'a11y', selector: `#e${made}`, route: '/', gating: false, severity: 'medium', details: { ruleId: rule }, ...rest });
}
const pairOf = (fg: string, over: Partial<Finding> = {}): Finding =>
  one({ details: { ruleId: 'color-contrast', contrast: { fg, bg: '#ffffff', ratio: 2, needed: 4.5 } }, ...over });
const tip = (rule: string, over: Partial<Finding> = {}): Finding => one({ rule, source: 'perf', severity: 'info', ...over });
const sizes = (...findings: Finding[]): number[] => groupFindings(findings).map((g) => g.members.length);
/** A finding of `rule` on an element whose HTML is `html`. */
const at = (html: string, over: Partial<Finding> & { rule?: string } = {}): Finding =>
  one({ ...over, details: { ruleId: over.rule ?? 'link-name', html } });

describe('findings of one rule are one card', () => {
  it.each<[string, () => Finding[]]>([
    ['on one page, elements of one shape', () => [at('<a class="more" href="/a">'), at('<a href="/b" class="more">'), at('<a class="more" href="/c">')]],
    ['on one page, elements of one role and no class', () => [at('<div role="tab" id="a">'), at('<div role="tab" id="b">')]],
    ['on one page, class names that differ by numbers only', () => [at('<a class="col-4 m1">'), at('<a class="col-6 m2">')]],
    ['on one page, class names that differ by a generated part only', () => [at('<a class="css-1x9fk sc-bdVaJa">'), at('<a class="css-7qqp sc-hKgILt">')]],
    ['on one page, module classes that differ by their hash only', () => [at('<a class="Card_link__x1y2z">'), at('<a class="Card_link__9ab4c">')]],
    ['a rule about the structure of the page, whatever the elements', () => [at('<div class="promo">', { rule: 'region' }), at('<p id="note">', { rule: 'region' })]],
    ['a speed tip, on one page', () => [tip('oversized-image'), tip('oversized-image')]],
    ['contrast of one colour pair, on two pages', () => [pairOf('#999999', { route: '/a' }), pairOf('#999999', { route: '/b' })]],
  ])('%s', (_what, findings) => {
    expect(sizes(...findings())).toEqual([findings().length]);
  });

  it('on every page that the first group of the card reaches', () => {
    const shape = 'a'.repeat(64);
    const a = '<a class="more">';
    const findings = [at(a, { route: '/x', groupKey: shape }), at(a, { route: '/y', groupKey: shape }), at(a, { route: '/y' }), at(a, { route: '/x' }), at(a, { route: '/z' })];
    expect(groupFindings(findings).map((g) => g.routes)).toEqual([['/x', '/y'], ['/z']]);
  });

  it('never joins through a second group: a page that only a later group of the card shares opens a card of its own', () => {
    const a = '<a class="more">';
    const both = 'b'.repeat(64);
    const findings = [at(a, { route: '/a' }), at(a, { route: '/a', groupKey: both }), at(a, { route: '/b', groupKey: both }), at(a, { route: '/b' })];
    expect(groupFindings(findings).map((g) => g.routes)).toEqual([['/a', '/b'], ['/b']]);
  });

  it('keeps the order in which each card first appears', () => {
    const findings = [at('<a class="more">', { rule: 'link-name' }), at('<img class="thumb">', { rule: 'image-alt' }), at('<a class="more">', { rule: 'link-name' })];
    expect(groupFindings(findings).map((g) => g.first.id)).toEqual([findings[0]!.id, findings[1]!.id]);
  });
});

describe('findings that stay apart', () => {
  it.each<[string, () => Finding[]]>([
    ['the rules differ', () => [at('<a class="more">', { rule: 'link-name' }), at('<a class="more">', { rule: 'button-name' })]],
    ['the pages differ', () => [at('<a class="more">', { route: '/a' }), at('<a class="more">', { route: '/b' })]],
    ['the pages of a structure rule differ', () => [at('<p>', { rule: 'region', route: '/a' }), at('<p>', { rule: 'region', route: '/b' })]],
    // no class and no role is no sign of one component: a header link and a footer link, or two fields that need two labels
    ['the elements share their tag only', () => [at('<a href="/">'), at('<a href="/x">')]],
    ['the elements share their tag and type only', () => [at('<input type="text" name="email">', { rule: 'label' }), at('<input type="text" name="street">', { rule: 'label' })]],
    ['the tags differ', () => [at('<a class="x">'), at('<button class="x">')]],
    ['the types differ', () => [at('<input type="email" class="field">', { rule: 'label' }), at('<input type="search" class="field">', { rule: 'label' })]],
    ['the roles differ', () => [at('<div role="tab">'), at('<div role="menuitem">')]],
    ['the classes differ', () => [at('<a class="footer-link">'), at('<a class="nav-link">')]],
    ['the classes differ by a word that ends with a number', () => [at('<a class="nav__item-1">'), at('<a class="nav__icon-1">')]],
    ['the HTML of an element is cut inside its tag', () => [at('<a href="/a" class="mo'), at('<a href="/b" class="mo')]],
    ['no HTML is held, so nothing shows the shape', () => [one({}), one({})]],
    ['two elements cover content', () => [one({ source: 'layout', rule: 'covered', selector: '.cookie' }), one({ source: 'layout', rule: 'covered', selector: '.chat' })]],
    ['two elements spill', () => [one({ source: 'layout', rule: 'spills' }), one({ source: 'layout', rule: 'spills' })]],
    ['the colour pairs differ, on one page', () => [pairOf('#999999'), pairOf('#888888')]],
    ['one contrast finding has no colours', () => [pairOf('#999999'), at('<p>', { rule: 'color-contrast' })]],
    ['one of them fails the run', () => [at('<a class="more">', { gating: true }), at('<a class="more">')]],
    ['one is a suggestion and one only worth a look', () => [at('<a class="more">', { severity: 'high' }), at('<a class="more">', { severity: 'info' })]],
    ['one is in the baseline', () => [at('<a class="more">', { status: 'baseline' }), at('<a class="more">')]],
    ['the checks differ', () => [one({ source: 'layout', rule: 'spills' }), one({ source: 'perf', rule: 'spills' })]],
    ['a speed finding fails the run, as a budget does', () => [tip('budget-lcp', { gating: true }), tip('budget-lcp', { gating: true })]],
    ['they name no rule', () => [one({ details: {} }), one({ details: {} })]],
    ['they are of a check that says its own thing each time', () => [one({ source: 'console', rule: 'x' }), one({ source: 'console', rule: 'x' })]],
    ['they are security findings', () => [one({ source: 'security', rule: 'missing-headers' }), one({ source: 'security', rule: 'missing-headers' })]],
  ])('%s', (_what, findings) => {
    expect(sizes(...findings())).toEqual([1, 1]);
  });
});

/** Two cards of two faults each that must be fixed, one of two places that should be, one tip of two places. */
const mixed = (): Finding[] => [
  at('<a class="more">', { rule: 'link-name', gating: true, severity: 'critical' }), at('<a class="more">', { rule: 'link-name', gating: true, severity: 'critical' }),
  at('<img class="thumb">', { rule: 'image-alt', gating: true, severity: 'critical' }), at('<img class="thumb">', { rule: 'image-alt', gating: true, severity: 'critical' }),
  one({ rule: 'region', severity: 'medium' }), one({ rule: 'region', severity: 'medium' }),
  tip('oversized-image'), tip('oversized-image'),
];

/** The Must fix, Should fix and Worth a look columns of the table by kind, each added up. */
function columnSums(html: string): number[] {
  const rows = [...html.matchAll(/<tr data-category="[^"]*">([\s\S]*?)<\/tr>/g)].map((row) => [...row[1]!.matchAll(/<td>(\d*)<\/td>/g)].map((cell) => Number(cell[1])));
  return [0, 1, 2].map((column) => rows.reduce((sum, row) => sum + (row[column] as number), 0));
}

describe('every count of the readable formats is of cards', () => {
  it('in the header, the tab, the headings, the fix list and the table by kind', () => {
    const html = renderHtml(report(mixed()), {});
    expect(html).toContain(`<li data-stat="must">${COPY.shell.stat.must(2)}</li>`);
    expect(html).toContain(`<li data-stat="should">${COPY.shell.stat.should(1)}</li>`);
    expect([...html.matchAll(/class="lv-n">([^<]*)</g)].map((m) => m[1])).toEqual(['2', '1', '1']);
    expect(html).toContain(`Findings <span class="tab-c">${COPY.shell.tab.findings(2)}</span>`);
    expect(html).toContain('2 problems must be fixed');
    expect(html).toContain(COPY.overview.fixCount(2, 2));
    expect(columnSums(html)).toEqual([2, 1, 1]);
  });

  it('in summary.md, one row for each card', () => {
    const rows = renderMarkdown(report(mixed())).split('\n').filter((line) => /^\| (Must fix|Should fix|Worth a look) /.test(line));
    expect(rows).toHaveLength(4);
  });
});

describe('the places of a card', () => {
  /** 25 places of one fault and, last in the report, one of another: more than the card renders. */
  const overTheCap = (): Finding[] => {
    const many = 'c'.repeat(64);
    const often = Array.from({ length: 25 }, (_, i) => at('<a class="more">', { groupKey: many, selector: `#again${i}`, gating: true, severity: 'critical' }));
    return [...often, at('<a class="more">', { selector: '#the-other-fault', gating: true, severity: 'critical' })];
  };

  it('show the proof of each group key before a second proof of one, so no fault is left without its own', () => {
    const findings = overTheCap();
    const html = renderHtml(report(findings), {});
    expect(html).toContain(`<div data-of="${findings.at(-1)!.id}"`);
    expect(html).toContain(`<div data-of="${findings[0]!.id}"`);
  });

  // the script shows a member's block where it has one and writes its words where it is marked as past the cards' blocks
  it('mark as past the rendered ones exactly those that have no block, whatever order the blocks are chosen in', () => {
    const r = report(overTheCap());
    const members = findingRows(ctxOf(r))[0]!.members!;
    const card = renderFindings(ctxOf(r));
    const without = members.filter((m) => !card.includes(`<div data-of="${m.id}" data-slot="proof"`)).map((m) => m.id);
    expect(without).toHaveLength(6); // control: the card is over the cap
    expect(members.filter((m) => m.far !== undefined).map((m) => m.id)).toEqual(without);
  });

  // the card writes a place that every member shares once, above the block of an element past the rendered ones
  it('say a shared place once, also for an element past the rendered ones', () => {
    const card = renderFindings(ctxOf(report(overTheCap())));
    const beyond = /<div data-beyond hidden>[\s\S]*?<\/div>/.exec(card)![0];
    expect(beyond).toContain('data-fill="selector"'); // control: the block is there and names the element
    expect(card.split('data-field="where"')).toHaveLength(2);
  });

  it('are named in summary.md by the message where a finding names no element', () => {
    const files = [tip('large-js', { selector: undefined, message: 'a.js is large' }), tip('large-js', { selector: undefined, message: 'b.js is large' })];
    const row = renderMarkdown(report(files)).split('\n').find((line) => line.startsWith('| Worth a look '));
    expect(row).toContain('<details><summary>2 places</summary>a.js is large<br>b.js is large</details>');
  });

  it('stay one row each on the Network tab, which counts calls and not fixes', () => {
    const calls = [tip('slow-api', { details: { ruleId: 'slow-api' }, message: 'call one' }), tip('slow-api', { details: { ruleId: 'slow-api' }, message: 'call two' })];
    const text = textOf(renderNetwork(ctxOf(report(calls))));
    expect(text).toContain('call one');
    expect(text).toContain('call two');
  });
});
