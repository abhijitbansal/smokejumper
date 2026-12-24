/**
 * One fault of one component is one card (D472): the `groupKey` of report.json stays as it is, and only the readable formats
 * join groups of one accessibility rule whose elements are likely one component. The HTML card lists every place.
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

  it('lists ten places in the row of the PR comment and counts the rest', () => {
    const rows = renderMarkdown(r).split('\n').filter((line) => line.startsWith('| Must fix '));
    expect(rows).toHaveLength(1);
    const cell = /<details><summary>23 elements<\/summary>(.*?)<\/details>/.exec(rows[0]!)?.[1];
    expect(cell?.split('<br>')).toEqual([...r.findings.slice(0, 10).map((f) => f.selector), '…and 13 more elements in the full report']);
  });

  it('names a finding of each field for Ignore everywhere', () => {
    const every = /data-every="([^"]*)"/.exec(cardOf(r))?.[1];
    expect(every?.split(' ').sort()).toEqual(r.findings.map((f) => f.id).sort());
  });

  it('says on the Everywhere choice how many entries it writes', () => {
    expect(cardOf(r)).toContain('<button type="button" data-ig="all">Everywhere (23 entries)</button>');
  });
});

describe('the ids that Ignore everywhere takes', () => {
  const everyOf = new Function(`${IGNORE_PURE_PART}\n return igEveryOf;`)() as (listed: string | null, id: string) => string[];

  it('are those the card names, else the finding on screen', () => {
    expect([everyOf('aaaaaaaaaaaa bbbbbbbbbbbb', 'cccccccccccc'), everyOf(null, 'cccccccccccc')]).toEqual([['aaaaaaaaaaaa', 'bbbbbbbbbbbb'], ['cccccccccccc']]);
  });

  it('are not named by the card of one problem, whose choice says no number', () => {
    const card = cardOf(build([unlabelled('alpha')]));
    expect(card).not.toContain('data-every');
    expect(card).toContain('<button type="button" data-ig="all">Everywhere</button>');
  });
});

/** Two findings of two groupKeys, on two pages (on one page their rule alone would join them), that differ only by what the case says. */
const pair = (first: Partial<Finding>, second: Partial<Finding>): number => {
  const one = (id: string, route: string, html: string, over: Partial<Finding>): Finding =>
    finding({ id, route, groupKey: id.repeat(5), source: 'a11y', selector: `#${id}`, ...over, details: { ruleId: 'label', html, ...over.details } });
  const html = '<input type="text" class="facet-box wide" id="x">';
  return groupFindings([one('aaaaaaaaaaaa', '/a', html, first), one('bbbbbbbbbbbb', '/b', html, second)]).length;
};
const built = (html: string, ruleId = 'label'): Partial<Finding> => ({ details: { ruleId, html } });

