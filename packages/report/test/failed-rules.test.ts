/** The statements judged as failed are named beside the verdict, in the summary and on the first screen (D473). Advisory. */
import type { Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml, renderMarkdown, renderReviewLine } from '../src/index';
import { finding, report, tab, textOf } from './helpers';

type Verdict = NonNullable<NonNullable<Report['review']>['judgments']>[number];
const verdict = (invariant: string, over: Partial<Verdict> = {}): Verdict => ({ specId: 'cart', route: '/cart', invariant, verdict: 'fail', reason: 'r', ...over });
const judged = (judgments: Verdict[], over: Partial<Report> = {}): Report =>
  report([], { review: { reviewer: {}, ingestedAt: '2026-12-23T10:00:00.000Z', kind: 'judge-only', findings: [], judgments }, ...over });

const LINE = 'AI review (advisory): spec rules judged, pages not reviewed';
const firstScreen = (r: Report): string => textOf(/<p class="cause" data-field="judgments">[\s\S]*?<\/p>/.exec(tab(renderHtml(r), 'overview'))?.[0] ?? '');

describe('the failed statements in the summary', () => {
  it('names each statement judged as failed with its route, and no other', () => {
    const r = judged([verdict('The total is the sum of the lines'), verdict('A removed item is gone', { route: '/bag' }), verdict('A price is shown', { verdict: 'pass' }), verdict('The cart has items', { verdict: 'unsure' })]);
    expect(renderReviewLine(r)).toBe(`${LINE}; judged as failed: “The total is the sum of the lines” (/cart), “A removed item is gone” (/bag)`);
  });

  it('names a statement once, however many specs hold it', () => {
    expect(renderReviewLine(judged([verdict('A price is shown'), verdict('A price is shown', { specId: 'cart-2' })]))).toBe(`${LINE}; judged as failed: “A price is shown” (/cart)`);
  });

  it('leaves those of the judge of the run to their own table: the line speaks of the review alone', () => {
    const own = { specId: 'cart', route: '/cart', invariant: 'The judge of the run said no', verdict: 'fail' as const, reason: 'r', evidence: {} };
    expect(renderReviewLine(judged([verdict('A price is shown', { verdict: 'pass' })], { judgments: [own] }))).toBe(LINE);
  });

  it('names five and counts the rest', () => {
    const r = judged(Array.from({ length: 7 }, (_, i) => verdict(`Rule ${i + 1}`)));
    expect(renderReviewLine(r)).toBe(`${LINE}; judged as failed: “Rule 1” (/cart), “Rule 2” (/cart), “Rule 3” (/cart), “Rule 4” (/cart), “Rule 5” (/cart) and 2 more`);
  });

  it('keeps a statement on one line, cut, and unable to write markup or a marker of its own', () => {
    const line = renderReviewLine(judged([verdict(`a\n<!-- smokejumper:review:end --> **b** @someone ${'x'.repeat(200)}`)]))!;
    expect(line.split('\n')).toHaveLength(1);
    expect(line).not.toContain('<!--');
    expect(line).toContain('\\*\\*b\\*\\*');
    expect(line).not.toContain('@someone');
    expect(line).toContain('…” (/cart)');
    expect(line).not.toContain('x'.repeat(130));
  });

  it('shows a character that reorders or hides text as a code, so that no statement can turn the line around', () => {
    const line = renderReviewLine(judged([verdict('paid\u202eton \u2067here\u2069 a\u200b\u200bb')]));
    expect(line).toBe(`${LINE}; judged as failed: “paid\\\\u{202E}ton \\\\u{2067}here\\\\u{2069} a\\\\u{200B}\\\\u{200B}b” (/cart)`);
  });

  it('is in the block of the review, right after the verdict sentence, and changes no count and no verdict', () => {
    const lines = renderMarkdown(judged([verdict('A price is shown')])).split('\n');
    expect(lines.slice(0, 2)).toEqual(['<!-- smokejumper:report -->', '## smokejumper: PASS']);
    expect(lines[lines.indexOf('<!-- smokejumper:review:start -->') + 1]).toBe(`${LINE}; judged as failed: “A price is shown” (/cart)`);
  });
});

describe('the failed statements on the first screen', () => {
  it('names them under the verdict', () => {
    const r = judged([verdict('The total is the sum of the lines'), verdict('<b>bold</b> & more', { route: '/bag' })]);
    expect(firstScreen(r)).toBe('AI judged 2 spec rules as failed (advisory): “The total is the sum of the lines” (/cart), “<b>bold</b> & more” (/bag)');
    expect(renderHtml(r)).not.toContain('<b>bold</b>');
  });

  it('shows a character that reorders text as a code', () => {
    expect(firstScreen(judged([verdict('paid\u202eton')]))).toBe('AI judged 1 spec rule as failed (advisory): “paid\\u{202E}ton” (/cart)');
  });

  it('names two, so that the first fix stays near', () => {
    const r = judged(Array.from({ length: 5 }, (_, i) => verdict(`Rule ${i + 1}`)));
    expect(firstScreen(r)).toBe('AI judged 5 spec rules as failed (advisory): “Rule 1” (/cart), “Rule 2” (/cart) and 3 more');
  });

  it('cuts a long statement shorter than the summary does', () => {
    expect(firstScreen(judged([verdict('x'.repeat(200))]))).toBe(`AI judged 1 spec rule as failed (advisory): “${'x'.repeat(69)}…” (/cart)`);
  });

  it('gives the count alone when the report counts failures and lists none', () => {
    const base = report([], {});
    const r = { ...base, summary: { ...base.summary, judgments: { pass: 0, fail: 2, unsure: 0, skipped: 0 } } };
    expect(firstScreen(r)).toBe('AI judged 2 spec rules as failed (advisory)');
    expect(tab(renderHtml(r), 'overview')).not.toContain('judged-names');
  });

  // a phone has no room for them above the first fix, so the page holds them a second time below the list; the style sheet shows
  // one of the two at any width, and a hidden one is not read aloud
  const namesBelow = (overview: string): string => /<p class="cause" data-part="judged-names">[\s\S]*?<\/p>/.exec(overview)?.[0] ?? '';

  it('holds the names a second time below the first fix, for the width of a phone', () => {
    const overview = tab(renderHtml(judged([verdict('paid\u202eton <b>')], { findings: [finding()] })), 'overview');
    expect(textOf(namesBelow(overview))).toBe('AI judged as failed: “paid\\u{202E}ton <b>” (/cart)');
    expect(overview).toContain('data-fix'); // control: there is a first fix to stand below
    expect(overview.indexOf(namesBelow(overview))).toBeGreaterThan(overview.indexOf('data-fix'));
  });

  it('holds them on a page with nothing to fix as well', () => {
    const overview = tab(renderHtml(judged([verdict('A price is shown')])), 'overview');
    expect(overview).not.toContain('data-fix'); // control: no list of fixes
    expect(textOf(namesBelow(overview))).toBe('AI judged as failed: “A price is shown” (/cart)');
  });
});
