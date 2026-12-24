/**
 * The readable formats hold one card for one cause: the accessibility findings of one rule on one page, a contrast fault per
 * colour pair, the layout and speed tips of one rule on one page. report.json keeps every finding and every `groupKey`.
 */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { groupFindings } from '../src/groups';
import { COPY } from '../src/html/copy';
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

describe('findings of one rule are one card', () => {
  it.each<[string, () => Finding[]]>([
    ['accessibility, on one page, whatever their elements', () => [one({}), one({}), one({})]],
    ['layout, on one page', () => [one({ source: 'layout', rule: 'spills' }), one({ source: 'layout', rule: 'spills' })]],
    ['a speed tip, on one page', () => [tip('oversized-image'), tip('oversized-image')]],
    ['contrast of one colour pair, on two pages', () => [pairOf('#999999', { route: '/a' }), pairOf('#999999', { route: '/b' })]],
  ])('%s', (_what, findings) => {
    expect(sizes(...findings())).toEqual([findings().length]);
  });

  it('on every page that a group of the same element shape reaches', () => {
    const shape = 'a'.repeat(64);
    const findings = [one({ route: '/x', groupKey: shape }), one({ route: '/y', groupKey: shape }), one({ route: '/y' }), one({ route: '/x' }), one({ route: '/z' })];
    expect(groupFindings(findings).map((g) => g.routes)).toEqual([['/x', '/y'], ['/z']]);
  });

  it('keeps the order in which each card first appears', () => {
    const findings = [one({ rule: 'link-name' }), one({ rule: 'image-alt' }), one({ rule: 'link-name' })];
    expect(groupFindings(findings).map((g) => g.first.id)).toEqual([findings[0]!.id, findings[1]!.id]);
  });
});

describe('findings that stay apart', () => {
  it.each<[string, () => Finding[]]>([
    ['the rules differ', () => [one({ rule: 'link-name' }), one({ rule: 'button-name' })]],
    ['the pages differ', () => [one({ route: '/a' }), one({ route: '/b' })]],
    ['the colour pairs differ, on one page', () => [pairOf('#999999'), pairOf('#888888')]],
    ['one contrast finding has no colours', () => [pairOf('#999999'), one({ rule: 'color-contrast' })]],
    ['one of them fails the run', () => [one({ gating: true }), one({})]],
    ['one is a suggestion and one only worth a look', () => [one({ severity: 'high' }), one({ severity: 'info' })]],
    ['one is in the baseline', () => [one({ status: 'baseline' }), one({})]],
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
  one({ rule: 'link-name', gating: true, severity: 'critical' }), one({ rule: 'link-name', gating: true, severity: 'critical' }),
  one({ rule: 'image-alt', gating: true, severity: 'critical' }), one({ rule: 'image-alt', gating: true, severity: 'critical' }),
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
