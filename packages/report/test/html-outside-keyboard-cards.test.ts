/** A finding of `outside-links` or `keyboard` is titled by its rule, says what to do, and names the address or the element. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { findingItem } from '../src/html/tab-findings';
import { fixList } from '../src/html/tab-overview';
import { report, textOf } from './helpers';
import { ctxOf, mustFix } from './html-overview-shared';

const of = (source: Finding['source'], rule: string, extra: Partial<Finding> = {}): Finding =>
  mustFix({ source, gating: false, severity: 'medium', selector: 'div.card', message: `${source} found ${rule}`, details: { ruleId: rule }, ...extra });

function thingOf(f: Finding): string | null {
  const found = /<span data-field="thing">(.*?)<\/span>/s.exec(fixList(ctxOf(report([f]))));
  return found === null ? null : textOf(found[1]!);
}

describe('the card of an outside-links or keyboard finding', () => {
  it.each([
    ['outside-links', 'dead-link', 'links', 'A link to another site is dead', 'Open the address in a browser, then correct the link or remove it. A tip does not fail the run.'],
    ['keyboard', 'unreachable', 'a11y', 'The keyboard cannot reach this control', 'Make it a button or a link, or give it tabindex="0" and let Enter do what a click does. A tip does not fail the run.'],
    ['keyboard', 'invisible-focus', 'a11y', 'Keyboard focus cannot be seen here', 'Give it a focus style that shows, such as an outline under :focus-visible. A tip does not fail the run.'],
    ['keyboard', 'focus-trap', 'a11y', 'The Tab key gets stuck', 'Let Tab and Shift+Tab leave this part of the page; only an open dialog may hold them. A tip does not fail the run.'],
  ] as const)('says for %s %s what it is and what to do, on the fix card and on Findings, under %s', (source, rule, category, title, todo) => {
    const ctx = ctxOf(report([of(source, rule)]));
    for (const html of [fixList(ctx), findingItem(ctx, ctx.groups[0]!)]) {
      expect(textOf(html)).toContain(title);
      expect(textOf(html)).toContain(textOf(todo.replaceAll('<', '&lt;').replaceAll('"', '&quot;')));
    }
    expect(findingItem(ctx, ctx.groups[0]!)).toContain(`data-category="${category}"`);
  });

  it('names the address of a dead link, and the element of a keyboard problem', () => {
    const dead = of('outside-links', 'dead-link', { details: { ruleId: 'dead-link', url: 'https://docs.example.org/gone' } });

    expect(thingOf(dead)).toBe('https://docs.example.org/gone');
    expect(thingOf(of('keyboard', 'unreachable'))).toBe('div.card');
  });
});
