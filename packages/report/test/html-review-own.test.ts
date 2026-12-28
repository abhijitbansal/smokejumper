/** The user's own instructions (D595) and the usability ideas (D596) of an AI review, on the page and in `summary.md`. */
import { describe, expect, it } from 'vitest';
import type { Report, ReviewFinding } from '@smokejumper/core';
import { renderHtml, renderMarkdown, renderReviewBlock } from '../src/index';
import { report, tab, textOf, withoutRoles } from './helpers';

type Review = NonNullable<Report['review']>;

const made = (title: string, over: Partial<ReviewFinding> = {}): ReviewFinding =>
  ({ route: '/pricing', category: 'wording', severity: 'high', confidence: 'high', title, detail: `${title} detail`, evidence: 'screenshot', ...over });

const INSTRUCTIONS: NonNullable<Review['instructions']> = [
  { id: 'c1', text: 'Prices always show the currency', result: 'broken' },
  { id: 'c2', text: 'Never address the reader informally', result: 'holds' },
  { id: 'c3', text: 'Say <b>"kostenlos"</b>, not "free"', result: 'unsure', note: 'No German page was shown.' },
  { id: 's1', text: 'One total for the cart', route: '/cart', result: 'unanswered' },
];
const IDEAS: NonNullable<Review['ideas']> = [
  { title: 'Three buttons weigh the same', page: '/pricing', evidence: '3 filled buttons: "Buy", "Trial", "Talk"', suggestion: 'Fill only "Buy".' },
  { title: 'The form asks for a fax number', page: '/signup', evidence: '9 fields, one is <Fax>', suggestion: 'Drop it.' },
];
const BOTH: Partial<Review> = { findings: [made('No currency', { instruction: 'c1' }), made('Typo')], instructions: INSTRUCTIONS, ideas: IDEAS };

const reviewed = (over: Partial<Review> = BOTH): Report => report([], { review: { reviewer: {}, ingestedAt: '2026-12-28T10:00:00.000Z', findings: [], ...over } });
const page = (over?: Partial<Review>): string => renderHtml(reviewed(over));
const reviewTab = (over?: Partial<Review>): string => withoutRoles(tab(page(over), 'review'));
const part = (html: string, name: string): string => new RegExp(`<div data-part="${name}">.*?</section></div>`, 's').exec(html)?.[0] ?? '';
const row = (html: string, title: string): string => [...html.matchAll(/<tr data-ai-item="finding">.*?<\/tr>/gs)].map((m) => textOf(m[0])).find((text) => text.includes(`${title} detail`)) ?? '';

describe('the AI review tab with your own instructions', () => {
  it('shows the instruction a finding rests on beside it, in the words of the user, and none beside another', () => {
    const html = reviewTab();
    expect(row(html, 'No currency')).toContain('Your instruction: “Prices always show the currency”');
    expect(row(html, 'Typo')).not.toContain('Your instruction');
  });

  it('lists every instruction with what became of it, so that silence is never read as a pass', () => {
    const items = [...part(reviewTab(), 'instructions').matchAll(/<li data-ai-item="instruction" data-result="(\w+)">(.*?)<\/li>/gs)];
    expect(items.map((m) => [m[1], textOf(m[2]!)])).toEqual([
      ['broken', 'AI Broken “Prices always show the currency”'],
      ['holds', 'AI Checked, it holds “Never address the reader informally”'],
      ['unsure', 'AI Could not be judged “Say <b>"kostenlos"</b>, not "free"” No German page was shown.'],
      ['unanswered', 'AI Not checked “One total for the cart” only /cart'],
    ]);
    expect(textOf(part(reviewTab(), 'instructions'))).toContain('Your instructions');
  });

  it('writes the words as text, never as markup', () => {
    expect(reviewTab()).toContain('&lt;b&gt;&quot;kostenlos&quot;&lt;/b&gt;');
    expect(reviewTab()).not.toContain('<b>"kostenlos"</b>');
  });

  it('marks a verdict of an instruction in the table of verdicts', () => {
    const html = reviewTab({ judgments: [{ specId: 'p', route: '/pricing', invariant: 'Formal address', verdict: 'fail', reason: 'r', instruction: 'c2' }, { specId: 'p', route: '/pricing', invariant: 'A total is shown', verdict: 'pass', reason: 'r' }] });
    expect(textOf(html)).toContain('Your instruction: “Formal address”');
    expect(textOf(html)).not.toContain('Your instruction: “A total is shown”');
  });

  it('shows the instruction beside a suggestion on the Overview too', () => {
    expect(textOf(tab(page(), 'overview'))).toContain('Your instruction: “Prices always show the currency”');
  });
});