describe('when two accessibility groups are one card', () => {
  it.each<[string, Partial<Finding>, Partial<Finding>]>([
    ['the elements are built alike and differ in id and value', built('<input type="text" class="facet-box wide" id="x" value="1">'), built('<input type="text" class="wide facet-box" id="y" value="2">')],
    ['they share a class of their own, whatever their names', built('<input class="facet-box" name="color">'), built('<input class="facet-box" name="size">')],
    ['they share a class that a module build named', built('<input class="FacetList_checkbox__x1y2z" name="color">'), built('<input class="FacetList_checkbox__x1y2z" name="size">')],
    ['the classes differ in a long number only', built('<a class="product-1041 link" href="/a">'), built('<a class="product-2207 link" href="/b">')],
    ['no class, and one name up to its number', built('<input type="text" name="qty[1]">'), built('<input type="text" name="qty[23]">')],
    ['a shared utility class, and one name up to its number', built('<input class="form-control" name="qty[1]">'), built('<input class="form-control" name="qty[2]">')],
    ['two images of one class show one file', built('<img class="w-full" src="logo.png">'), built('<img class="w-full" src="logo.png" id="y">')],
    ['the element was cut after its classes', built('<input class="facet-box wide" type="text" data-note="aaaa…'), built('<input class="facet-box wide" type="text" id="y">')],
  ])('joins them when %s', (_what, first, second) => {
    expect(pair(first, second)).toBe(1);
  });

  it.each<[string, string, string]>([
    ['one Bootstrap class', '<input type="text" class="form-control" name="email">', '<input type="text" class="form-control" name="search">'],
    ['one Tailwind class', '<input class="w-full" name="email">', '<input class="w-full" name="search">'],
    ['several utility classes', '<input class="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:ring-2" name="email">', '<input class="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:ring-2" name="search">'],
    ['the classes of a Tailwind form field', '<input class="appearance-none rounded-md border-gray-300 placeholder-gray-400 sm:text-sm" name="email">', '<input class="appearance-none rounded-md border-gray-300 placeholder-gray-400 sm:text-sm" name="search">'],
    ['utility classes that end in a rarer word', '<input class="placeholder-gray-400 shadow-inner border-dashed font-mono cursor-not-allowed" name="email">', '<input class="placeholder-gray-400 shadow-inner border-dashed font-mono cursor-not-allowed" name="search">'],
    ['rarer Bootstrap classes', '<input class="rounded-pill form-control-plaintext font-weight-bolder bg-body" name="email">', '<input class="rounded-pill form-control-plaintext font-weight-bolder bg-body" name="search">'],
    ['utility classes of one word each','<input class="peer transition truncate" name="email">', '<input class="peer transition truncate" name="search">'],
    ['utility classes of two words', '<input class="appearance-none outline-none cursor-pointer" name="email">', '<input class="appearance-none outline-none cursor-pointer" name="search">'],
    ['the classes of a component library', '<input class="MuiInputBase-input MuiOutlinedInput-input css-1a2b3c" name="email">', '<input class="MuiInputBase-input MuiOutlinedInput-input css-1a2b3c" name="search">'],
    ['the class of the GOV.UK input', '<input class="govuk-input" name="email">', '<input class="govuk-input" name="search">'],
    ['the classes of the Material and USWDS inputs', '<input class="mdc-text-field__input usa-input" name="email">', '<input class="mdc-text-field__input usa-input" name="search">'],
    ['the classes of the Carbon, Salesforce and Prime inputs', '<input class="cds--text-input slds-input p-inputtext" name="email">', '<input class="cds--text-input slds-input p-inputtext" name="search">'],
    ['a utility class, with no name','<input class="form-control" id="email">', '<input class="form-control" id="search">'],
    ['a utility class of two buttons', '<button class="btn btn-primary" id="save">', '<button class="btn btn-primary" id="close">'],
  ])('keeps two elements apart when all they share is %s', (_what, first, second) => {
    expect(pair(built(first), built(second))).toBe(2);
  });

  it.each<[string, Partial<Finding>, Partial<Finding>]>([
    ['the rules differ', built('<input class="facet-box">', 'label'), built('<input class="facet-box">', 'aria-required-attr')],
    ['the classes differ', built('<input class="facet-box">'), built('<input class="facet-search">')],
    ['the classes differ in a short number', built('<div class="col-4 product-card">'), built('<div class="col-6 product-card">')],
    ['the input types differ', built('<input type="text" class="facet-box">'), built('<input type="checkbox" class="facet-box">')],
    ['the tags differ', built('<input class="facet-box">'), built('<select class="facet-box">')],
    ['two images of one class show two files', built('<img class="product-photo" src="logo.png">'), built('<img class="product-photo" src="hero.png">')],
    ['two images of one class name no file', built('<img class="product-photo">'), built('<img class="product-photo">')],
    ['there is no class and no name', built('<input type="text" id="x">'), built('<input type="text" id="y">')],
    ['there is no class and the names differ', built('<input name="email">'), built('<input name="search">')],
    ['the element was cut inside its classes', built('<input class="facet-box wide…'), built('<input class="facet-box wide…')],
    ['one of them is in the baseline', { status: 'baseline', gating: false }, {}],
    ['neither says how it is built', { details: { ruleId: 'label', html: undefined } }, { details: { ruleId: 'label', html: undefined } }],
    ['the rule is colour contrast, keyed by its colours', built('<p class="price-note">', 'color-contrast'), built('<p class="price-note">', 'color-contrast')],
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
