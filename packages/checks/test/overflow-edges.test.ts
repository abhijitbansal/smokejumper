/**
 * What the overflow check keeps of where a box stands (D457): the tag and the left edge of each element it names, so that a
 * report can say which findings one fix repairs. A fake page answers the scans; the scan itself runs in overflow.browser.test.ts.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { overflow } from '../src/overflow';

async function detailsOf(candidate: Record<string, unknown>) {
  const scan = { candidates: [candidate], examined: 10, total: 10, capped: false, pageScrollCut: false, late: false, viewportWidth: 375 };
  const page = { evaluate: () => Promise.resolve(scan), waitForTimeout: async () => {} } as unknown as Page;
  const session = overflow.create({ suppressions: [] } as unknown as CheckContext);
  await session.collect(page);
  return (await session.evaluate()).map((f) => f.details);
}

const named = { kind: 'page-scroll', selector: 'aside.tip', ignoreIdx: -1, right: 399 };

describe('overflow, where a box stands', () => {
  it('records the tag and the left edge of an element that widens the page', async () => {
    expect(await detailsOf({ ...named, tag: 'aside', left: 0 })).toEqual([{ kind: 'page-scroll', viewportWidth: 375, rightEdge: 399, tag: 'aside', leftEdge: 0 }]);
  });

  it('records neither for the page as a whole', async () => {
    expect(await detailsOf({ kind: 'page-scroll', selector: 'html', ignoreIdx: -1, right: 399 })).toEqual([{ kind: 'page-scroll', viewportWidth: 375, rightEdge: 399 }]);
  });

  it.each([
    ['a left edge that is no number', { left: '0' }],
    ['a tag that is no text', { tag: 7 }],
  ])('refuses an answer of the page with %s', async (_name, wrong) => {
    await expect(detailsOf({ ...named, ...wrong })).rejects.toThrow('the page gave an answer of another shape');
  });
});
