/**
 * One fault of one component is one card (D472): the `groupKey` of report.json stays as it is, and only the readable formats
 * join groups of one accessibility rule whose elements are built alike. The card lists every place.
 */
import { describe, expect, it } from 'vitest';
import { buildReport, type Finding, type Report, type ReportMeta, type RunOutcome } from '@smokejumper/core';
import { groupFindings } from '../src/groups';
import { buildCtx } from '../src/html/context';
import { IGNORE_PURE_PART } from '../src/html/script-ignore';
import { findingItem } from '../src/html/tab-findings';
import { renderMarkdown } from '../src/index';
import { finding, report, textOf } from './helpers';

const meta: ReportMeta = {
  toolVersion: '0.0.0',
  runId: '20261203-120000-abcd',
  mode: 'crawl',
  baseURL: 'http://localhost:3100',
  devServer: false,
  judge: 'off',
  modelCalls: 0,
  costUsd: 0,
};

/** 23 words: ids that `a11yShape` keeps apart, as the fields of one filter list have. */
const WORDS = 'alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey'.split(' ');

type Raw = RunOutcome['findings'][number];
const unlabelled = (word: string): Raw => ({
  checkId: 'a11y',
  severity: 'critical',
  gating: true,
  message: `Form elements must have labels (label) at #${word}`,
  target: `label #${word}`,
  selector: `#${word}`,
  details: { ruleId: 'label', help: 'Form elements must have labels', html: `<input type="checkbox" class="facet-box" id="${word}" value="${word}">` },
  route: '/shop',
  url: 'http://localhost:3100/shop',
  viewport: 375,
  evidence: {},
});
const build = (raws: Raw[]): Report =>
  buildReport(
    { pages: [], findings: raws, flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-03T12:00:00.000Z', durationMs: 5, budgetExhausted: false },
    meta,
    { baseline: null, specs: [] },
  );

const cardOf = (r: Report): string => {
  const ctx = buildCtx(r, {});
  return findingItem(ctx, ctx.groups[0]!);
};

describe('one label fault on 23 fields of one component', () => {
  const r = build(WORDS.map(unlabelled));

  it('is one card, while report.json keeps a groupKey for each field', () => {
    expect(new Set(r.findings.map((f) => f.groupKey)).size).toBe(23);
    expect(groupFindings(r.findings).map((g) => g.members.length)).toEqual([23]);
  });

  it('lists every place on the card', () => {
    const text = textOf(cardOf(r));
    expect(text).toContain('and 22 more elements on this page');
    for (const word of WORDS) expect(cardOf(r)).toContain(`<code>#${word}</code>`);
  });

  it('lists every place in the row of the PR comment', () => {
    const rows = renderMarkdown(r).split('\n').filter((line) => line.startsWith('| Must fix '));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('23 elements');
    for (const word of WORDS) expect(rows[0]).toContain(`#${word}`);
  });

  it('names a finding of each field for Ignore everywhere', () => {
    const every = /data-every="([^"]*)"/.exec(cardOf(r))?.[1];
    expect(every?.split(' ').sort()).toEqual(r.findings.map((f) => f.id).sort());
  });
});

describe('the ids that Ignore everywhere takes', () => {
  const everyOf = new Function(`${IGNORE_PURE_PART}\n return igEveryOf;`)() as (listed: string | null, id: string) => string[];

  it('are those the card names, else the finding on screen', () => {
    expect([everyOf('aaaaaaaaaaaa bbbbbbbbbbbb', 'cccccccccccc'), everyOf(null, 'cccccccccccc')]).toEqual([['aaaaaaaaaaaa', 'bbbbbbbbbbbb'], ['cccccccccccc']]);
  });

  it('are not named by the card of one problem', () => {
    expect(cardOf(build([unlabelled('alpha')]))).not.toContain('data-every');
  });
});

/** Two findings of two groupKeys that differ only by what the case says. */
const pair = (first: Partial<Finding>, second: Partial<Finding>): number => {
  const one = (id: string, html: string, over: Partial<Finding>): Finding =>
    finding({ id, groupKey: id.repeat(5), source: 'a11y', selector: `#${id}`, ...over, details: { ruleId: 'label', html, ...over.details } });
  const html = '<input type="text" class="field wide" id="x">';
  return groupFindings([one('aaaaaaaaaaaa', html, first), one('bbbbbbbbbbbb', html, second)]).length;
};
const built = (html: string, ruleId = 'label'): Partial<Finding> => ({ details: { ruleId, html } });

describe('when two accessibility groups are one card', () => {
  it.each<[string, Partial<Finding>, Partial<Finding>]>([
    ['the elements are built alike and differ in id and value', built('<input type="text" class="field wide" id="x" value="1">'), built('<input type="text" class="wide field" id="y" value="2">')],
    ['the classes differ in a long number only', built('<a class="item-1041 link" href="/a">'), built('<a class="item-2207 link" href="/b">')],
    ['no class, and one name up to its number', built('<input type="text" name="qty[1]">'), built('<input type="text" name="qty[23]">')],
    ['the element was cut after its classes', built('<input class="field wide" type="text" data-note="aaaa…'), built('<input class="field wide" type="text" id="y">')],
  ])('joins them when %s', (_what, first, second) => {
    expect(pair(first, second)).toBe(1);
  });

  it.each<[string, Partial<Finding>, Partial<Finding>]>([
    ['the rules differ', built('<input class="field">', 'label'), built('<input class="field">', 'aria-required-attr')],
    ['the classes differ', built('<input class="field">'), built('<input class="search">')],
    ['the classes differ in a short number', built('<div class="col-4 card">'), built('<div class="col-6 card">')],
    ['the input types differ', built('<input type="text" class="field">'), built('<input type="checkbox" class="field">')],
    ['the tags differ', built('<input class="field">'), built('<select class="field">')],
    ['there is no class and no name', built('<input type="text" id="x">'), built('<input type="text" id="y">')],
    ['there is no class and the names differ', built('<input name="email">'), built('<input name="search">')],
    ['the element was cut inside its classes', built('<input class="field wide…'), built('<input class="field wide…')],
    ['one of them is in the baseline', { status: 'baseline', gating: false }, {}],
    ['neither says how it is built', { details: { ruleId: 'label', html: undefined } }, { details: { ruleId: 'label', html: undefined } }],
    ['the rule is colour contrast, keyed by its colours', built('<p class="note">', 'color-contrast'), built('<p class="note">', 'color-contrast')],
    ['another check found them', { source: 'layout' }, { source: 'layout' }],
  ])('keeps them apart when %s', (_what, first, second) => {
    expect(pair(first, second)).toBe(2);
  });

  it('keeps every finding of the joined groups in the card', () => {
    const groups = groupFindings(build(WORDS.map(unlabelled)).findings);
    expect(groups.flatMap((g) => g.members.map((m) => m.selector)).sort()).toEqual(WORDS.map((word) => `#${word}`).sort());
  });

  it('counts one fix in the report', () => {
    const r = build(WORDS.map(unlabelled));
    expect(textOf(renderMarkdown(r))).toContain('23 findings');
    expect(groupFindings(report(r.findings).findings)).toHaveLength(1);
  });
});
