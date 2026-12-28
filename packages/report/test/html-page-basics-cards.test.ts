/** A page-basics finding is titled by its rule, says what to do about that rule, and names a repeated title. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { findingItem } from '../src/html/tab-findings';
import { fixList } from '../src/html/tab-overview';
import { report, textOf } from './helpers';
import { ctxOf, mustFix } from './html-overview-shared';

const basics = (rule: string, details: Record<string, unknown> = {}): Finding =>
  // medium, so that the fix list shows the card too: its words do not depend on the severity
  mustFix({ source: 'page-basics', gating: false, severity: 'medium', selector: undefined, message: `the page lacks ${rule}`, details: { ruleId: rule, ...details } });

function thingOf(f: Finding): string | null {
  const found = /<span data-field="thing">(.*?)<\/span>/s.exec(fixList(ctxOf(report([f]))));
  return found === null ? null : textOf(found[1]!);
}

describe('the card of a page-basics finding', () => {
  it.each([
    ['missing-title', 'A page has no title', 'Give each page its own <title> that says what is on it. A tip does not fail the run.'],
    ['repeated-title', 'Several pages have the same title', 'Give each page its own <title>, so a visitor can tell the tabs and the history apart. A tip does not fail the run.'],
    ['missing-description', 'No description for search results', 'Add <meta name="description"> with a sentence about the page. A tip does not fail the run.'],
    ['missing-lang', 'The page does not say its language', 'Set the lang attribute on <html>, such as <html lang="en">. A tip does not fail the run.'],
    ['missing-icon', 'The site has no icon', 'Add <link rel="icon">, or serve /favicon.ico. A tip does not fail the run.'],
    ['missing-link-preview', 'A shared link shows no preview', 'Add the og:title and og:image tags named in the finding. A tip does not fail the run.'],
  ])('says for %s what it is and what to do, on the fix card and on Findings, under Content', (rule, title, todo) => {
    const ctx = ctxOf(report([basics(rule)]));
    for (const html of [fixList(ctx), findingItem(ctx, ctx.groups[0]!)]) {
      expect(textOf(html)).toContain(title);
      expect(textOf(html)).toContain(textOf(todo.replaceAll('<', '&lt;')));
    }
    expect(findingItem(ctx, ctx.groups[0]!)).toContain('data-category="content"');
  });

  it('names the title that routes share, and nothing where the rule says it all', () => {
    expect(thingOf(basics('repeated-title', { title: 'Shop' }))).toBe('Shop');
    expect(thingOf(basics('missing-icon'))).toBeNull();
  });
});
