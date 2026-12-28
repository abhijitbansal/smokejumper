/** A content finding is titled by its rule, says what to do about that rule, and names the value, the mark or the key that is wrong. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import { findingItem } from '../src/html/tab-findings';
import { fixList } from '../src/html/tab-overview';
import { report, textOf } from './helpers';
import { ctxOf, mustFix } from './html-overview-shared';

const content = (rule: string, details: Record<string, unknown> = {}, over: Partial<Finding> = {}): Finding =>
  mustFix({ source: 'content', gating: false, severity: 'medium', selector: '.total', details: { ruleId: rule, ...details }, ...over });

function thingOf(f: Finding): string | null {
  const found = /<span data-field="thing">(.*?)<\/span>/s.exec(fixList(ctxOf(report([f]))));
  return found === null ? null : textOf(found[1]!);
}

describe('the card of a content finding', () => {
  it.each([
    ['raw-value', 'A value is missing from the text', 'Find where this text gets its value, and show a fallback or nothing when there is none. A tip does not fail the run.'],
    ['placeholder-text', 'Placeholder text is still on the page', 'Write the real text, or fill the template mark with its value. A tip does not fail the run.'],
    ['translation-key', 'A translation key shows in place of its text', 'Add the text for this key to the language files, and check that the page loads them. A tip does not fail the run.'],
    ['stuck-loading', 'A loader never stops', 'Check what the page waits for: show the result, an empty state or an error, and stop the loader. A tip does not fail the run.'],
  ])('says for %s what it is and what to do, on the fix card and on Findings, under Content', (rule, title, todo) => {
    const ctx = ctxOf(report([content(rule)]));
    for (const html of [fixList(ctx), findingItem(ctx, ctx.groups[0]!)]) {
      expect(textOf(html)).toContain(title);
      expect(textOf(html)).toContain(todo);
    }
    expect(findingItem(ctx, ctx.groups[0]!)).toContain('data-category="content"');
    expect(COPY.category.content).toBe('Content');
  });

  it.each<[string, Finding, string]>([
    ['the value and where it is', content('raw-value', { token: 'NaN' }), 'NaN in .total'],
    ['the mark and where it is', content('placeholder-text', { token: '{{name}}' }), '{{name}} in .total'],
    ['the key alone', content('translation-key', { token: 'checkout.button.submit' }), 'checkout.button.submit'],
    ['the loader', content('stuck-loading'), '.total'],
  ])('names %s', (_label, f, thing) => {
    expect(thingOf(f)).toBe(thing);
  });
});
