/** Characters that reorder a line or are drawn as nothing are shown as codes, in a selector, a name and a message. */
import { describe, expect, it } from 'vitest';
import type { Finding, Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import type { ComparedRun } from '../src/html/extras';
import { busyRun, calmRun, compareOf, pageReport, problem } from './compare-fixture';
import { coverageOf } from './coverage-fixture';
import { pageScripts, report, textOf } from './helpers';
import { manyMembers } from './members-shared';
import { mustFix } from './html-overview-shared';

/** Every direction control: the marks, the embeddings and overrides, the isolates. */
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** The page without its script and its data blocks: what a reader is shown with no script run. */
const shown = (r: Report): string => textOf(pageScripts(renderHtml(r)).rest);

const hostile = (over: Partial<Finding> = {}): Finding => mustFix({ source: 'console', selector: '.a\u202Eb', message: 'Total\u2067 due', ...over });

describe('a direction control from a page', () => {
  // one alone between two visible letters is the case that reorders a line without a run of hidden characters to give it away
  it.each(['\u061c', '\u200e', '\u200f', '\u202a', '\u202b', '\u202e', '\u2066', '\u2067', '\u2069'])('%j alone in a message is shown as its code', (mark) => {
    const html = renderHtml(report([hostile({ message: `ab${mark}cd`, selector: undefined })]));
    expect(textOf(html)).toContain(`ab\\u{${mark.codePointAt(0)!.toString(16).toUpperCase()}}cd`);
    expect(pageScripts(html).rest).not.toMatch(BIDI);
  });

  it('is coded in a selector and in a message, everywhere the page shows them', () => {
    const page = shown(report([hostile()]));
    expect(page).toContain('.a\\u{202E}b');
    expect(page).toContain('Total\\u{2067} due');
    expect(page).not.toMatch(BIDI);
  });

  it('is coded in a name the layout check stored', () => {
    const f = mustFix({ source: 'layout', gating: false, details: { ruleId: 'covered', covered: ['Buy\u202Enow'], count: 1 } });
    expect(shown(report([f]))).toContain('covers "Buy\\u{202E}now"');
  });

  it('is coded in every sentence of the AI review', () => {
    const review: Report['review'] = {
      reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z',
      findings: [{ route: '/a', category: 'ux', severity: 'high', confidence: 'high', title: 'T\u202E1', detail: 'D\u202E2', evidence: 'E\u202E3', suggestion: 'S\u202E4' }],
    };
    const page = shown(report([], { review }));
    for (const word of ['T\\u{202E}1', 'D\\u{202E}2', 'E\\u{202E}3', 'S\\u{202E}4']) expect(page).toContain(word);
    expect(page).not.toMatch(BIDI);
  });

  it('is coded for the findings past the ones a card renders, which the script writes from the data', () => {
    const findings = manyMembers(30, (i) => (i === 29 ? { message: 'far\u202Eaway', selector: '.far\u202E' } : {}));
    const data = pageScripts(renderHtml(report(findings))).data['sj-findings']!;
    expect(data).not.toMatch(BIDI);
    expect(data).toContain('far\\\\u{202E}away');
  });
});

describe('the other words of a run', () => {
  it.each<[string, Partial<Report>]>([
    ['a warning', { warnings: ['one\u202Eword'] }],
    ['the error of a journey step', { flows: [{ specId: 'cart', route: '/a', flowId: 'buy', viewport: 375, status: 'failed', attempts: 1, steps: [{ text: 'press Buy', status: 'failed', error: 'one\u202Eword' }] }] as Report['flows'] }],
    ['the reason of a judgment', { judgments: [{ specId: 'cart', route: '/a', invariant: 'Totals add up', verdict: 'fail', reason: 'one\u202Eword', evidence: {} }] }],
    ['the evidence of an anomaly', { analysis: { reviewer: {}, ingestedAt: '2026-12-03T12:00:00.000Z', compare: null, anomalies: [{ route: '/a', kind: 'waterfall', severity: 'high', confidence: 'high', title: 'T', evidence: 'one\u202Eword', suggestion: 'S', cites: ['requests/a.json'] }] } }],
  ])('have their direction controls coded: %s', (_label, over) => {
    const page = shown(report([], over));
    expect(page).toContain('one\\u{202E}word');
    expect(page).not.toMatch(BIDI);
  });
});

describe('a message of an earlier run on the Compare tab', () => {
  const pageOf = (run: ComparedRun): string => textOf(pageScripts(renderHtml(pageReport(), { compare: compareOf([run]) })).rest);

  it('has its direction controls coded in the lists of problems', () => {
    const page = pageOf(busyRun(1, { fresh: { total: 1, rows: [problem(1, { message: 'old\u202Ewords' })] } }));
    expect(page).toContain('old\\u{202E}words');
    expect(page).not.toMatch(BIDI);
  });

  it('has them coded in the list of problems that no longer fail the run', () => {
    const coverage = coverageOf([], { softened: { rows: [{ ...problem(1, { message: 'soft\u202Ewords' }), because: 'draft' }], total: 1 } });
    const page = pageOf(calmRun(2, { coverage }));
    expect(page).toContain('soft\\u{202E}words');
    expect(page).not.toMatch(BIDI);
  });
});

describe('characters drawn as nothing', () => {
  it('a run of them is shown as codes', () => {
    expect(shown(report([hostile({ message: 'pay\u200B\u200Bnow', selector: undefined })]))).toContain('pay\\u{200B}\\u{200B}now');
  });

  it('what ordinary text needs stays as it is', () => {
    const message = 'soft\u00ADhyphen and family \u{1F468}\u200D\u{1F469}';
    expect(shown(report([hostile({ message, selector: undefined })]))).toContain(message);
  });
});

describe('a text-contrast finding', () => {
  it('is titled for dark text on a dark ground too', () => {
    const page = shown(report([mustFix({ source: 'a11y', details: { ruleId: 'color-contrast' } })]));
    expect(page).toContain('Text is hard to read against its background');
    expect(page).not.toContain('too pale');
  });
});
