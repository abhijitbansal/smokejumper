/**
 * The second scan of the overflow check: a page that scrolls sideways both times is reported also when no element did it both
 * times. A fake page answers the two scans here; the scan itself runs in overflow.browser.test.ts.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { overflow } from '../src/overflow';

const scroll = (selector: string, right: number, ignoreIdx = -1) => ({ kind: 'page-scroll', selector, ignoreIdx, right });
const clip = (selector: string) => ({ kind: 'clip', selector, ignoreIdx: -1, scrollWidth: 200, clientWidth: 100 });

async function findings(first: unknown[], second: unknown[]) {
  const scans = [first, second].map((candidates) => ({ candidates, examined: 10, total: 10, capped: false, pageScrollCut: false, viewportWidth: 375 }));
  const page = { evaluate: () => Promise.resolve(scans.shift()), waitForTimeout: async () => {} } as unknown as Page;
  const session = overflow.create({ suppressions: [{ pattern: '.ticker', reason: 'moves' }] } as unknown as CheckContext);
  await session.collect(page);
  return (await session.evaluate()).map((f) => [f.target, f.gating, f.details?.['rightEdge'], f.suppressedBy?.reason]);
}

describe('overflow, a page that scrolls sideways in both scans', () => {
  it('is reported as the page itself when no element is in both', async () => {
    expect(await findings([scroll('#a', 900)], [scroll('#b', 700), scroll('#c', 800)])).toEqual([['page-scroll:html', true, 800, undefined]]);
  });

  it('keeps the clipped text that both scans saw beside it', async () => {
    const got = await findings([scroll('#a', 900), clip('#name')], [scroll('#b', 700), clip('#name')]);
    expect(got.map((f) => f[0])).toEqual(['page-scroll:html', 'clip:#name']);
  });

  it('names the element, and not the page, when one is in both (control)', async () => {
    expect(await findings([scroll('#a', 900), scroll('#b', 800)], [scroll('#a', 900), scroll('#c', 700)])).toEqual([['page-scroll:#a', true, 900, undefined]]);
  });

  it.each([
    ['only the first scan', [scroll('#a', 900)], []],
    ['only the second scan', [clip('#name')], [scroll('#a', 900), clip('#name')]],
  ])('says nothing of a sideways scroll in %s', async (_name, first, second) => {
    expect((await findings(first, second)).filter((f) => String(f[0]).startsWith('page-scroll'))).toEqual([]);
  });

  it('is suppressed only when an entry of the spec covers every element of both scans', async () => {
    expect(await findings([scroll('#a', 900, 0)], [scroll('#b', 700, 0)])).toEqual([['page-scroll:html', false, 700, 'moves']]);
    expect(await findings([scroll('#a', 900)], [scroll('#b', 700, 0)])).toEqual([['page-scroll:html', true, 700, undefined]]);
  });
});