describe('the AI review tab with usability ideas', () => {
  it('lists each in a section of its own with its page, its evidence and one change, marked as AI text', () => {
    const items = [...part(reviewTab(), 'ideas').matchAll(/<li data-ai-item="idea">(.*?)<\/li>/gs)].map((m) => textOf(m[1]!));
    expect(items).toEqual([
      'AI Three buttons weigh the same /pricing On the page: 3 filled buttons: "Buy", "Trial", "Talk" One change: Fill only "Buy".',
      'AI The form asks for a fax number /signup On the page: 9 fields, one is <Fax> One change: Drop it.',
    ]);
    expect(textOf(part(reviewTab(), 'ideas'))).toContain('Not problems: they are in no count and never fail a run.');
  });

  it('counts no idea among the suggestions', () => {
    expect(textOf(reviewTab())).toContain('made 2 suggestions');
    expect(textOf(reviewTab({ ideas: IDEAS }))).toContain('found nothing to suggest');
  });

  it('says that there is none when the reviewer had none', () => {
    expect(textOf(part(reviewTab({ ideas: [] }), 'ideas'))).toContain('The AI reviewer had no usability idea for these pages.');
  });

  it('has neither section for a review that says nothing of them', () => {
    const html = reviewTab({ findings: [made('Typo')] });
    expect(part(html, 'ideas')).toBe('');
    expect(part(html, 'instructions')).toBe('');
    expect(textOf(tab(page({ findings: [made('Typo')] }), 'overview'))).not.toContain('usability');
  });

  it('says on the Overview in one line how many there are, and links to them', () => {
    const overview = tab(page(), 'overview');
    expect(textOf(overview)).toContain('2 usability ideas, not problems.');
    expect(overview).toMatch(/<a href="#review">2 usability ideas<\/a>, not problems\./);
    expect(textOf(tab(page({ ideas: [IDEAS[0]!] }), 'overview'))).toContain('1 usability idea, not problems.');
    expect(textOf(tab(page({ ideas: [] }), 'overview'))).not.toContain('usability');
  });
});

describe('summary.md with instructions and ideas', () => {
  const block = (over?: Partial<Review>): string => renderReviewBlock(reviewed(over)) ?? '';

  it('keeps each in a closed block after the review line', () => {
    const text = block();
    expect(text).toContain('<details><summary>Your instructions: 1 broken, 1 holds, 1 could not be judged, 1 not checked</summary>\n\n- **Broken**: “Prices always show the currency”: No currency (/pricing)\n- **Not checked**: “One total for the cart” (only /cart)\n');
    expect(text).toContain('- **Holds**: “Never address the reader informally”\n\n</details>');
    expect(text).toContain('<details><summary>Usability ideas (2), not problems</summary>\n\n- Three buttons weigh the same (/pricing): Fill only "Buy".\n');
    expect(text.indexOf('AI review (advisory)')).toBeLessThan(text.indexOf('<details>'));
    expect(text).not.toContain('<details open');
  });

  it('lets no word of an instruction or an idea open or close markup', () => {
    const text = block({ instructions: [{ id: 'c1', text: '</details><img src=x>', result: 'holds' }], ideas: [{ ...IDEAS[0]!, title: '</details>' }] });
    expect(text.match(/<\/details>/g)).toHaveLength(2);
    expect(text).not.toContain('<img');
  });

  it('adds no block for a review that says nothing of them, nor for an empty list of ideas', () => {
    expect(block({ findings: [made('Typo')] })).not.toContain('<details');
    expect(block({ ideas: [] })).not.toContain('<details');
  });

  it('lists at most 20 instructions, the broken and the unchecked ones first, and counts all, so the block stays small in a comment', () => {
    const many: NonNullable<Review['instructions']> = Array.from({ length: 30 }, (_, i) => ({ id: `s${i + 1}`, text: `wish ${i + 1}`, result: i === 28 ? 'broken' : i === 29 ? 'unanswered' : 'holds' }));
    const text = block({ findings: Array.from({ length: 5 }, (_, i) => made(`Fault ${i + 1}`, { instruction: 's29' })), instructions: many });
    const items = text.split('\n').filter((line) => line.startsWith('- '));
    expect(text).toContain('<summary>Your instructions: 1 broken, 28 holds, 1 not checked</summary>');
    expect(items).toHaveLength(21);
    expect(items[0]).toBe('- **Broken**: “wish 29”: Fault 1 (/pricing), Fault 2 (/pricing), Fault 3 (/pricing) and 2 more');
    expect(items[1]).toBe('- **Not checked**: “wish 30”');
    expect(items[2]).toBe('- **Holds**: “wish 1”');
    expect(items[20]).toBe('- and 10 more in report.json');
  });

  it('is in the whole summary of a run, and marks a verdict of an instruction there', () => {
    const summary = renderMarkdown({ ...reviewed(), judgments: [{ specId: 'p', route: '/pricing', invariant: 'Formal address', verdict: 'fail', reason: 'r', instruction: 'c2', evidence: {} }] });
    expect(summary).toContain('Usability ideas (2), not problems');
    expect(summary).toContain('Your instruction: Formal address');
  });
});
