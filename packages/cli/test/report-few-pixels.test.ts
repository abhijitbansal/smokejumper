/**
 * The fix list puts a sideways scroll of a few pixels among the rest. "A few" is the distance below which the overflow check
 * names no second cause; `report` cannot import `checks`, so it holds its own number, and this holds the two equal. The check
 * keeps its number to itself, so it is read from its source.
 */
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { renderHtml } from '@smokejumper/report';
import { overflow, reportOn } from './compare-world';

/** The first fix of a page with a sideways scroll of `past` pixels and a nameless link. */
function firstFix(past: number): string | undefined {
  const scroll = overflow(1, { id: 'scroll', selector: '#wide', details: { kind: 'page-scroll', viewportWidth: 375, rightEdge: 375 + past } });
  const link: Finding = overflow(2, { id: 'link', source: 'a11y', selector: '#nameless', details: { ruleId: 'link-name' } });
  const html = renderHtml(reportOn({ day: 3, findings: [link, scroll] }), {});
  return /data-fix="([^"]*)"/.exec(html)?.[1];
}

describe('a few pixels, on the fix list as in the overflow check', () => {
  it('a scroll of the check\'s own distance stands above a nameless link, one pixel less does not', async () => {
    const source = await readFile(new URL('../../checks/src/overflow.ts', import.meta.url), 'utf8');
    const distance = Number(/^const FARTHER_PX = (\d+);/m.exec(source)?.[1]);
    expect(distance, 'the overflow check no longer declares FARTHER_PX as a number').toBeGreaterThan(1);
    expect([firstFix(distance - 1), firstFix(distance)]).toEqual(['link', 'scroll']);
  });
});
